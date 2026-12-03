const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { EventEmitter } = require('node:events');
const path = require('node:path');

class AltShortcut extends EventEmitter {
  constructor({ testDeviceOnly = false, mode = 'double-alt' } = {}) {
    super();
    this.ready = false;
    this.modifiers = false;
    this.stopped = false;
    this.args = [path.join(__dirname, 'alt-shortcut.py'), ...(testDeviceOnly ? ['--test-device-only'] : [])];
    this.args.push(`--mode=${mode}`);
  }
  start() {
    if (this.stopped) return;
    this.child = spawn('/usr/bin/python3', this.args, { stdio: ['ignore', 'pipe', 'ignore'] });
    const lines = createInterface({ input: this.child.stdout });
    lines.on('line', line => {
      try {
        const event = JSON.parse(line);
        if (event.toggle) this.emit('toggle');
        if (typeof event.keyboards === 'number') {
          this.ready = event.keyboards > 0;
          this.modifiers = event.modifiers;
          this.emit('change');
        }
      } catch {}
    });
    this.child.on('error', () => {});
    this.child.on('close', () => {
      lines.close();
      this.ready = false;
      this.emit('change');
      if (!this.stopped) this.retry = setTimeout(() => this.start(), 3000);
    });
  }
  stop() { this.stopped = true; clearTimeout(this.retry); this.child?.kill(); }
}

// Text stays on stdin, never in a shell command or process argument. Control
// characters become spaces so dictation cannot submit a form or run a command.
function typeText(text, spawnProcess = spawn) {
  const value = text.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/g, ' ');
  return new Promise((resolve, reject) => {
    const child = spawnProcess('wtype', ['-'], { stdio: ['pipe', 'ignore', 'pipe'] });
    let errorText = '';
    const timeout = setTimeout(() => child.kill('SIGKILL'), 15000);
    child.stderr.on('data', data => { errorText = (errorText + data).slice(-1000); });
    child.stdin.on('error', () => {});
    child.on('error', error => { clearTimeout(timeout); reject(error); });
    child.on('close', code => {
      clearTimeout(timeout);
      if (code === 0) resolve(); else reject(new Error(errorText || 'Text insertion failed.'));
    });
    child.stdin.end(value);
  });
}

async function deliverTranscript(entry, { settings, clipboard, type = typeText, canType = () => true, cancelled = () => false, modifiers = () => false }) {
  let copied = false;
  if (settings.copyOnComplete) {
    try { clipboard.writeText(entry.text); copied = true; } catch {}
  }
  const fallback = () => {
    if (!copied) { try { clipboard.writeText(entry.text); copied = true; } catch {} }
    return copied ? 'Saved and copied — paste with your app’s paste shortcut' : 'Saved — open History to copy your transcript';
  };
  if (entry.kind !== 'microphone' || !settings.autoPaste) return copied ? 'Copied — ready to paste' : 'Transcription saved';
  const deadline = Date.now() + 3000;
  while (modifiers() && Date.now() < deadline && !cancelled()) await new Promise(resolve => setTimeout(resolve, 50));
  if (cancelled()) return 'Transcription saved';
  if (!await canType() || modifiers()) return fallback();
  if (cancelled()) return 'Transcription saved';
  try { await type(entry.text); return 'Inserted at your cursor'; }
  catch { return fallback(); }
}

module.exports = { AltShortcut, typeText, deliverTranscript };
