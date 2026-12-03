const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { spawn } = require('node:child_process');
const { ParakeetWorker } = require('./parakeet-worker.cjs');
const { DEFAULT_SHORTCUT, validateShortcut } = require('./shortcuts.cjs');

const MAX_SECONDS = 15 * 60;
const LANGUAGES = ['auto', 'en', 'ne', 'hi', 'es', 'fr', 'de', 'ja', 'zh', 'pt', 'ar'];
const SPEECH_MODELS = {
  'whisper-base': { name: 'Whisper Base', image: 'voxtux-engine:0.1.0', memory: '1g', pids: 64 },
  'parakeet-v3': { name: 'Parakeet V3', image: 'voxtux-parakeet:0.2.0', memory: '2g', pids: 96 },
};

class Store {
  constructor(directory) {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.file = path.join(directory, 'history.json');
    this.value = { version: 1, settings: { language: 'auto', copyOnComplete: true, autoPaste: true, backend: 'local', speechModel: 'whisper-base', shortcut: DEFAULT_SHORTCUT, finishOnLeft: false }, entries: [] };
    if (fs.existsSync(this.file)) {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (saved.version !== 1 || !Array.isArray(saved.entries)) throw new Error('History format is invalid. The existing file has been preserved.');
      this.value = { ...this.value, ...saved, settings: { ...this.value.settings, ...saved.settings } };
    }
  }
  write(next) {
    const temporary = `${this.file}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(next, null, 2), { mode: 0o600 });
    fs.renameSync(temporary, this.file);
    this.value = next;
  }
  add(entry) { this.write({ ...this.value, entries: [entry, ...this.value.entries] }); }
  remove(id) { this.write({ ...this.value, entries: this.value.entries.filter(entry => entry.id !== id) }); }
  settings(patch, persist = true) {
    const settings = { ...this.value.settings };
    if (Object.hasOwn(patch, 'shortcut')) settings.shortcut = validateShortcut(patch.shortcut);
    if (Object.hasOwn(patch, 'finishOnLeft')) {
      if (typeof patch.finishOnLeft !== 'boolean') throw new Error('Invalid recorder control setting.');
      settings.finishOnLeft = patch.finishOnLeft;
    }
    if (Object.hasOwn(patch, 'speechModel')) {
      if (!Object.hasOwn(SPEECH_MODELS, patch.speechModel)) throw new Error('Unsupported speech model.');
      settings.speechModel = patch.speechModel;
    }
    if (Object.hasOwn(patch, 'backend')) {
      if (!['local', 'docker', 'bundled'].includes(patch.backend)) throw new Error('Unsupported speech backend.');
      settings.backend = patch.backend;
    }
    if (Object.hasOwn(patch, 'language')) {
      if (!LANGUAGES.includes(patch.language)) throw new Error('Unsupported language.');
      settings.language = patch.language;
    }
    if (Object.hasOwn(patch, 'copyOnComplete')) {
      if (typeof patch.copyOnComplete !== 'boolean') throw new Error('Invalid clipboard setting.');
      settings.copyOnComplete = patch.copyOnComplete;
    }
    if (Object.hasOwn(patch, 'autoPaste')) {
      if (typeof patch.autoPaste !== 'boolean') throw new Error('Invalid automatic paste setting.');
      settings.autoPaste = patch.autoPaste;
    }
    if (settings.speechModel === 'parakeet-v3') {
      if (!['docker', 'bundled'].includes(settings.backend)) throw new Error('Parakeet V3 runs in a container. Select Docker, or use Whisper Base for a local process.');
      if (settings.language !== 'auto') throw new Error('Parakeet V3 detects its supported languages automatically. Select automatic detection, or use Whisper for a language hint.');
    }
    if (persist) this.write({ ...this.value, settings });
    return settings;
  }
}

function encodeWav(pcm) {
  if (!Buffer.isBuffer(pcm) || pcm.length % 2) throw new Error('Invalid PCM audio.');
  const header = Buffer.alloc(44);
  header.write('RIFF'); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16000, 24); header.writeUInt32LE(32000, 28);
  header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

function inspectWav(buffer) {
  if (buffer.length < 44 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') throw new Error('Choose a WAV audio file.');
  let format, data;
  for (let offset = 12; offset + 8 <= buffer.length;) {
    const type = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const begin = offset + 8;
    if (begin + size > buffer.length) throw new Error('Incomplete WAV file.');
    if (type === 'fmt ' && size >= 16) format = { code: buffer.readUInt16LE(begin), channels: buffer.readUInt16LE(begin + 2), rate: buffer.readUInt32LE(begin + 4), bits: buffer.readUInt16LE(begin + 14) };
    if (type === 'data') data = buffer.subarray(begin, begin + size);
    offset = begin + size + (size % 2);
  }
  if (!format || !data || format.code !== 1 || format.channels !== 1 || format.rate !== 16000 || format.bits !== 16 || data.length % 2) throw new Error('This version imports 16 kHz, mono, 16-bit PCM WAV files.');
  if (data.length / 32000 > MAX_SECONDS) throw new Error('Audio must be 15 minutes or shorter.');
  return { pcm: data, duration: data.length / 32000 };
}

function rms(pcm) {
  let sum = 0;
  for (let offset = 0; offset + 1 < pcm.length; offset += 2) sum += (pcm.readInt16LE(offset) / 32768) ** 2;
  return Math.sqrt(sum / Math.max(1, Math.floor(pcm.length / 2)));
}

class Dictation extends EventEmitter {
  constructor({ store, engine, model, spawnProcess = spawn, embeddedParakeet = null }) {
    super();
    Object.assign(this, { store, engine, model, spawnProcess });
    this.embeddedParakeet = embeddedParakeet;
    this.worker = new ParakeetWorker({ spawnProcess, embedded: embeddedParakeet });
    this.state = { phase: 'idle', level: 0, elapsed: 0, message: '', latestId: null, partialText: '', previewUnavailable: false };
    this.job = null;
  }
  status() {
    const { speechModel, backend } = this.store.value.settings;
    const parakeetReady = backend === 'bundled' ? Boolean(this.embeddedParakeet) && ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt'].every(file => fs.existsSync(path.join(this.embeddedParakeet.models, file))) : backend === 'docker' && Boolean(this.parakeetReady);
    const ready = speechModel === 'parakeet-v3' ? parakeetReady : backend === 'docker' ? Boolean(this.dockerReady) : fs.existsSync(this.engine) && fs.existsSync(this.model);
    const engineError = !ready && backend === 'bundled' ? 'Bundled speech files are unavailable. Rebuild the app with ./voxtux-container --build.' : !ready && backend === 'docker' ? this.dockerError || '' : '';
    return { ...this.state, ready, engineError, modelName: SPEECH_MODELS[speechModel]?.name || 'Unknown model' };
  }
  update(patch) { Object.assign(this.state, patch); this.emit('change', this.status()); }
  prepare() {
    if (this.store.value.settings.speechModel === 'parakeet-v3' && this.status().ready) return this.worker.warm();
    this.worker.close();
    return Promise.resolve();
  }
  dispose() { this.cancel(); this.worker.close(); }
  assertReady() {
    if (this.status().engineError) throw new Error(this.status().engineError);
    if (!this.status().ready && this.store.value.settings.speechModel === 'parakeet-v3') throw new Error('Start Docker and install Parakeet V3: npm run setup:parakeet, then docker compose build parakeet.');
    if (!this.status().ready) throw new Error(this.store.value.settings.backend === 'docker' ? 'Start Docker and build the voxtux-engine:0.1.0 image. You can also select the local engine in Settings.' : 'Install the offline engine first: run npm run setup in the VoxTux repository.');
    if (this.job) throw new Error('A recording or transcription is already in progress.');
  }
  async start() {
    this.assertReady();
    void this.prepare().catch(() => {});
    const job = { kind: 'microphone', chunks: [], bytes: 0, cancelled: false, stopping: false, error: '', lastMeter: 0, lastSpeechBytes: 0, lastPreviewBytes: 0 };
    this.job = job;
    this.update({ phase: 'starting', elapsed: 0, level: 0, message: '', latestId: null, partialText: '', previewUnavailable: false });
    // A '-' destination streams raw PCM, including on PipeWire 0.3 which has
    // no --raw option (the desktop container uses Debian's stable client).
    const child = this.spawnProcess('pw-record', ['--rate', '16000', '--channels', '1', '--format', 's16', '--media-role', 'Communication', '-'], { stdio: ['ignore', 'pipe', 'pipe'] });
    job.child = child;
    job.done = new Promise(resolve => {
      child.on('error', error => { job.error = error.message; resolve(-1); });
      child.on('close', code => { resolve(code); if (!job.stopping && !job.cancelled && this.job === job) this.fail(job, new Error(job.error || 'The microphone disconnected. Check your input device and try again.')); });
    });
    child.stderr.on('data', chunk => { job.error = (job.error + chunk.toString()).slice(-2000); });
    child.stdout.on('data', chunk => {
      if (job.cancelled || job.stopping) return;
      job.chunks.push(chunk); job.bytes += chunk.length;
      const energy = rms(chunk);
      if (energy > 0.0005) job.lastSpeechBytes = job.bytes;
      if (Date.now() - job.lastMeter > 80) {
        job.lastMeter = Date.now();
        this.update({ phase: 'recording', elapsed: job.bytes / 32000, level: Math.min(1, energy * 6) });
      }
      if (job.bytes >= MAX_SECONDS * 32000) void this.stop();
    });
    job.startTimer = setTimeout(() => {
      if (this.job === job && job.bytes === 0 && !job.stopping) { child.kill('SIGTERM'); this.fail(job, new Error('No audio arrived from PipeWire. Check the microphone in system Sound settings.')); }
    }, 8000);
    job.done.then(code => { if (code === -1 && this.job === job) this.fail(job, new Error(`Could not start pw-record: ${job.error}`)); });
    job.previewTimer = setInterval(() => void this.preview(job), this.store.value.settings.speechModel === 'parakeet-v3' ? 800 : 3000);
    job.previewTimer.unref?.();
  }
  async preview(job) {
    const parakeet = this.store.value.settings.speechModel === 'parakeet-v3';
    if (this.job !== job || job.cancelled || job.stopping || job.preview || job.bytes < (parakeet ? 25600 : 64000) || job.lastSpeechBytes <= job.lastPreviewBytes) return;
    // Decode a short recent window for responsive visual previews.
    // Keep the full recording untouched for the final transcription on stop.
    const trailingByte = job.bytes % 2;
    let remaining = Math.min(job.bytes, (parakeet ? 8 : 20) * 32000 + trailingByte);
    const chunks = [];
    for (let i = job.chunks.length - 1; i >= 0 && remaining > 0; i--) {
      const chunk = job.chunks[i];
      const tail = chunk.subarray(Math.max(0, chunk.length - remaining));
      chunks.unshift(tail); remaining -= tail.length;
    }
    job.lastPreviewBytes = job.bytes;
    const preview = { cancelled: false, isPreview: true };
    job.preview = preview;
    try {
      const pcm = Buffer.concat(chunks);
      const text = await this.recognize(preview, encodeWav(pcm.subarray(0, pcm.length - trailingByte)), 20000);
      if (this.job === job && !job.stopping && !job.cancelled && !preview.cancelled && text && !/^\[(?:BLANK_AUDIO|SILENCE|NO_SPEECH)\]$/i.test(text)) {
        this.update({ partialText: text, previewUnavailable: false });
      }
    } catch {
      if (this.job === job && !job.stopping && !job.cancelled && !preview.cancelled) this.update({ previewUnavailable: true });
    } finally {
      if (job.preview === preview) job.preview = null;
    }
  }
  cancelPreview(job) {
    clearInterval(job.previewTimer);
    if (!job.preview) return;
    job.preview.cancelled = true;
    job.preview.controller?.abort();
    job.preview.child?.kill('SIGKILL');
    this.cleanupContainer(job.preview);
    job.preview = null;
  }
  async stop() {
    const job = this.job;
    if (!job || job.stopping || !['starting', 'recording'].includes(this.state.phase)) return;
    job.stopping = true;
    this.cancelPreview(job);
    clearTimeout(job.startTimer);
    this.update({ phase: 'stopping', level: 0 });
    job.child.kill('SIGINT');
    const killTimer = setTimeout(() => job.child.kill('SIGKILL'), 3000);
    await job.done;
    clearTimeout(killTimer);
    if (job.cancelled || this.job !== job) return;
    try {
      const pcm = Buffer.concat(job.chunks);
      job.chunks = [];
      if (pcm.length < 16000) throw new Error('That recording was too short. Speak for at least half a second.');
      if (rms(pcm) < 0.00015) throw new Error('The recording was silent. Check that your microphone is unmuted.');
      await this.transcribe(job, encodeWav(pcm), pcm.length / 32000, 'Microphone');
    } catch (error) { this.fail(job, error); }
  }
  async importFile(filename) {
    this.assertReady();
    if (fs.statSync(filename).size > MAX_SECONDS * 32000 + 1024 * 1024) throw new Error('Audio must be 15 minutes or shorter.');
    const audio = fs.readFileSync(filename);
    const { duration, pcm } = inspectWav(audio);
    if (duration < 0.5 || rms(pcm) < 0.00015) throw new Error('This audio is too short or silent.');
    const job = { kind: 'file', cancelled: false };
    this.job = job;
    try { await this.transcribe(job, audio, duration, path.basename(filename)); }
    catch (error) { this.fail(job, error); }
  }
  async transcribe(job, audio, duration, source) {
    this.update({ phase: 'transcribing', elapsed: duration, level: 0, message: '', latestId: null, ...(job.kind === 'file' ? { partialText: '' } : {}) });
    const started = Date.now();
    const language = this.store.value.settings.language;
    const backend = this.store.value.settings.backend;
    const speechModel = this.store.value.settings.speechModel;
    const text = await this.recognize(job, audio);
    if (job.cancelled || this.job !== job) return;
    if (!text) throw new Error('No speech was detected. Try speaking closer to the microphone.');
    const entry = { id: randomUUID(), text, createdAt: new Date().toISOString(), duration, processingSeconds: (Date.now() - started) / 1000, model: SPEECH_MODELS[speechModel].name, speechModel, source, kind: job.kind, language, backend };
    this.store.add(entry);
    this.job = null;
    this.update({ phase: 'idle', latestId: entry.id, message: 'Transcription saved', level: 0, partialText: job.kind === 'microphone' ? text : '' });
    this.emit('transcript', entry);
  }
  async recognize(job, audio, timeoutMs = 600000) {
    const docker = this.store.value.settings.backend === 'docker';
    const language = this.store.value.settings.language;
    const speechModel = this.store.value.settings.speechModel;
    const descriptor = SPEECH_MODELS[speechModel];
    if (speechModel === 'parakeet-v3') {
      job.controller = new AbortController();
      if (job.cancelled) job.controller.abort();
      return this.worker.recognize(audio, { signal: job.controller.signal, preview: job.isPreview, timeoutMs });
    }
    // An explicit non-"-" output prefix enables segment output on stdout. Do not
    // use -otxt/-of -: that reopens /dev/stdout, which fails on Node's socket pipes.
    const threads = String(Math.max(1, Math.min(4, os.availableParallelism())));
    const args = speechModel === 'parakeet-v3' ? ['--threads', threads] : ['-m', docker ? '/models/ggml-base.bin' : this.model, '-f', '-', '-l', language, '-t', threads, '-nt', '-np', '-of', 'voxtux'];
    let transcript = '';
    try {
      await new Promise((resolve, reject) => {
        if (docker) job.container = `voxtux-${randomUUID()}`;
        const dockerArgs = ['run', '--rm', '--pull=never', '--network=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', `--pids-limit=${descriptor.pids}`, `--memory=${descriptor.memory}`, '--cpus=4', '--user=65534:65534', '--name', job.container, '-i', descriptor.image, ...args];
        const child = this.spawnProcess(docker ? 'docker' : this.engine, docker ? dockerArgs : args, { stdio: ['pipe', 'pipe', 'pipe'] });
        job.child = child;
        let errors = '';
        const timeout = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Transcription timed out.')); }, timeoutMs);
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', chunk => { transcript = (transcript + chunk.toString()).slice(0, 2000000); });
        child.stdin.on('error', () => {}); // Engine startup errors are reported by close/stderr.
        child.stdin.end(audio);
        child.stderr.on('data', chunk => { errors = (errors + chunk.toString()).slice(-3000); });
        child.once('error', error => { clearTimeout(timeout); reject(error); });
        child.once('close', (code, signal) => {
          clearTimeout(timeout);
          if (job.cancelled) reject(new Error('Cancelled'));
          else if (code === 0) resolve();
          else reject(new Error(`Speech engine stopped (${signal || code}). ${errors.slice(-500)}`));
        });
      });
      return transcript.trim().replace(/\s+/g, ' ');
    } finally {
      if (job.container) this.cleanupContainer(job);
    }
  }
  cleanupContainer(job) {
    const name = job.container;
    if (!name) return;
    const child = this.spawnProcess('docker', ['rm', '--force', name], { stdio: 'ignore' });
    child.on('error', () => {});
  }
  fail(job, error) {
    if (job.cancelled || this.job !== job) return;
    clearTimeout(job.startTimer);
    this.cancelPreview(job);
    this.job = null;
    this.update({ phase: 'error', message: error.message, level: 0 });
  }
  cancel() {
    const job = this.job;
    if (!job) { this.update({ phase: 'idle', message: '', partialText: '', previewUnavailable: false }); return; }
    job.cancelled = true;
    job.controller?.abort();
    clearTimeout(job.startTimer);
    this.cancelPreview(job);
    if (job.child) job.child.kill('SIGKILL');
    this.cleanupContainer(job);
    this.job = null;
    this.update({ phase: 'idle', elapsed: 0, level: 0, message: '', partialText: '', previewUnavailable: false });
  }
}
module.exports = { Store, Dictation, encodeWav, inspectWav, rms, MAX_SECONDS, LANGUAGES, SPEECH_MODELS };
