const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { EventEmitter } = require('node:events');
const path = require('node:path');

class NativePanel extends EventEmitter {
  constructor({ spawnProcess = spawn, startupTimeout = 5000 } = {}) {
    super(); this.spawnProcess = spawnProcess; this.startupTimeout = startupTimeout;
  }
  async start() {
    return new Promise(resolve => {
      const child = this.child = this.spawnProcess('/usr/bin/python3', [path.join(__dirname, 'native-panel.py')], { env: { ...process.env, GDK_BACKEND: 'wayland' }, stdio: ['pipe', 'pipe', 'pipe'] });
      const lines = createInterface({ input: child.stdout });
      let settled = false;
      const finish = ready => { if (!settled) { settled = true; clearTimeout(timer); this.ready = ready; resolve(ready); } };
      const timer = setTimeout(() => { finish(false); child.kill(); }, this.startupTimeout);
      child.stdin.on('error', () => {});
      let error = '';
      child.stderr.on('data', chunk => { error = this.error = (error + chunk).slice(-2000); });
      child.once('error', () => finish(false));
      child.once('close', () => { lines.close(); this.ready = false; finish(false); this.emit('closed', error); });
      lines.on('line', line => {
        try {
          const event = JSON.parse(line);
          if (event.ready) finish(true);
          else if (['finish', 'cancel'].includes(event.action)) this.emit(event.action);
          else if (event.inspection) this.emit('inspection', event);
        } catch {}
      });
    });
  }
  send(message) { if (this.ready) this.child.stdin.write(JSON.stringify(message) + '\n'); }
  stop() { this.child?.kill(); this.ready = false; }
}
module.exports = { NativePanel };
