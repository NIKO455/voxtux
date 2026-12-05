use super::{Origin, Request};
use crate::{recording::Status, store::Settings};
use crossbeam_channel::Sender;
use gtk::{cairo, pango, prelude::*};
use gtk_layer_shell::{Edge, KeyboardMode, Layer, LayerShell};
use serde_json::{Value, json};
use std::{cell::RefCell, rc::Rc};
const WIDTH: i32 = 456;
const HEIGHT: i32 = 48;
pub struct Panel {
    pub window: gtk::Window,
    layout: gtk::Fixed,
    canvas: gtk::DrawingArea,
    cancel: gtk::Button,
    finish: gtk::Button,
    state: Rc<RefCell<Status>>,
    pub target: Option<(gtk::Window, gtk::Entry)>,
    pointer: Rc<RefCell<Option<(f64, f64)>>>,
    clicks: Rc<RefCell<Vec<String>>>,
}
fn round(cr: &cairo::Context, x: f64, y: f64, w: f64, h: f64, r: f64) {
    cr.new_sub_path();
    for (cx, cy, start) in [
        (x + w - r, y + r, -90.0f64),
        (x + w - r, y + h - r, 0.0),
        (x + r, y + h - r, 90.0),
        (x + r, y + r, 180.0),
    ] {
        cr.arc(cx, cy, r, start.to_radians(), (start + 90.0).to_radians());
    }
    cr.close_path();
}
fn label(cr: &cairo::Context, text: &str, x: f64, width: i32, size: f64, right: bool) {
    let layout = pangocairo::functions::create_layout(cr);
    let mut font = pango::FontDescription::from_string("DejaVu Sans");
    font.set_absolute_size(size * pango::SCALE as f64);
    layout.set_font_description(Some(&font));
    layout.set_text(text);
    layout.set_width(width * pango::SCALE);
    layout.set_ellipsize(pango::EllipsizeMode::Start);
    if right {
        layout.set_alignment(pango::Alignment::Right);
    }
    let (_, h) = layout.pixel_size();
    cr.move_to(x, 20.0 - h as f64 / 2.0);
    cr.set_source_rgb(0.7, 0.7, 0.72);
    pangocairo::functions::show_layout(cr, &layout);
}
fn geometry(window: &gtk::Window) -> gdk::Rectangle {
    let display = gdk::Display::default().unwrap();
    window
        .window()
        .and_then(|w| display.monitor_at_window(&w))
        .or_else(|| display.monitor(0))
        .unwrap()
        .geometry()
}
fn bounds(window: &gtk::Window) -> Value {
    let r = geometry(window);
    json!({"x":r.x()+(r.width()-WIDTH)/2,"y":r.y()+56,"width":WIDTH,"height":HEIGHT})
}
impl Panel {
    pub fn new(tx: Sender<Request>) -> anyhow::Result<Self> {
        if !gtk_layer_shell::is_supported() {
            anyhow::bail!("This desktop does not support the native Wayland recorder.");
        }
        let window = gtk::Window::new(gtk::WindowType::Toplevel);
        window.set_title("VoxTux recorder");
        window.set_default_size(WIDTH, HEIGHT);
        window.set_resizable(false);
        window.set_app_paintable(true);
        window.set_accept_focus(false);
        if let Some(screen) = gtk::prelude::WidgetExt::screen(&window) {
            window.set_visual(screen.rgba_visual().as_ref());
        }
        window.init_layer_shell();
        window.set_namespace("voxtux-recorder");
        window.set_layer(Layer::Overlay);
        window.set_keyboard_mode(KeyboardMode::None);
        window.set_anchor(Edge::Top, true);
        window.set_exclusive_zone(-1);
        window.set_layer_shell_margin(Edge::Top, 56);
        let layout = gtk::Fixed::new();
        let canvas = gtk::DrawingArea::new();
        canvas.set_size_request(WIDTH, HEIGHT);
        layout.put(&canvas, 0, 0);
        window.add(&layout);
        let state = Rc::new(RefCell::new(Status::default()));
        let drawn = state.clone();
        canvas.connect_draw(move |_, cr| {
            let s = drawn.borrow();
            cr.set_operator(cairo::Operator::Clear);
            let _ = cr.paint();
            cr.set_operator(cairo::Operator::Over);
            for (offset, alpha) in [(4.0, 0.06), (3.0, 0.08), (2.0, 0.10)] {
                round(cr, 8.0, offset, 440.0, 40.0, 20.0);
                cr.set_source_rgba(0.0, 0.0, 0.0, alpha);
                let _ = cr.fill();
            }
            round(cr, 8.5, 0.5, 439.0, 39.0, 20.0);
            cr.set_source_rgba(0.09, 0.09, 0.09, 0.98);
            let _ = cr.fill_preserve();
            cr.set_source_rgba(1.0, 1.0, 1.0, 0.09);
            cr.set_line_width(1.0);
            let _ = cr.stroke();
            for i in 0..10 {
                let h = 3.0
                    + s.level as f64 * (6.0 + 9.0 * (i as f64 * 1.7 + s.elapsed * 8.0).sin().abs());
                round(cr, 54.0 + i as f64 * 4.0, 20.0 - h / 2.0, 2.0, h, 1.0);
                cr.set_source_rgb(0.79, 0.79, 0.81);
                let _ = cr.fill();
            }
            let fallback = match s.phase.as_str() {
                "starting" => "Opening microphone…",
                "recording" => "Listening…",
                "stopping" => "Finishing recording…",
                "transcribing" => "Transcribing…",
                "error" => &s.message,
                _ => "Ready",
            };
            label(
                cr,
                if s.partial_text.is_empty() || s.phase == "error" {
                    fallback
                } else {
                    &s.partial_text
                },
                104.0,
                256,
                12.0,
                false,
            );
            label(
                cr,
                &format!("{}:{:02}", s.elapsed as u64 / 60, s.elapsed as u64 % 60),
                370.0,
                28,
                11.0,
                true,
            );
            glib::Propagation::Stop
        });
        let css = gtk::CssProvider::new();
        css.load_from_data(b"button.recorder-control { background: transparent; border: 0; padding: 0; min-width: 0; min-height: 0; box-shadow: none; outline: none; }")?;
        let clicks = Rc::new(RefCell::new(vec![]));
        let mut buttons = vec![];
        for (action, x) in [("cancel", 12), ("finish", 412)] {
            let button = gtk::Button::new();
            button.set_size_request(32, 32);
            button.set_can_focus(false);
            button.set_focus_on_click(false);
            button.style_context().add_class("recorder-control");
            button
                .style_context()
                .add_provider(&css, gtk::STYLE_PROVIDER_PRIORITY_APPLICATION);
            let drawn = state.clone();
            button.connect_draw(move |button, cr| {
                let s = drawn.borrow();
                let busy = ["starting", "stopping", "transcribing"].contains(&s.phase.as_str());
                let finish = action == "finish";
                cr.arc(16.0, 16.0, 12.0, 0.0, std::f64::consts::TAU);
                if finish {
                    cr.set_source_rgba(0.94, 0.94, 0.95, if busy { 0.55 } else { 1.0 });
                } else {
                    cr.set_source_rgba(
                        1.0,
                        1.0,
                        1.0,
                        if button.state_flags().contains(gtk::StateFlags::PRELIGHT) {
                            0.10
                        } else {
                            0.045
                        },
                    );
                }
                let _ = cr.fill();
                cr.set_line_width(1.7);
                cr.set_line_cap(cairo::LineCap::Round);
                cr.set_line_join(cairo::LineJoin::Round);
                if finish {
                    cr.set_source_rgb(0.12, 0.12, 0.12);
                    if busy {
                        cr.arc(16.0, 16.0, 4.0, -1.5, 2.2);
                    } else {
                        cr.move_to(11.5, 16.0);
                        cr.line_to(14.5, 19.0);
                        cr.line_to(20.0, 13.0);
                    }
                } else {
                    cr.set_source_rgb(0.88, 0.88, 0.9);
                    cr.move_to(12.0, 12.0);
                    cr.line_to(20.0, 20.0);
                    cr.move_to(20.0, 12.0);
                    cr.line_to(12.0, 20.0);
                }
                let _ = cr.stroke();
                glib::Propagation::Stop
            });
            let send = tx.clone();
            let state = state.clone();
            let clicked = clicks.clone();
            button.connect_clicked(move |_| {
                let action = if action == "finish"
                    && ["idle", "error"].contains(&state.borrow().phase.as_str())
                {
                    "cancel"
                } else {
                    action
                };
                clicked.borrow_mut().push(action.to_owned());
                let _ = send.send(Request {
                    action: action.into(),
                    value: Value::Null,
                    origin: Origin::None,
                });
            });
            layout.put(&button, x, 4);
            buttons.push(button);
        }
        let pointer = Rc::new(RefCell::new(None));
        let position = pointer.clone();
        window.add_events(gdk::EventMask::POINTER_MOTION_MASK);
        window.connect_motion_notify_event(move |w, event| {
            let b = bounds(w);
            let (x, y) = event.root();
            *position.borrow_mut() =
                Some((b["x"].as_f64().unwrap() + x, b["y"].as_f64().unwrap() + y));
            glib::Propagation::Proceed
        });
        Ok(Self {
            window,
            layout,
            canvas,
            cancel: buttons.remove(0),
            finish: buttons.remove(0),
            state,
            target: None,
            pointer,
            clicks,
        })
    }
    pub fn update(&self, state: &Status, settings: &Settings) {
        *self.state.borrow_mut() = state.clone();
        self.layout.move_(
            &self.cancel,
            if settings.finish_on_left { 412 } else { 12 },
            4,
        );
        self.layout.move_(
            &self.finish,
            if settings.finish_on_left { 12 } else { 412 },
            4,
        );
        let label = if state.phase == "error" {
            "Dismiss recorder"
        } else {
            "Cancel recording"
        };
        self.cancel.set_tooltip_text(Some(label));
        self.finish.set_tooltip_text(Some("Finish recording"));
        self.finish.set_sensitive(
            !["starting", "stopping", "transcribing"].contains(&state.phase.as_str()),
        );
        if state.phase == "idle" {
            self.window.hide();
        } else if !self.window.is_visible() {
            self.window.show_all();
        }
        self.canvas.queue_draw();
        self.cancel.queue_draw();
        self.finish.queue_draw();
    }
    pub fn inspect(&self) -> Value {
        let r = geometry(&self.window);
        let point = self.pointer.borrow().map(|(x, y)| json!({"x":x,"y":y}));
        json!({"visible":self.window.is_visible(),"bounds":bounds(&self.window),"monitor":{"x":r.x(),"y":r.y(),"width":r.width(),"height":r.height()},"pointer":point,"clicks":*self.clicks.borrow(),"targetFocused":self.target.as_ref().is_some_and(|(w,_)|w.is_active()),"text":self.target.as_ref().map(|(_,e)|e.text().to_string()).unwrap_or_default()})
    }
    pub fn test_target(&mut self) {
        if self.target.is_some() {
            return;
        }
        let window = gtk::Window::new(gtk::WindowType::Toplevel);
        window.set_title("VoxTux Rust insertion test");
        window.init_layer_shell();
        window.set_namespace("voxtux-test-target");
        window.set_layer(Layer::Top);
        window.set_keyboard_mode(KeyboardMode::OnDemand);
        window.set_exclusive_zone(-1);
        let monitor = gdk::Display::default().unwrap().monitor(0).unwrap();
        window.set_monitor(&monitor);
        let rect = monitor.geometry();
        for edge in [Edge::Top, Edge::Bottom, Edge::Left, Edge::Right] {
            window.set_anchor(edge, true);
        }
        let layout = gtk::Fixed::new();
        let background = gtk::EventBox::new();
        background.set_size_request(rect.width(), rect.height());
        background.add_events(gdk::EventMask::POINTER_MOTION_MASK);
        let pointer = self.pointer.clone();
        background.connect_motion_notify_event(move |_, e| {
            let (x, y) = e.root();
            *pointer.borrow_mut() = Some((rect.x() as f64 + x, rect.y() as f64 + y));
            glib::Propagation::Proceed
        });
        layout.put(&background, 0, 0);
        layout.put(
            &gtk::Label::new(Some("VoxTux Rust — temporary insertion test")),
            80,
            150,
        );
        let entry = gtk::Entry::new();
        entry.set_size_request(600, 60);
        layout.put(&entry, 80, 200);
        window.add(&layout);
        window.add_events(gdk::EventMask::POINTER_MOTION_MASK);
        let pointer = self.pointer.clone();
        window.connect_motion_notify_event(move |_, event| {
            let (x, y) = event.root();
            *pointer.borrow_mut() = Some((rect.x() as f64 + x, rect.y() as f64 + y));
            glib::Propagation::Proceed
        });
        window.show_all();
        self.target = Some((window, entry));
    }
}
