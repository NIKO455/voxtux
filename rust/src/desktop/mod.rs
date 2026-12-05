mod panel;
mod web;
use crate::{
    engine,
    gesture::{self, KeyEvent},
    process,
    recording::Recorder,
    shortcuts,
    store::{Settings, Store, atomic_write},
};
use anyhow::{Context, Result, bail};
use crossbeam_channel::{Receiver, Sender};
use gtk::prelude::*;
use javascriptcore::ValueExt;
use serde_json::{Value, json};
use std::{
    cell::RefCell,
    fs::{self, OpenOptions},
    io::{BufRead, BufReader, Read, Write},
    os::unix::{
        fs::{OpenOptionsExt, PermissionsExt},
        net::{UnixListener, UnixStream},
    },
    path::{Path, PathBuf},
    rc::Rc,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};
use webkit2gtk::WebViewExt;
pub enum Origin {
    None,
    Web(u64),
    Socket(Sender<Value>),
}
pub struct Request {
    pub action: String,
    pub value: Value,
    pub origin: Origin,
}
impl Request {
    fn new(action: &str) -> Self {
        Self {
            action: action.into(),
            value: Value::Null,
            origin: Origin::None,
        }
    }
}
struct App {
    store: Store,
    recorder: Recorder,
    main: gtk::Window,
    view: webkit2gtk::WebView,
    panel: panel::Panel,
    tx: Sender<Request>,
    rx: Receiver<Request>,
    keys: Receiver<KeyEvent>,
    mode: Arc<Mutex<String>>,
    shutdown: Arc<AtomicBool>,
    modifiers: Arc<AtomicBool>,
    focused: Arc<AtomicBool>,
    cancel_delivery: Arc<AtomicBool>,
    delivering: bool,
    shortcut_ready: bool,
    profile: PathBuf,
    command: String,
    testing: bool,
    last_status: String,
    last_emit: Instant,
}
fn success(data: Value) -> Value {
    json!({"ok":true,"data":data})
}
fn error(error: impl ToString) -> Value {
    json!({"ok":false,"error":error.to_string()})
}
fn quote(text: &str) -> String {
    format!("'{}'", text.replace('\'', "'\\''"))
}
pub fn profile() -> PathBuf {
    if std::env::var("VOXTUX_TEST").as_deref() == Ok("1")
        && let Some(path) = std::env::var_os("VOXTUX_TEST_DATA")
    {
        return path.into();
    }
    std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(".config")
        })
        .join("VoxTux")
}
fn socket_server(listener: UnixListener, tx: Sender<Request>, testing: bool) {
    thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let tx = tx.clone();
            thread::spawn(move || {
                let mut stream = stream;
                let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
                let _ = stream.set_write_timeout(Some(Duration::from_secs(3)));
                let mut line = String::new();
                if BufReader::new(&stream)
                    .take(65537)
                    .read_line(&mut line)
                    .is_err()
                    || line.len() > 65536
                {
                    return;
                }
                let Ok(value) = serde_json::from_str::<Value>(&line) else {
                    return;
                };
                let Some(action) = value["action"].as_str() else {
                    return;
                };
                if !testing && !["toggle", "show-main", "quit"].contains(&action) {
                    let _ = writeln!(stream, "{}", error("Unknown action"));
                    return;
                }
                if action == "toggle" && !process::session_active() {
                    let _ = writeln!(
                        stream,
                        "{}",
                        error("Unlock your active desktop session before recording.")
                    );
                    return;
                }
                let (reply, rx) = crossbeam_channel::bounded(1);
                let _ = tx.send(Request {
                    action: action.into(),
                    value: value["value"].clone(),
                    origin: Origin::Socket(reply),
                });
                let response = rx
                    .recv_timeout(Duration::from_secs(10))
                    .unwrap_or_else(|_| error("The app did not respond"));
                let _ = writeln!(stream, "{response}");
            });
        }
    });
}
pub fn run() -> Result<()> {
    let profile = profile();
    let mut store = Store::open(&profile)?;
    let lock = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .open(profile.join("instance.lock"))?;
    let args: Vec<_> = std::env::args().collect();
    let socket = profile.join("control.sock");
    if fs2::FileExt::try_lock_exclusive(&lock).is_err() {
        if args.iter().any(|v| v == "--background") {
            return Ok(());
        }
        let action = if args.iter().any(|v| v == "--quit") {
            "quit"
        } else if args.iter().any(|v| v == "--toggle") {
            "toggle"
        } else {
            "show-main"
        };
        let mut stream =
            UnixStream::connect(&socket).context("VoxTux is starting; try again shortly")?;
        stream.set_read_timeout(Some(Duration::from_secs(5)))?;
        writeln!(stream, "{}", json!({"action":action}))?;
        let mut reply = String::new();
        BufReader::new(stream).read_line(&mut reply)?;
        let reply: Value = serde_json::from_str(&reply)?;
        if reply["ok"] != true {
            bail!("{}", reply["error"]);
        }
        return Ok(());
    }
    if args.iter().any(|v| v == "--quit") {
        return Ok(());
    }
    gtk::init()?;
    glib::set_application_name("VoxTux");
    glib::set_prgname(Some("voxtux"));
    let testing = std::env::var("VOXTUX_TEST").as_deref() == Ok("1");
    if testing && let Ok(model) = std::env::var("VOXTUX_MODEL") {
        store.settings = store.settings.patched(json!({"speechModel":model}))?;
    }
    fs::create_dir_all(profile.join("Files"))?;
    let _ = fs::remove_file(&socket);
    let listener = UnixListener::bind(&socket)?;
    fs::set_permissions(&socket, fs::Permissions::from_mode(0o600))?;
    let (tx, rx) = crossbeam_channel::unbounded();
    socket_server(listener, tx.clone(), testing);
    let mode = Arc::new(Mutex::new(
        store.settings.shortcut["mode"]
            .as_str()
            .unwrap_or("double-alt")
            .into(),
    ));
    let shutdown = Arc::new(AtomicBool::new(false));
    let (key_tx, keys) = crossbeam_channel::unbounded();
    gesture::listen(mode.clone(), shutdown.clone(), key_tx, testing);
    let main = gtk::Window::new(gtk::WindowType::Toplevel);
    main.set_title("VoxTux");
    main.set_default_size(950, 750);
    main.set_size_request(880, 620);
    let _ = main.set_icon_from_file("/app/assets/icon.png");
    main.connect_delete_event(|w, _| {
        w.hide();
        glib::Propagation::Stop
    });
    let view = web::create(tx.clone());
    main.add(&view);
    view.show();
    let mut command = format!(
        "{} --toggle",
        quote(&std::env::var("VOXTUX_HOST_LAUNCHER").unwrap_or_else(|_| {
            std::env::current_exe()
                .unwrap()
                .to_string_lossy()
                .into_owned()
        }))
    );
    if testing && let Ok(container) = std::env::var("VOXTUX_TEST_CONTAINER_NAME") {
        command = format!(
            "podman exec {} env VOXTUX_TEST=1 {} {} --toggle",
            quote(&container),
            quote(&format!("VOXTUX_TEST_DATA={}", profile.display())),
            quote(&std::env::current_exe()?.to_string_lossy()),
        );
    }
    let panel = panel::Panel::new(tx.clone())?;
    let mut recorder = Recorder::new();
    recorder.prepare(store.settings.clone());
    let app = Rc::new(RefCell::new(App {
        store,
        recorder,
        main: main.clone(),
        view: view.clone(),
        panel,
        tx: tx.clone(),
        rx,
        keys,
        mode,
        shutdown: shutdown.clone(),
        modifiers: Arc::new(AtomicBool::new(false)),
        focused: Arc::new(AtomicBool::new(false)),
        cancel_delivery: Arc::new(AtomicBool::new(false)),
        delivering: false,
        shortcut_ready: false,
        profile,
        command,
        testing,
        last_status: String::new(),
        last_emit: Instant::now(),
    }));
    let state = app.clone();
    glib::timeout_add_local(Duration::from_millis(20), move || {
        state.borrow_mut().tick();
        glib::ControlFlow::Continue
    });
    let quit = tx.clone();
    glib::source::unix_signal_add_local(libc::SIGTERM, move || {
        let _ = quit.send(Request::new("quit"));
        glib::ControlFlow::Continue
    });
    let _tray = if !testing {
        use ksni::blocking::TrayMethods;
        Tray { tx: tx.clone() }.spawn().ok()
    } else {
        None
    };
    if args.iter().any(|v| v == "--toggle") {
        if process::session_active() {
            let _ = tx.send(Request::new("toggle"));
        }
    } else if !args.iter().any(|v| v == "--background") {
        main.show_all();
        main.present();
    }
    gtk::main();
    shutdown.store(true, Ordering::Relaxed);
    app.borrow().cancel_delivery.store(true, Ordering::Relaxed);
    app.borrow_mut().recorder.cancel();
    let _ = fs::remove_file(socket);
    drop(lock);
    Ok(())
}
impl App {
    fn snapshot(&self) -> Value {
        let mut status = serde_json::to_value(&self.recorder.status).unwrap();
        let settings = &self.store.settings;
        let ready = engine::available(settings);
        for(k,v)in json!({"ready":ready,"engineError":if ready{""}else{"Speech files unavailable. Rebuild the VoxTux app container."},"modelName":settings.model_name(),"containerized":true,"runtime":"rust","entries":self.store.value["entries"],"settings":settings,"shortcutLabel":shortcuts::label(&settings.shortcut),"customShortcutAvailable":self.cosmic(),"shortcutAvailable":self.shortcut_ready,"shortcutCommand":self.command,"dataDirectory":self.profile,"session":std::env::var("XDG_SESSION_TYPE").unwrap_or_default(),"desktop":std::env::var("XDG_CURRENT_DESKTOP").unwrap_or_else(|_|"Linux".into()),"version":env!("CARGO_PKG_VERSION")}).as_object().unwrap(){status[k]=v.clone();}
        status
    }
    fn cosmic(&self) -> bool {
        std::env::var("XDG_CURRENT_DESKTOP")
            .unwrap_or_default()
            .to_lowercase()
            .contains("cosmic")
    }
    fn shortcut_file(&self) -> PathBuf {
        if self.testing && std::env::var("VOXTUX_TEST_COSMIC").as_deref() != Ok("1") {
            self.profile.join("cosmic-shortcuts")
        } else {
            PathBuf::from(std::env::var("HOME").unwrap_or_default())
                .join(".config/cosmic/com.system76.CosmicSettings.Shortcuts/v1/custom")
        }
    }
    fn refresh(&self) {
        web::event(&self.view, "refresh", Value::Null);
    }
    fn toggle(&mut self) -> Result<()> {
        if self.delivering {
            return Ok(());
        }
        if ["recording", "starting"].contains(&self.recorder.status.phase.as_str()) {
            self.recorder.stop();
        } else if !self.recorder.active() {
            if self.store.settings.auto_paste {
                self.main.hide();
            }
            self.recorder.start(self.store.settings.clone())?;
        }
        Ok(())
    }
    fn call(&mut self, action: &str, value: Value) -> Result<Value> {
        match action {
            "snapshot" => return Ok(self.snapshot()),
            "show-main" => {
                self.main.show_all();
                self.main.present();
            }
            "toggle" => self.toggle()?,
            "finish" => self.recorder.stop(),
            "cancel" => {
                self.cancel_delivery.store(true, Ordering::Relaxed);
                self.recorder.cancel();
            }
            "quit" => {
                self.cancel_delivery.store(true, Ordering::Relaxed);
                self.shutdown.store(true, Ordering::Relaxed);
                self.recorder.cancel();
                gtk::main_quit();
            }
            "settings" => {
                if self.recorder.active() || self.delivering {
                    bail!("Finish or cancel the recording before changing settings.");
                }
                let next = self.store.settings.patched(value.clone())?;
                let path = self.shortcut_file();
                let mut rollback = None;
                if value.get("shortcut").is_some() {
                    if next.shortcut["mode"] == "custom" && !self.cosmic() {
                        bail!("Custom combinations currently require COSMIC.");
                    }
                    rollback = shortcuts::apply(
                        &path,
                        Path::new(
                            "/usr/share/cosmic/com.system76.CosmicSettings.Shortcuts/v1/defaults",
                        ),
                        &self.command,
                        &next.shortcut,
                    )?;
                }
                if let Err(e) = self.store.save_settings(next) {
                    if let Some((old, new)) = rollback
                        && fs::read_to_string(&path).ok().as_ref() == Some(&new)
                    {
                        let _ = atomic_write(&path, old.as_bytes());
                    }
                    return Err(e);
                }
                *self.mode.lock().unwrap() = self.store.settings.shortcut["mode"]
                    .as_str()
                    .unwrap()
                    .into();
                if value.get("speechModel").is_some() {
                    self.recorder.prepare(self.store.settings.clone());
                }
                self.refresh();
            }
            "data-folder" => {
                let path = self.profile.clone();
                thread::spawn(move || {
                    let _ = process::send(
                        "xdg-open",
                        &[&path.to_string_lossy()],
                        vec![],
                        Duration::from_secs(5),
                    );
                });
            }
            "test-inspect" if self.testing => {
                let mut data = self.snapshot();
                data["panel"] = self.panel.inspect();
                data["mainVisible"] = json!(self.main.is_visible());
                data["mainFocused"] = json!(self.main.is_active());
                data["delivering"] = json!(self.delivering);
                return Ok(data);
            }
            "test-target" if self.testing => self.panel.test_target(),
            "test-hide" if self.testing => self.main.hide(),
            "test-import" if self.testing => self.recorder.import(
                self.store.settings.clone(),
                Path::new(value.as_str().context("Expected file path")?),
            )?,
            "test-remove" if self.testing => {
                self.store
                    .remove(value.as_str().context("Expected entry ID")?)?;
                self.refresh();
            }
            _ => bail!("Unknown action"),
        }
        Ok(Value::Null)
    }
    fn request(&mut self, request: Request) {
        let Request {
            action,
            value,
            origin,
        } = request;
        if action == "internal-reply" {
            web::respond(&self.view, origin, value);
            return;
        }
        if action == "delivery-done" && matches!(origin, Origin::None) {
            self.delivering = false;
            if value["epoch"].as_u64() == Some(self.recorder.epoch) {
                self.recorder.status.message = value["message"]
                    .as_str()
                    .unwrap_or("Transcription saved")
                    .into();
            }
            return;
        }
        if action == "test-script" && self.testing {
            let script = value.as_str().unwrap_or("").to_owned();
            let view = self.view.clone();
            self.view.evaluate_javascript(
                &script,
                None,
                None,
                gio::Cancellable::NONE,
                move |result| {
                    let response = match result {
                        Ok(v) => success(json!(v.to_str().to_string())),
                        Err(e) => error(e),
                    };
                    web::respond(&view, origin, response);
                },
            );
            return;
        }
        if action == "test-snapshot" && self.testing {
            let path = self.profile.join("dashboard.png");
            let view = self.view.clone();
            self.view.snapshot(
                webkit2gtk::SnapshotRegion::Visible,
                webkit2gtk::SnapshotOptions::NONE,
                gio::Cancellable::NONE,
                move |result| {
                    let result = (|| -> Result<Value> {
                        let surface = result?;
                        surface.write_to_png(&mut fs::File::create(&path)?)?;
                        Ok(json!(path))
                    })();
                    web::respond(&view, origin, result.map(success).unwrap_or_else(error));
                },
            );
            return;
        }
        if ["microphone", "copy", "copy-command"].contains(&action.as_str()) {
            let text = if action == "copy-command" {
                Some(self.command.clone())
            } else if action == "copy" {
                self.store.value["entries"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|e| e["id"] == value)
                    .and_then(|e| e["text"].as_str())
                    .map(String::from)
            } else {
                None
            };
            let tx = self.tx.clone();
            thread::spawn(move || {
                let result = if action == "microphone" {
                    process::run(
                        "pactl",
                        &["get-default-source"],
                        vec![],
                        Duration::from_secs(3),
                        None,
                    )
                    .map(|b| json!(String::from_utf8_lossy(&b).trim()))
                } else {
                    text.context("Transcript not found")
                        .and_then(|s| copy(&s))
                        .map(|_| Value::Null)
                };
                let _ = tx.send(Request {
                    action: "internal-reply".into(),
                    value: match result {
                        Ok(v) => success(v),
                        Err(e) => error(e),
                    },
                    origin,
                });
            });
            return;
        }
        if ["remove", "export", "import"].contains(&action.as_str()) {
            if action == "import" && (self.recorder.active() || self.delivering) {
                web::respond(
                    &self.view,
                    origin,
                    error("Finish or cancel the recording before importing audio."),
                );
                return;
            }
            self.dialog(&action, value);
            web::respond(&self.view, origin, success(Value::Null));
            return;
        }
        let result = self.call(&action, value);
        if let Err(e) = &result
            && ["toggle", "finish", "test-import"].contains(&action.as_str())
        {
            self.recorder.fail(e.to_string());
        }
        web::respond(
            &self.view,
            origin,
            match result {
                Ok(v) => success(v),
                Err(e) => error(e),
            },
        );
    }
    fn dialog(&self, action: &str, value: Value) {
        if action == "remove" {
            if !self.store.value["entries"]
                .as_array()
                .unwrap()
                .iter()
                .any(|e| e["id"] == value)
            {
                return;
            }
            let dialog = gtk::MessageDialog::new(
                Some(&self.main),
                gtk::DialogFlags::MODAL,
                gtk::MessageType::Question,
                gtk::ButtonsType::None,
                "Delete this transcript from history?",
            );
            dialog.set_title("Delete transcript?");
            dialog.set_secondary_text(Some(
                "This cannot be undone. Export it first if you need a copy.",
            ));
            dialog.add_button("Keep", gtk::ResponseType::Cancel);
            dialog.add_button("Delete", gtk::ResponseType::Accept);
            dialog.set_default_response(gtk::ResponseType::Cancel);
            let tx = self.tx.clone();
            dialog.connect_response(move |d, response| {
                if response == gtk::ResponseType::Accept {
                    let _ = tx.send(Request {
                        action: "confirmed-remove".into(),
                        value: value.clone(),
                        origin: Origin::None,
                    });
                }
                d.close();
            });
            dialog.show();
        } else {
            let import = action == "import";
            let dialog = gtk::FileChooserDialog::new(
                Some(if import {
                    "Transcribe a WAV file"
                } else {
                    "Export transcripts"
                }),
                Some(&self.main),
                if import {
                    gtk::FileChooserAction::Open
                } else {
                    gtk::FileChooserAction::Save
                },
            );
            dialog.add_button("Cancel", gtk::ResponseType::Cancel);
            dialog.add_button(
                if import { "Open" } else { "Save" },
                gtk::ResponseType::Accept,
            );
            dialog.set_current_folder(self.profile.join("Files"));
            let filter = gtk::FileFilter::new();
            filter.set_name(Some(if import { "WAV audio" } else { "Text" }));
            filter.add_pattern(if import { "*.wav" } else { "*.txt" });
            dialog.add_filter(filter);
            if !import {
                dialog.set_current_name(&format!(
                    "VoxTux-{}.txt",
                    chrono::Utc::now().format("%Y-%m-%d")
                ));
                dialog.set_do_overwrite_confirmation(true);
            }
            let tx = self.tx.clone();
            dialog.connect_response(move |d, response| {
                if response == gtk::ResponseType::Accept
                    && let Some(path) = d.filename()
                {
                    let _ = tx.send(Request {
                        action: if import {
                            "selected-import"
                        } else {
                            "selected-export"
                        }
                        .into(),
                        value: json!(path),
                        origin: Origin::None,
                    });
                }
                d.close();
            });
            dialog.show();
        }
    }
    fn tick(&mut self) {
        self.focused.store(
            gtk::Window::list_toplevels()
                .into_iter()
                .filter_map(|widget| widget.downcast::<gtk::Window>().ok())
                .any(|window| {
                    window.is_active()
                        && !self
                            .panel
                            .target
                            .as_ref()
                            .is_some_and(|(target, _)| self.testing && *target == window)
                }),
            Ordering::Relaxed,
        );
        while let Ok(event) = self.keys.try_recv() {
            match event {
                KeyEvent::State(count, modifiers) => {
                    self.modifiers.store(modifiers, Ordering::Relaxed);
                    if self.shortcut_ready != (count > 0) {
                        self.shortcut_ready = count > 0;
                        self.refresh();
                    }
                }
                KeyEvent::Toggle => {
                    let tx = self.tx.clone();
                    thread::spawn(move || {
                        if process::session_active() {
                            let _ = tx.send(Request::new("toggle"));
                        }
                    });
                }
            }
        }
        while let Ok(request) = self.rx.try_recv() {
            if matches!(request.origin, Origin::None)
                && ["confirmed-remove", "selected-import", "selected-export"]
                    .contains(&request.action.as_str())
            {
                let result = match request.action.as_str() {
                    "confirmed-remove" => self.store.remove(request.value.as_str().unwrap_or("")),
                    "selected-import" => self.recorder.import(
                        self.store.settings.clone(),
                        Path::new(request.value.as_str().unwrap_or("")),
                    ),
                    _ => {
                        let text = self.store.value["entries"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .map(|e| {
                                format!(
                                    "{}\n{}",
                                    e["createdAt"].as_str().unwrap_or(""),
                                    e["text"].as_str().unwrap_or("")
                                )
                            })
                            .collect::<Vec<_>>()
                            .join("\n\n");
                        atomic_write(
                            Path::new(request.value.as_str().unwrap_or("")),
                            text.as_bytes(),
                        )
                    }
                };
                if let Err(e) = result {
                    self.recorder.fail(e.to_string());
                }
                self.refresh();
                continue;
            }
            self.request(request);
        }
        self.recorder.tick();
        if let Some(completed) = self.recorder.completed.take() {
            if let Err(e) = self.store.add(completed.entry.clone()) {
                self.recorder
                    .fail(format!("Could not save transcription: {e}"));
            } else {
                self.refresh();
                self.delivering = true;
                self.cancel_delivery = Arc::new(AtomicBool::new(false));
                let cancel = self.cancel_delivery.clone();
                let modifiers = self.modifiers.clone();
                let focused = self.focused.clone();
                let tx = self.tx.clone();
                thread::spawn(move || {
                    let message = deliver(
                        &completed.entry,
                        &completed.settings,
                        cancel,
                        modifiers,
                        focused,
                    );
                    let _ = tx.send(Request {
                        action: "delivery-done".into(),
                        value: json!({"epoch":completed.epoch,"message":message}),
                        origin: Origin::None,
                    });
                });
            }
        }
        let status = serde_json::to_value(&self.recorder.status).unwrap();
        let encoded = status.to_string();
        if encoded != self.last_status
            && (self.last_emit.elapsed() > Duration::from_millis(60)
                || self.recorder.status.phase != "recording")
        {
            self.panel
                .update(&self.recorder.status, &self.store.settings);
            web::event(&self.view, "status", status);
            self.last_status = encoded;
            self.last_emit = Instant::now();
        }
    }
}
fn copy(text: &str) -> Result<()> {
    process::send(
        "wl-copy",
        &["--type", "text/plain;charset=utf-8"],
        text.as_bytes().to_vec(),
        Duration::from_secs(3),
    )
}
fn deliver(
    entry: &Value,
    settings: &Settings,
    cancel: Arc<AtomicBool>,
    modifiers: Arc<AtomicBool>,
    focused: Arc<AtomicBool>,
) -> String {
    let text = entry["text"].as_str().unwrap_or("");
    let mut copied = settings.copy_on_complete && copy(text).is_ok();
    if entry["kind"] != "microphone" || !settings.auto_paste {
        return if copied {
            "Copied — ready to paste"
        } else {
            "Transcription saved"
        }
        .into();
    }
    let deadline = Instant::now() + Duration::from_secs(3);
    while modifiers.load(Ordering::Relaxed)
        && Instant::now() < deadline
        && !cancel.load(Ordering::Relaxed)
    {
        thread::sleep(Duration::from_millis(20));
    }
    if cancel.load(Ordering::Relaxed) {
        return "Transcription saved".into();
    }
    if !modifiers.load(Ordering::Relaxed)
        && !focused.load(Ordering::Relaxed)
        && process::session_active()
        && !focused.load(Ordering::Relaxed)
        && !cancel.load(Ordering::Relaxed)
        && process::run(
            "wtype",
            &["-"],
            process::safe_text(text).into_bytes(),
            Duration::from_secs(15),
            Some(cancel),
        )
        .is_ok()
    {
        return "Inserted at your cursor".into();
    }
    if !copied {
        copied = copy(text).is_ok();
    }
    if copied {
        "Saved and copied — paste with your app’s paste shortcut"
    } else {
        "Saved — open History to copy your transcript"
    }
    .into()
}
struct Tray {
    tx: Sender<Request>,
}
impl ksni::Tray for Tray {
    fn id(&self) -> String {
        "voxtux".into()
    }
    fn title(&self) -> String {
        "VoxTux".into()
    }
    fn icon_name(&self) -> String {
        "audio-input-microphone".into()
    }
    fn activate(&mut self, _x: i32, _y: i32) {
        let _ = self.tx.send(Request::new("show-main"));
    }
    fn menu(&self) -> Vec<ksni::MenuItem<Self>> {
        use ksni::menu::StandardItem;
        vec![
            StandardItem {
                label: "Open VoxTux".into(),
                activate: Box::new(|s: &mut Self| {
                    let _ = s.tx.send(Request::new("show-main"));
                }),
                ..Default::default()
            }
            .into(),
            StandardItem {
                label: "Start / stop recording".into(),
                activate: Box::new(|s: &mut Self| {
                    let _ = s.tx.send(Request::new("toggle"));
                }),
                ..Default::default()
            }
            .into(),
            ksni::MenuItem::Separator,
            StandardItem {
                label: "Quit VoxTux".into(),
                activate: Box::new(|s: &mut Self| {
                    let _ = s.tx.send(Request::new("quit"));
                }),
                ..Default::default()
            }
            .into(),
        ]
    }
}
