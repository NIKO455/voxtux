// Real compositor pointer events exercise native buttons and insertion together.
import { _electron as electron } from 'playwright';
import { spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('..', import.meta.url));
const profile = mkdtempSync(path.join(os.tmpdir(), 'voxtux-pointer-'));
const env = { ...process.env, VOXTUX_TEST: '1', VOXTUX_TEST_DESKTOP: '1', VOXTUX_TEST_NATIVE_PANEL: '1', VOXTUX_TEST_DATA: profile };
delete env.ELECTRON_RUN_AS_NODE;
let app, pointer, lines, moduleId, player;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate, label, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (await predicate()) return; await delay(80); }
  throw new Error(`Timed out: ${label}`);
}
try {
  pointer = spawn('python3', ['tests/virtual-pointer.py'], { cwd: root, stdio: ['pipe', 'pipe', 'inherit'] });
  lines = createInterface({ input: pointer.stdout }); await once(lines, 'line');
  app = await electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron'), args: [root, '--ozone-platform=x11'], env });
  await app.firstWindow();
  await until(() => app.evaluate(() => Boolean(global.voxtuxTest)), 'application ready');
  assert.equal(await app.evaluate(() => global.voxtuxTest.nativePanel?.ready), true);
  const sink = `voxtux_pointer_${process.pid}`;
  moduleId = execFileSync('pactl', ['load-module', 'module-null-sink', `sink_name=${sink}`, 'rate=16000', 'channels=1'], { encoding: 'utf8' }).trim();
  await app.evaluate(({ BrowserWindow }, sink) => {
    const { service, store, nativePanel } = global.voxtuxTest;
    store.settings({ copyOnComplete: false, autoPaste: true });
    const original = service.spawnProcess;
    service.spawnProcess = (command, args, options) => original(command, command === 'pw-record' ? [...args.slice(0, -1), '--target', sink, '-P', '{"stream.capture.sink":true}', '-'] : args, options);
    BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('/index.html')).hide();
    nativePanel.send({ testTarget: true });
  }, sink);
  let sequence = 0;
  async function inspect() {
    return app.evaluate((_electron, id) => new Promise((resolve, reject) => {
      const panel = global.voxtuxTest.nativePanel;
      const timer = setTimeout(() => { panel.off('inspection', listener); reject(new Error('Native inspection timed out')); }, 3000);
      const listener = state => { if (state.inspection === id) { clearTimeout(timer); panel.off('inspection', listener); resolve(state); } };
      panel.on('inspection', listener); panel.send({ inspect: id });
    }), ++sequence);
  }
  async function command(value) { const done = once(lines, 'line'); pointer.stdin.write(value + '\n'); await done; }
  await delay(500);
  await command('move -20000 -20000'); await delay(150);
  await command('move 200 200'); await delay(150);
  async function move(x, y) {
    for (let i = 0; i < 40; i++) {
      const { pointer: p } = await inspect();
      assert.ok(p, 'Native test surface must have seen the pointer');
      if (Math.abs(x - p.x) < 4 && Math.abs(y - p.y) < 4) return;
      await command(`move ${Math.round((x - p.x) * 0.45)} ${Math.round((y - p.y) * 0.45)}`);
      await delay(70);
    }
    throw new Error(`Native pointer did not reach ${x},${y}: ${JSON.stringify(await inspect())}`);
  }
  const initial = await inspect();
  await move(initial.monitor.x + 180, initial.monitor.y + 230);
  await command('click'); await delay(100);
  assert.equal((await inspect()).targetFocused, true, 'Native test entry owns keyboard focus');
  await app.evaluate(() => global.voxtuxTest.service.start());
  await until(() => app.evaluate(() => global.voxtuxTest.service.state.phase === 'recording'), 'capture');
  player = spawn('pw-play', ['--target', sink, process.env.WHISPER_SAMPLE]);
  const done = once(player, 'close');
  await until(() => app.evaluate(() => Boolean(global.voxtuxTest.service.state.partialText)), 'live words');
  await done; player = null;
  const before = await inspect();
  await move(before.bounds.x + 428, before.bounds.y + 20);
  const started = Date.now(); await command('click');
  await until(() => app.evaluate(() => global.voxtuxTest.service.state.message === 'Inserted at your cursor'), 'real click finishes and inserts');
  const after = await inspect();
  assert.equal(after.visible, false, 'Recorder is already hidden when insertion finishes');
  const transcript = await app.evaluate(() => global.voxtuxTest.store.value.entries[0].text);
  assert.equal(after.text, transcript);
  assert.match(after.text, /ask not what your country can do for you/i);
  assert.equal(after.targetFocused, true);
  assert.deepEqual(after.clicks, ['finish']);
  console.log(`PASS: physical native ✓ click, full recognition, exact automatic insertion, prompt recorder dismissal, preserved focus (${(Date.now() - started) / 1000}s).`);
  await app.evaluate(() => global.voxtuxTest.service.start());
  await until(() => app.evaluate(() => global.voxtuxTest.service.state.phase === 'recording'), 'cancel capture');
  const cancel = await inspect(); await move(cancel.bounds.x + 28, cancel.bounds.y + 20);
  await command('click');
  await until(() => app.evaluate(() => global.voxtuxTest.service.state.phase === 'idle'), 'native cancel');
  assert.equal(await app.evaluate(() => global.voxtuxTest.store.value.entries.length), 1);
  assert.equal((await inspect()).visible, false);
  assert.equal((await inspect()).text, transcript);
  console.log('PASS: physical native × click cancels, hides the recorder and adds no history or inserted text.');
} catch (error) {
  if (app) console.log('DIAGNOSTIC', await app.evaluate(() => ({ state: global.voxtuxTest?.service.state, nativeError: global.voxtuxTest?.nativePanel?.error })));
  throw error;
} finally {
  player?.kill(); if (app) await app.close();
  pointer?.stdin.end(); lines?.close();
  if (moduleId) execFileSync('pactl', ['unload-module', moduleId]);
  rmSync(profile, { recursive: true, force: true });
}
