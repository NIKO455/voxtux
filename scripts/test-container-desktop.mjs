// Tests container recording independently of COSMIC's external-window activation.
// Native insertion/focus assertions remain in test-desktop.mjs.
import { _electron as electron } from 'playwright';
import { mkdtempSync, rmSync } from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const profile = mkdtempSync(path.join(os.tmpdir(), 'voxtux-bundled-test-'));
const env = { ...process.env, VOXTUX_TEST: '1', VOXTUX_TEST_DESKTOP: '1', VOXTUX_TEST_DATA: profile };
delete env.ELECTRON_RUN_AS_NODE;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate, label, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (await predicate()) return; await delay(100); }
  throw new Error(`Timed out: ${label}`);
}
let app, keyboard, lines, moduleId, player;
try {
  assert.equal(env.VOXTUX_CONTAINER, '1', 'Run inside the desktop image');
  keyboard = spawn('python3', ['tests/virtual-keyboard.py'], { cwd: root, stdio: ['pipe', 'pipe', 'inherit'] });
  lines = createInterface({ input: keyboard.stdout });
  assert.equal((await once(lines, 'line'))[0], 'ready');
  app = await electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron'), args: [root, '--ozone-platform=x11'], env });
  await app.firstWindow();
  await until(() => app.evaluate(() => Boolean(global.voxtuxTest?.snapshot().shortcutAvailable)), 'virtual keyboard discovery');
  const main = app.windows().find(page => page.url().endsWith('/index.html'));
  const panel = app.windows().find(page => page.url().endsWith('/panel.html'));
  assert.equal(await app.evaluate(() => global.voxtuxTest.snapshot().ready), true);
  await main.evaluate(() => window.voxtux.call('settings', { copyOnComplete: false, autoPaste: false }));
  await main.locator('button[data-page="settings"]').click();
  assert.equal(await main.locator('#backend').inputValue(), 'bundled');
  const sink = `voxtux_container_${process.pid}`;
  moduleId = execFileSync('pactl', ['load-module', 'module-null-sink', `sink_name=${sink}`, 'rate=16000', 'channels=1'], { encoding: 'utf8' }).trim();
  await app.evaluate((_electron, sink) => {
    const service = global.voxtuxTest.service, original = service.spawnProcess;
    service.spawnProcess = (command, args, options) => original(command, command === 'pw-record' ? [...args.slice(0, -1), '--target', sink, '-P', '{"stream.capture.sink":true}', '-'] : args, options);
  }, sink);
  await app.evaluate(() => global.voxtuxTest.service.prepare());
  async function gesture(value) { const done = once(lines, 'line'); keyboard.stdin.write(value + '\n'); await done; }
  const phase = () => app.evaluate(() => global.voxtuxTest.service.state.phase);
  await gesture('single'); await delay(500); assert.equal(await phase(), 'idle');
  await gesture('chord'); await delay(500); assert.equal(await phase(), 'idle');
  await gesture('double'); await until(async () => await phase() === 'recording', 'double Alt starts recording');
  console.log('PASS: real input event path ignores single Alt and chords; double Alt starts recording in Podman.');
  const started = Date.now();
  player = spawn('pw-play', ['--target', sink, process.env.WHISPER_SAMPLE]);
  const playback = once(player, 'close');
  await until(() => app.evaluate(() => Boolean(global.voxtuxTest.service.state.partialText)), 'live preview');
  const firstPreview = (Date.now() - started) / 1000;
  assert.equal(await app.evaluate(() => global.voxtuxTest.store.value.entries.length), 0);
  assert.match(await panel.locator('#label').innerText(), /[a-z]{3}/i);
  await playback; player = null;
  const stopped = Date.now();
  await gesture('right-double');
  await until(() => app.evaluate(() => global.voxtuxTest.store.value.entries.length === 1), 'double Alt finishes and saves');
  const finishSeconds = (Date.now() - stopped) / 1000;
  assert.match(await app.evaluate(() => global.voxtuxTest.store.value.entries[0].text), /ask not what your country can do for you/i);
  assert.equal(await phase(), 'idle');
  console.log(`PASS: live text and full Parakeet recognition; first preview ${firstPreview}s, stop to saved text ${finishSeconds}s.`);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('/index.html')).hide());
  await gesture('double'); await until(async () => await phase() === 'recording', 'record from background');
  player = spawn('pw-play', ['--target', sink, process.env.WHISPER_SAMPLE]);
  await delay(4500); player.kill(); player = null;
  await panel.locator('#stop').click();
  await until(() => app.evaluate(() => global.voxtuxTest.store.value.entries.length === 2), 'Finish button saves');
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('/index.html')).isVisible()), false);
  console.log('PASS: renderer Finish action saves without opening the dashboard (native mouse activation is a separate test).');
  await gesture('double'); await until(async () => await phase() === 'recording', 'start for cancel');
  await panel.locator('#cancel').click(); await until(async () => await phase() === 'idle', 'cancel');
  assert.equal(await app.evaluate(() => global.voxtuxTest.store.value.entries.length), 2);
  await main.evaluate(() => window.voxtux.call('settings', { shortcut: { mode: 'double-ctrl' } }));
  await until(() => app.evaluate(() => global.voxtuxTest.snapshot().shortcutAvailable), 'changed listener');
  await gesture('double'); await delay(500); assert.equal(await phase(), 'idle');
  await gesture('ctrl-double'); await until(async () => await phase() === 'recording', 'double Ctrl');
  await panel.evaluate(() => window.voxtux.call('cancel'));
  console.log('PASS: Cancel saves nothing; shortcut customization disables old Alt and enables double Ctrl.');
  await main.evaluate(() => window.voxtux.call('settings', { speechModel: 'whisper-base', backend: 'local', language: 'en' }));
  assert.equal(await app.evaluate(() => global.voxtuxTest.store.value.settings.backend), 'bundled');
  await app.evaluate(async (_electron, sample) => global.voxtuxTest.service.importFile(sample), process.env.WHISPER_SAMPLE);
  assert.match(await app.evaluate(() => global.voxtuxTest.store.value.entries[0].text), /ask not what your country can do for you/i);
  console.log('PASS: bundled Whisper fallback also recognizes the fixture.');
} finally {
  player?.kill(); keyboard?.stdin.end(); lines?.close();
  if (app) await app.close();
  if (moduleId) execFileSync('pactl', ['unload-module', moduleId]);
  rmSync(profile, { recursive: true, force: true });
}
