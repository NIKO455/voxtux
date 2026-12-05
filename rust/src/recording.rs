use crate::{
    audio::{self, MAX_SAMPLES, Phrases, RATE},
    engine::{self, Decoded, Job, Kind},
    store::Settings,
};
use anyhow::{Context, Result, bail};
use crossbeam_channel::{Receiver, Sender};
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    collections::VecDeque,
    io::Read,
    os::unix::process::ExitStatusExt,
    path::Path,
    process::{Command, Stdio},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU32, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub phase: String,
    pub level: f32,
    pub elapsed: f64,
    pub message: String,
    pub partial_text: String,
    pub preview_unavailable: bool,
    pub latest_id: Option<String>,
}
impl Default for Status {
    fn default() -> Self {
        Self {
            phase: "idle".into(),
            level: 0.0,
            elapsed: 0.0,
            message: String::new(),
            partial_text: String::new(),
            preview_unavailable: false,
            latest_id: None,
        }
    }
}
enum AudioEvent {
    Samples(Vec<f32>),
    Closed(Result<()>),
}
struct Capture {
    pid: Arc<AtomicU32>,
    stopping: Arc<AtomicBool>,
    rx: Receiver<AudioEvent>,
}
impl Capture {
    fn start() -> Result<Self> {
        let mut command = Command::new("pw-record");
        command.args([
            "--rate",
            "16000",
            "--channels",
            "1",
            "--format",
            "s16",
            "--media-role",
            "Communication",
        ]);
        if std::env::var("VOXTUX_TEST").as_deref() == Ok("1")
            && let Ok(sink) = std::env::var("VOXTUX_TEST_SINK")
        {
            command.args(["--target", &sink, "-P", "{\"stream.capture.sink\":true}"]);
        }
        let mut child = command
            .arg("-")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .context("Could not start PipeWire recording")?;
        let pid = Arc::new(AtomicU32::new(child.id()));
        let thread_pid = pid.clone();
        let stopping = Arc::new(AtomicBool::new(false));
        let thread_stopping = stopping.clone();
        let mut stdout = child.stdout.take().unwrap();
        let stderr = child.stderr.take().unwrap();
        let (tx, rx) = crossbeam_channel::bounded(256);
        thread::spawn(move || {
            let errors = thread::spawn(move || {
                let mut b = String::new();
                let _ = stderr.take(4000).read_to_string(&mut b);
                b
            });
            let mut odd = None;
            let mut buffer = [0u8; 4096];
            let result = (|| -> Result<()> {
                loop {
                    let n = stdout.read(&mut buffer)?;
                    if n == 0 {
                        break;
                    }
                    let mut bytes = Vec::with_capacity(n + 1);
                    if let Some(v) = odd.take() {
                        bytes.push(v);
                    }
                    bytes.extend(&buffer[..n]);
                    if bytes.len() % 2 != 0 {
                        odd = bytes.pop();
                    }
                    let samples = bytes
                        .as_chunks::<2>()
                        .0
                        .iter()
                        .map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.0)
                        .collect();
                    if tx.send(AudioEvent::Samples(samples)).is_err() {
                        break;
                    }
                }
                Ok(())
            })();
            let status = child.wait();
            thread_pid.store(0, Ordering::Relaxed);
            let error = errors.join().unwrap_or_default();
            let result = result.and_then(|_| {
                let status = status?;
                if capture_exit_ok(status, thread_stopping.load(Ordering::Relaxed)) {
                    Ok(())
                } else {
                    bail!("Microphone stopped ({status}): {error}")
                }
            });
            let _ = tx.send(AudioEvent::Closed(result));
        });
        Ok(Self { pid, stopping, rx })
    }
    fn signal(&self, signal: i32) {
        self.stopping.store(true, Ordering::Relaxed);
        let pid = self.pid.load(Ordering::Relaxed);
        if pid > 0 {
            unsafe {
                libc::kill(pid as i32, signal);
            }
        }
    }
}
impl Drop for Capture {
    fn drop(&mut self) {
        self.signal(libc::SIGKILL);
    }
}

fn capture_exit_ok(status: std::process::ExitStatus, stopping: bool) -> bool {
    // PipeWire 0.3.65 exits 1 for a requested SIGINT even after valid capture.
    status.success()
        || (stopping
            && (matches!(status.code(), Some(1 | 130))
                || matches!(status.signal(), Some(libc::SIGINT | libc::SIGKILL))))
}
struct Session {
    cancel: Arc<AtomicBool>,
    settings: Settings,
    source: String,
    kind: &'static str,
    phrases: Phrases,
    committed: Vec<String>,
    total: usize,
    energy: f64,
    revision: usize,
    started: Instant,
    stopped: Option<Instant>,
    last_preview: Instant,
    preview_samples: usize,
}
pub struct Completed {
    pub entry: Value,
    pub settings: Settings,
    pub epoch: u64,
}
pub struct Recorder {
    pub status: Status,
    pub epoch: u64,
    pub completed: Option<Completed>,
    capture: Option<Capture>,
    session: Option<Session>,
    jobs: Sender<Job>,
    results: Receiver<Decoded>,
    pending: VecDeque<Job>,
    busy: bool,
    busy_cancel: Option<Arc<AtomicBool>>,
}
impl Recorder {
    pub fn new() -> Self {
        let (jobs, rx) = crossbeam_channel::unbounded();
        let (tx, results) = crossbeam_channel::unbounded();
        engine::start(rx, tx);
        Self {
            status: Status::default(),
            epoch: 0,
            completed: None,
            capture: None,
            session: None,
            jobs,
            results,
            pending: VecDeque::new(),
            busy: false,
            busy_cancel: None,
        }
    }
    pub fn active(&self) -> bool {
        self.session.is_some()
    }
    pub fn prepare(&mut self, settings: Settings) {
        if self.active() {
            return;
        }
        self.cancel();
        self.pending.push_back(Job {
            cancel: Arc::new(AtomicBool::new(false)),
            epoch: self.epoch,
            kind: Kind::Warm,
            settings,
            samples: vec![],
            revision: 0,
        });
        self.dispatch();
    }
    fn begin(&mut self, settings: Settings, kind: &'static str, source: String) -> Result<()> {
        if self.active() {
            bail!("Finish or cancel the current recording first.");
        }
        if !engine::available(&settings) {
            bail!("Speech model files are unavailable. Rebuild the VoxTux app container.");
        }
        self.epoch += 1;
        self.completed = None;
        self.status = Status::default();
        self.session = Some(Session {
            cancel: Arc::new(AtomicBool::new(false)),
            settings,
            source,
            kind,
            phrases: Phrases::default(),
            committed: vec![],
            total: 0,
            energy: 0.0,
            revision: 0,
            started: Instant::now(),
            stopped: None,
            last_preview: Instant::now(),
            preview_samples: 0,
        });
        Ok(())
    }
    pub fn start(&mut self, settings: Settings) -> Result<()> {
        self.begin(settings, "microphone", "Microphone".into())?;
        match Capture::start() {
            Ok(capture) => {
                self.capture = Some(capture);
                self.status.phase = "starting".into();
                Ok(())
            }
            Err(e) => {
                self.session = None;
                Err(e)
            }
        }
    }
    pub fn import(&mut self, settings: Settings, path: &Path) -> Result<()> {
        if path.metadata()?.len() > (MAX_SAMPLES * 2 + 1024 * 1024) as u64 {
            bail!("Audio must be 15 minutes or shorter.");
        }
        let samples = audio::read_wav(&std::fs::read(path)?)?;
        if samples.len() < RATE / 2 || audio::rms(&samples) < 0.00015 {
            bail!("Audio is too short or silent.");
        }
        self.begin(
            settings,
            "file",
            path.file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
        )?;
        let s = self.session.as_mut().unwrap();
        s.total = samples.len();
        s.stopped = Some(Instant::now());
        self.status.elapsed = s.total as f64 / RATE as f64;
        self.status.phase = "transcribing".into();
        self.enqueue(Kind::Import, samples);
        self.dispatch();
        Ok(())
    }
    pub fn stop(&mut self) {
        if !["starting", "recording"].contains(&self.status.phase.as_str()) {
            return;
        }
        if let Some(s) = self.session.as_mut() {
            s.stopped = Some(Instant::now());
        }
        self.status.phase = "stopping".into();
        self.status.level = 0.0;
        if let Some(c) = &self.capture {
            c.signal(libc::SIGINT);
        }
    }
    pub fn cancel(&mut self) {
        if let Some(cancel) = &self.busy_cancel {
            cancel.store(true, Ordering::Relaxed);
        }
        if let Some(session) = &self.session {
            session.cancel.store(true, Ordering::Relaxed);
        }
        self.epoch += 1;
        self.capture = None;
        self.session = None;
        self.pending.clear();
        self.completed = None;
        self.status = Status::default();
    }
    pub fn fail(&mut self, message: String) {
        self.cancel();
        self.status.phase = "error".into();
        self.status.message = message;
    }
    fn enqueue(&mut self, kind: Kind, samples: Vec<f32>) {
        if let Some(s) = &self.session {
            self.pending.push_back(Job {
                cancel: s.cancel.clone(),
                epoch: self.epoch,
                kind,
                settings: s.settings.clone(),
                samples,
                revision: s.revision,
            });
        }
    }
    fn dispatch(&mut self) {
        if !self.busy
            && let Some(job) = self.pending.pop_front()
        {
            self.busy_cancel = Some(job.cancel.clone());
            self.busy = self.jobs.send(job).is_ok();
            if !self.busy {
                self.fail("Speech worker disconnected. Restart VoxTux.".into());
            }
        }
    }
    fn accept(&mut self, samples: Vec<f32>) {
        let Some(s) = self.session.as_mut() else {
            return;
        };
        let room = MAX_SAMPLES.saturating_sub(s.total);
        let samples = &samples[..samples.len().min(room)];
        s.total += samples.len();
        s.energy += samples.iter().map(|x| (*x as f64).powi(2)).sum::<f64>();
        self.status.elapsed = s.total as f64 / RATE as f64;
        self.status.level = (audio::rms(samples) * 6.0).min(1.0);
        if s.stopped.is_none() {
            self.status.phase = "recording".into();
        }
        s.phrases.push(samples);
        let mut phrases = vec![];
        if s.settings.speech_model == "parakeet-v3" {
            while let Some(part) = s.phrases.take_ready() {
                s.revision += 1;
                phrases.push(part);
            }
        }
        let maximum = s.total >= MAX_SAMPLES;
        for phrase in phrases {
            self.enqueue(Kind::Commit, phrase);
        }
        if maximum {
            self.stop();
        }
    }
    fn captured(&mut self, result: Result<()>) {
        self.capture = None;
        let Some(s) = self.session.as_mut() else {
            return;
        };
        if let Err(e) = result {
            self.fail(e.to_string());
            return;
        }
        if s.stopped.is_none() {
            self.fail("The microphone disconnected. Check your input device and try again.".into());
            return;
        }
        if s.total < RATE / 2 {
            self.fail("That recording was too short. Speak for at least half a second.".into());
            return;
        }
        if (s.energy / s.total as f64).sqrt() < 0.00015 {
            self.fail("The recording was silent. Check that your microphone is unmuted.".into());
            return;
        }
        let tail = std::mem::take(&mut s.phrases.tail);
        self.status.phase = "transcribing".into();
        self.status.level = 0.0;
        self.enqueue(Kind::Final, tail);
    }
    fn decoded(&mut self, decoded: Decoded) {
        self.busy = false;
        self.busy_cancel = None;
        if decoded.kind == Kind::Warm {
            if decoded.epoch == self.epoch
                && let Err(error) = decoded.result
            {
                self.fail(error.to_string());
            }
            return;
        }
        if decoded.epoch != self.epoch || self.session.is_none() {
            return;
        }
        let text = match decoded.result {
            Ok(v) => v,
            Err(e) => {
                if decoded.kind == Kind::Preview {
                    self.status.preview_unavailable = true;
                } else {
                    self.fail(e.to_string());
                }
                return;
            }
        };
        let s = self.session.as_mut().unwrap();
        match decoded.kind {
            Kind::Warm => unreachable!(),
            Kind::Preview => {
                if s.stopped.is_none() && s.revision == decoded.revision {
                    self.status.partial_text = join(&s.committed, &text);
                    self.status.preview_unavailable = false;
                }
            }
            Kind::Commit => {
                if !text.is_empty() {
                    s.committed.push(text);
                }
                self.status.partial_text = s.committed.join(" ");
            }
            Kind::Final | Kind::Import => {
                let text = join(&s.committed, &text);
                if text.is_empty() {
                    self.fail(
                        "No speech was detected. Try speaking closer to the microphone.".into(),
                    );
                    return;
                }
                let id = uuid::Uuid::new_v4().to_string();
                let entry = json!({"id":id,"text":text,"createdAt":chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis,true),"duration":s.total as f64/RATE as f64,"processingSeconds":s.stopped.unwrap_or(s.started).elapsed().as_secs_f64(),"model":s.settings.model_name(),"speechModel":s.settings.speech_model,"source":s.source,"kind":s.kind,"language":s.settings.language,"backend":"bundled","runtime":"rust"});
                self.completed = Some(Completed {
                    entry,
                    settings: s.settings.clone(),
                    epoch: self.epoch,
                });
                self.session = None;
                self.status.phase = "idle".into();
                self.status.message = "Transcription saved".into();
                self.status.latest_id = Some(id);
                self.status.partial_text = text;
                self.status.level = 0.0;
            }
        }
    }
    pub fn tick(&mut self) {
        let events: Vec<_> = self
            .capture
            .as_ref()
            .map(|c| c.rx.try_iter().collect())
            .unwrap_or_default();
        for event in events {
            match event {
                AudioEvent::Samples(samples) => self.accept(samples),
                AudioEvent::Closed(result) => self.captured(result),
            }
        }
        while let Ok(decoded) = self.results.try_recv() {
            self.decoded(decoded);
        }
        if let Some(s) = &self.session {
            if s.total == 0 && s.started.elapsed() > Duration::from_secs(8) {
                self.fail(
                    "No audio arrived from PipeWire. Check your microphone in Sound settings."
                        .into(),
                );
            } else if self.status.phase == "stopping"
                && s.stopped
                    .is_some_and(|t| t.elapsed() > Duration::from_secs(3))
                && let Some(c) = &self.capture
            {
                c.signal(libc::SIGKILL);
            }
        }
        if !self.busy
            && self.pending.is_empty()
            && self.status.phase == "recording"
            && let Some(s) = self.session.as_mut()
        {
            let parakeet = s.settings.speech_model == "parakeet-v3";
            let interval = if parakeet { 800 } else { 3000 };
            let count = s.phrases.tail.len();
            if s.last_preview.elapsed() >= Duration::from_millis(interval)
                && count >= RATE * 4 / 5
                && count != s.preview_samples
            {
                let start = count.saturating_sub(RATE * if parakeet { 8 } else { 20 });
                let samples = s.phrases.tail[start..].to_vec();
                s.last_preview = Instant::now();
                s.preview_samples = count;
                if audio::rms(&samples) > 0.00015 {
                    self.enqueue(Kind::Preview, samples);
                }
            }
        }
        self.dispatch();
    }
}
impl Default for Recorder {
    fn default() -> Self {
        Self::new()
    }
}
fn join(parts: &[String], tail: &str) -> String {
    parts
        .iter()
        .map(String::as_str)
        .chain(std::iter::once(tail))
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod capture_tests {
    use super::*;
    #[test]
    fn intentional_pipewire_stop_is_distinct_from_capture_failure() {
        let one = std::process::ExitStatus::from_raw(1 << 8);
        assert!(capture_exit_ok(one, true));
        assert!(!capture_exit_ok(one, false));
        assert!(!capture_exit_ok(
            std::process::ExitStatus::from_raw(libc::SIGSEGV),
            true
        ));
    }
}
