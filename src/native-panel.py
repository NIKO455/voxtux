"""Wayland layer-shell recorder. Keyboard focus stays in the destination app."""
import json
import math
import os
import signal
import sys
import gi
gi.require_version('Gtk', '3.0')
gi.require_version('GtkLayerShell', '0.1')
gi.require_version('PangoCairo', '1.0')
from gi.repository import Gtk, Gdk, GLib, GtkLayerShell, Pango, PangoCairo

WIDTH, HEIGHT = 456, 48
testing = os.environ.get('VOXTUX_TEST') == '1'


def emit(value):
    print(json.dumps(value), flush=True)


def rounded(cr, x, y, width, height, radius):
    cr.new_sub_path()
    for cx, cy, start in [(x + width - radius, y + radius, -90),
                          (x + width - radius, y + height - radius, 0),
                          (x + radius, y + height - radius, 90),
                          (x + radius, y + radius, 180)]:
        cr.arc(cx, cy, radius, math.radians(start), math.radians(start + 90))
    cr.close_path()


class Recorder:
    def __init__(self):
        if not GtkLayerShell.is_supported():
            raise RuntimeError('This compositor does not support layer-shell.')
        self.state = {'phase': 'idle', 'level': 0, 'elapsed': 0}
        self.settings = {}
        self.monitor = Gdk.Display.get_default().get_monitor(0)
        self.margin = 56
        self.hide_timer = None
        self.target = None
        self.pointer = None
        self.clicks = []
        self.buffer = b''
        self.window = Gtk.Window(title='VoxTux recorder')
        self.window.set_default_size(WIDTH, HEIGHT)
        self.window.set_resizable(False)
        self.window.set_app_paintable(True)
        self.window.set_visual(self.window.get_screen().get_rgba_visual())
        self.window.set_accept_focus(False)
        GtkLayerShell.init_for_window(self.window)
        GtkLayerShell.set_namespace(self.window, 'voxtux-recorder')
        GtkLayerShell.set_layer(self.window, GtkLayerShell.Layer.OVERLAY)
        GtkLayerShell.set_keyboard_mode(self.window, GtkLayerShell.KeyboardMode.NONE)
        GtkLayerShell.set_anchor(self.window, GtkLayerShell.Edge.TOP, True)
        GtkLayerShell.set_exclusive_zone(self.window, -1)
        self.layout = Gtk.Fixed()
        self.layout.set_size_request(WIDTH, HEIGHT)
        self.window.add(self.layout)
        self.canvas = Gtk.DrawingArea()
        self.canvas.set_size_request(WIDTH, HEIGHT)
        self.canvas.connect('draw', self.draw)
        self.layout.put(self.canvas, 0, 0)
        self.buttons = {}
        self.hover = set()
        css = Gtk.CssProvider()
        css.load_from_data(b'window { background: transparent; } button { background: transparent; background-image: none; border: none; box-shadow: none; padding: 0; min-width: 0; min-height: 0; outline: none; }')
        self.window.get_style_context().add_provider(css, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
        for action, x, label in [('cancel', 12, 'Cancel recording'), ('finish', 412, 'Finish and insert')]:
            button = Gtk.Button()
            button.set_size_request(32, 32)
            button.set_can_focus(False)
            button.set_focus_on_click(False)
            button.set_tooltip_text(label)
            button.get_accessible().set_name(label)
            button.get_style_context().add_provider(css, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)
            button.connect('clicked', self.clicked, action)
            button.connect('enter-notify-event', self.hovered, action, True)
            button.connect('leave-notify-event', self.hovered, action, False)
            icon = Gtk.DrawingArea()
            icon.set_size_request(32, 32)
            icon.connect('draw', self.draw_icon, action)
            button.add(icon)
            self.layout.put(button, x, 4)
            self.buttons[action] = button
        self.window.add_events(Gdk.EventMask.POINTER_MOTION_MASK)
        self.window.connect('motion-notify-event', self.motion, True)
        self.window.connect('destroy', Gtk.main_quit)

    def hovered(self, widget, event, action, enabled):
        self.hover.add(action) if enabled else self.hover.discard(action)
        widget.queue_draw()
        return False

    def clicked(self, widget, action):
        if action == 'finish' and self.state.get('phase') in ('idle', 'error'):
            action = 'cancel'
        if testing:
            self.clicks.append(action)
        emit({'action': action})

    def draw_icon(self, widget, cr, action):
        finish = action == 'finish'
        busy = self.state.get('phase') in ('starting', 'stopping', 'transcribing')
        cr.arc(16, 16, 12, 0, 2 * math.pi)
        if finish:
            cr.set_source_rgba(0.94, 0.94, 0.95, 0.55 if busy else 1)
        else:
            cr.set_source_rgba(1, 1, 1, 0.10 if action in self.hover else 0.045)
        cr.fill()
        cr.set_source_rgb(*((0.10, 0.11, 0.12) if finish else (0.87, 0.87, 0.89)))
        cr.set_line_width(1.7)
        cr.set_line_cap(1)
        cr.set_line_join(1)
        if finish and busy:
            cr.arc(16, 16, 5, -math.pi / 2, math.pi)
        elif finish:
            cr.move_to(11.5, 16); cr.line_to(14.5, 19); cr.line_to(20.5, 12.5)
        else:
            cr.move_to(12, 12); cr.line_to(20, 20)
            cr.move_to(20, 12); cr.line_to(12, 20)
        cr.stroke()
        return False

    def text(self, cr, text, x, y, width, size=12, align=Pango.Alignment.LEFT):
        layout = PangoCairo.create_layout(cr)
        layout.set_font_description(Pango.FontDescription(f'Sans {size}px'))
        layout.set_text(text, -1)
        layout.set_width(width * Pango.SCALE)
        layout.set_single_paragraph_mode(True)
        layout.set_ellipsize(Pango.EllipsizeMode.START)
        layout.set_alignment(align)
        _, height = layout.get_pixel_size()
        cr.move_to(x, y - height / 2)
        cr.set_source_rgb(0.72, 0.72, 0.75)
        PangoCairo.show_layout(cr, layout)

    def draw(self, widget, cr):
        if self.window.get_window():
            monitor = Gdk.Display.get_default().get_monitor_at_window(self.window.get_window())
            if monitor:
                self.monitor = monitor
        cr.set_operator(0); cr.paint(); cr.set_operator(2)
        for offset, alpha in [(4, 0.06), (3, 0.08), (2, 0.10)]:
            rounded(cr, 8, offset, 440, 40, 20)
            cr.set_source_rgba(0, 0, 0, alpha); cr.fill()
        rounded(cr, 8.5, 0.5, 439, 39, 20)
        cr.set_source_rgba(0.09, 0.09, 0.09, 0.98); cr.fill_preserve()
        cr.set_source_rgba(1, 1, 1, 0.09); cr.set_line_width(1); cr.stroke()
        elapsed, level = self.state.get('elapsed', 0), self.state.get('level', 0)
        for i in range(10):
            height = 3 + level * (6 + 9 * abs(math.sin(i * 1.7 + elapsed * 8)))
            rounded(cr, 54 + i * 4, 20 - height / 2, 2, height, 1)
            cr.set_source_rgb(0.79, 0.79, 0.81); cr.fill()
        phase = self.state.get('phase', 'idle')
        fallback = {'idle': self.state.get('message') or 'Ready', 'starting': 'Opening microphone…', 'recording': 'Listening…', 'stopping': 'Finishing recording…', 'transcribing': 'Transcribing…', 'error': self.state.get('message') or 'Recording stopped'}
        text = self.state.get('partialText') if phase != 'error' else None
        self.text(cr, text or fallback.get(phase, ''), 104, 20, 256)
        self.text(cr, f'{int(elapsed // 60)}:{int(elapsed % 60):02d}', 370, 20, 28, 11, Pango.Alignment.RIGHT)
        return False

    def hide(self):
        self.hide_timer = None
        self.window.hide()
        return False

    def update(self, message):
        self.state = message['state']
        self.settings = message.get('settings', self.settings)
        if self.hide_timer:
            GLib.source_remove(self.hide_timer); self.hide_timer = None
        if not self.window.get_visible():
            # Let Wayland choose the focused output. XWayland's pointer position
            # can be stale while the destination is a native Wayland app.
            # No explicit monitor is set on this layer surface.
            GtkLayerShell.set_margin(self.window, GtkLayerShell.Edge.TOP, self.margin)
        left = self.settings.get('finishOnLeft', False)
        self.layout.move(self.buttons['cancel'], 412 if left else 12, 4)
        self.layout.move(self.buttons['finish'], 12 if left else 412, 4)
        phase = self.state.get('phase')
        cancel_label = 'Dismiss recorder' if phase in ('idle', 'error') else 'Cancel recording'
        self.buttons['cancel'].set_tooltip_text(cancel_label)
        self.buttons['cancel'].get_accessible().set_name(cancel_label)
        self.buttons['finish'].set_sensitive(phase not in ('starting', 'stopping', 'transcribing'))
        if phase == 'idle':
            self.hide_timer = GLib.timeout_add(3000, self.hide) if self.state.get('message') else None
            if not self.hide_timer:
                self.hide()
        elif not self.window.get_visible():
            self.window.show_all()
        self.canvas.queue_draw()
        for button in self.buttons.values():
            button.queue_draw()

    def bounds(self):
        rect = self.monitor.get_geometry()
        return {'x': rect.x + (rect.width - WIDTH) // 2, 'y': rect.y + self.margin, 'width': WIDTH, 'height': HEIGHT}

    def motion(self, widget, event, recorder):
        if testing:
            rect = self.bounds() if recorder else {'x': self.monitor.get_geometry().x, 'y': self.monitor.get_geometry().y}
            self.pointer = {'x': rect['x'] + event.x_root, 'y': rect['y'] + event.y_root}
        return False

    def test_target(self):
        self.target = Gtk.Window(title='VoxTux native insertion test')
        GtkLayerShell.init_for_window(self.target)
        GtkLayerShell.set_namespace(self.target, 'voxtux-test-target')
        GtkLayerShell.set_layer(self.target, GtkLayerShell.Layer.TOP)
        GtkLayerShell.set_monitor(self.target, self.monitor)
        GtkLayerShell.set_keyboard_mode(self.target, GtkLayerShell.KeyboardMode.ON_DEMAND)
        GtkLayerShell.set_exclusive_zone(self.target, -1)
        for edge in (GtkLayerShell.Edge.TOP, GtkLayerShell.Edge.BOTTOM, GtkLayerShell.Edge.LEFT, GtkLayerShell.Edge.RIGHT):
            GtkLayerShell.set_anchor(self.target, edge, True)
        box = Gtk.Fixed()
        background = Gtk.EventBox()
        rect = self.monitor.get_geometry()
        background.set_size_request(rect.width, rect.height)
        background.add_events(Gdk.EventMask.POINTER_MOTION_MASK)
        background.connect('motion-notify-event', self.motion, False)
        box.put(background, 0, 0)
        self.target.add(box)
        box.put(Gtk.Label(label='VoxTux native pointer and insertion test — temporary window'), 80, 150)
        self.entry = Gtk.Entry()
        self.entry.set_size_request(600, 60)
        box.put(self.entry, 80, 200)
        self.target.add_events(Gdk.EventMask.POINTER_MOTION_MASK)
        self.target.connect('motion-notify-event', self.motion, False)
        self.target.show_all()

    def receive(self, source, condition):
        if condition & (GLib.IO_HUP | GLib.IO_ERR):
            Gtk.main_quit(); return False
        data = os.read(sys.stdin.fileno(), 65536)
        if not data:
            Gtk.main_quit(); return False
        self.buffer += data
        while b'\n' in self.buffer:
            line, self.buffer = self.buffer.split(b'\n', 1)
            self.message(json.loads(line))
        return True

    def message(self, message):
        if testing and message.get('testTarget'):
            self.test_target()
        elif testing and 'inspect' in message:
            rect = self.monitor.get_geometry()
            emit({'inspection': message['inspect'], 'visible': self.window.get_visible(), 'bounds': self.bounds(), 'monitor': {'x': rect.x, 'y': rect.y, 'width': rect.width, 'height': rect.height}, 'pointer': self.pointer, 'clicks': self.clicks, 'phase': self.state['phase'], 'targetFocused': bool(self.target and self.target.is_active()), 'text': self.entry.get_text() if self.target else ''})
        elif 'state' in message:
            self.update(message)


recorder = Recorder()
GLib.io_add_watch(sys.stdin, GLib.IO_IN | GLib.IO_HUP | GLib.IO_ERR, recorder.receive)
GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGTERM, Gtk.main_quit)
emit({'ready': True})
Gtk.main()
