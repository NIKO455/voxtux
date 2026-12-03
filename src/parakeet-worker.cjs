const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { createInterface } = require('node:readline');

// A single isolated, network-free engine stays loaded between utterances.
// WAV bytes never touch disk. Requests are serial; final work outranks previews.
class ParakeetWorker {
  constructor({ spawnProcess = spawn, embedded = null } = {}) {
    this.spawnProcess = spawnProcess;
    this.embedded = embedded;
    this.queue = [];
  }
  warm() {
    if (this.starting) return this.starting;
    this.starting = new Promise((resolve, reject) => {
      this.readyResolve = resolve; this.readyReject = reject;
    });
    const promise = this.starting;
    this.name = this.embedded ? null : `voxtux-warm-${randomUUID()}`;
    const command = this.embedded ? this.embedded.python : 'docker';
    const args = this.embedded ? [this.embedded.script, '--model-dir', this.embedded.models, '--threads', '4', '--worker'] : ['run', '--rm', '--pull=never', '--network=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pids-limit=96', '--memory=2g', '--cpus=4', '--user=65534:65534', '--name', this.name, '-i', 'voxtux-parakeet:0.2.0', '--threads', '4', '--worker'];
    const child = this.spawnProcess(command, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    this.child = child;
    let errors = '';
    const fail = error => { if (this.child === child) this.close(error); };
    this.startTimer = setTimeout(() => fail(new Error('Parakeet startup timed out. Check the speech engine.')), 60000);
    this.lines = createInterface({ input: child.stdout });
    this.lines.on('line', line => {
      if (this.child !== child) return;
      try {
        const response = JSON.parse(line);
        if (response.ready && response.protocol === 1) {
          clearTimeout(this.startTimer); this.readyResolve(); this.readyResolve = this.readyReject = null;
          return;
        }
        const request = this.active;
        if (!request || response.id !== request.id) return;
        this.active = null;
        request.finish(response.error ? new Error(response.error) : null, response.text || '');
        this.drain();
      } catch { fail(new Error('Invalid Parakeet worker response. Rebuild the speech engine image.')); }
    });
    child.stderr.on('data', chunk => { errors = (errors + chunk).slice(-2000); });
    child.stdin.on('error', error => fail(error));
    child.once('error', fail);
    child.once('close', () => fail(new Error(`Parakeet stopped. ${errors.slice(-500)}`)));
    return promise;
  }
  async recognize(audio, { signal, preview = false, timeoutMs = 600000 } = {}) {
    if (signal?.aborted) throw new Error('Cancelled');
    await this.warm();
    if (signal?.aborted) throw new Error('Cancelled');
    return new Promise((resolve, reject) => {
      const request = { id: randomUUID(), audio, preview };
      let settled = false;
      const abort = () => {
        if (this.active === request) this.child?.stdin.write(`${JSON.stringify({ cancel: request.id })}\n`);
        else this.queue = this.queue.filter(item => item !== request);
        request.finish(new Error('Cancelled'), undefined, this.active === request);
      };
      const timer = setTimeout(() => this.close(new Error('Transcription timed out.')), timeoutMs);
      request.finish = (error, text, retainTimeout = false) => {
        // A cancelled in-flight decoder still has a deadline. If it wedges,
        // retire the worker rather than blocking later dictation indefinitely.
        if (!retainTimeout) clearTimeout(timer);
        if (settled) return;
        settled = true; signal?.removeEventListener('abort', abort);
        if (error) reject(error); else resolve(text.trim().replace(/\s+/g, ' '));
      };
      signal?.addEventListener('abort', abort, { once: true });
      if (preview) this.queue.push(request); else this.queue.unshift(request);
      this.drain();
    });
  }
  drain() {
    if (this.active || !this.child || !this.queue.length) return;
    const request = this.active = this.queue.shift();
    this.child.stdin.write(`${JSON.stringify({ id: request.id, bytes: request.audio.length })}\n`);
    this.child.stdin.write(request.audio);
    request.audio = null;
  }
  close(error = new Error('Speech engine closed')) {
    const child = this.child, name = this.name;
    this.child = this.name = this.starting = null;
    clearTimeout(this.startTimer); this.lines?.close();
    this.readyReject?.(error); this.readyResolve = this.readyReject = null;
    this.active?.finish(error); this.active = null;
    for (const request of this.queue.splice(0)) request.finish(error);
    child?.kill('SIGKILL');
    if (name) this.spawnProcess('docker', ['rm', '--force', name], { stdio: 'ignore' }).on('error', () => {});
  }
}
module.exports = { ParakeetWorker };
