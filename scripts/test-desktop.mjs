import { _electron as electron } from 'playwright';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import assert from 'node:assert/strict';
import shortcuts from '../src/shortcuts.cjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const profile = mkdtempSync(path.join(os.tmpdir(), 'voxtux-desktop-'));
const env = { ...process.env, VOXTUX_TEST: '1', VOXTUX_TEST_DESKTOP: '1', VOXTUX_TEST_COSMIC: '1', VOXTUX_TEST_DATA: profile };
const shortcutFile = path.join(os.homedir(), '.config/cosmic/com.system76.CosmicSettings.Shortcuts/v1/custom');
const hadShortcuts = existsSync(shortcutFile);
const originalShortcuts = hadShortcuts ? readFileSync(shortcutFile, 'utf8') : '{}';
const timings = {};
delete env.ELECTRON_RUN_AS_NODE;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let app, targetApp, keyboard, lines, audioModule, player;
async function until(predicate, label, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (await predicate()) return; await delay(100); }
  throw new Error(`Timed out: ${label}`);
}
try {
  keyboard = spawn('/usr/bin/python3', ['tests/virtual-keyboard.py'], { cwd: root, stdio: ['pipe', 'pipe', 'inherit'] });
  lines = createInterface({ input: keyboard.stdout });
  assert.equal((await once(lines, 'line'))[0], 'ready');
  const platformArgs = /cosmic/i.test(env.XDG_CURRENT_DESKTOP || '') && env.XDG_SESSION_TYPE === 'wayland' && env.DISPLAY ? ['--ozone-platform=x11'] : [];
  app = await electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron'), args: [root, ...platformArgs], env });
  await app.firstWindow();
  await app.evaluate(async () => { while (!global.voxtuxTest) await new Promise(resolve => setTimeout(resolve, 25)); });
  await until(() => app.evaluate(() => global.voxtuxTest.snapshot().shortcutAvailable), 'keyboard listener');
  await delay(2300); // allow discovery of the disposable keyboard
  const main = app.windows().find(page => page.url().endsWith('/index.html'));
  const sink = `voxtux_desktop_${process.pid}`;
  audioModule = execFileSync('pactl', ['load-module', 'module-null-sink', `sink_name=${sink}`, 'rate=16000', 'channels=1'], { encoding: 'utf8' }).trim();
  await app.evaluate((_electron, { target, speechModel, backend }) => {
    const { service, store } = global.voxtuxTest;
    store.settings({ speechModel, backend, language: speechModel === 'parakeet-v3' ? 'auto' : 'en', autoPaste: true, copyOnComplete: false });
    const original = service.spawnProcess;
    service.spawnProcess = (command, args, options) => original(command, command === 'pw-record' ? [...args.slice(0, -1), '--target', target, '-P', '{"stream.capture.sink":true}', '-'] : args, options);
  }, { target: sink, speechModel: process.env.VOXTUX_MODEL || 'whisper-base', backend: process.env.VOXTUX_BACKEND || 'docker' });
  await app.evaluate(() => global.voxtuxTest.service.prepare());
  // Native, isolated text target. Every synthetic key is sent only after this
  // window reports focus. The room microphone and real user documents are unused.
  const targetFile = path.join(profile, 'target.html');
  writeFileSync(targetFile, '<!doctype html><meta charset="utf-8"><title>VoxTux insertion test</title><style>body{font:18px sans-serif;padding:30px}textarea{width:90%;height:220px;font:20px sans-serif;padding:20px}</style><h1>Automatic insertion test</h1><textarea autofocus aria-label="Test text"></textarea>');
  const targetMain = path.join(profile, 'target.cjs');
  writeFileSync(targetMain, `const { app, BrowserWindow, Menu } = require('electron');
    app.setPath('userData', ${JSON.stringify(path.join(profile, 'target-profile'))});
    app.whenReady().then(async () => {
      Menu.setApplicationMenu(null);
      global.target = new BrowserWindow({ width: 760, height: 460, title: 'VoxTux insertion test', webPreferences: { sandbox: true, contextIsolation: true } });
      await global.target.loadFile(${JSON.stringify(targetFile)});
      global.target.show(); global.target.focus();
    });`);
  targetApp = await electron.launch({ executablePath: path.join(root, 'node_modules/electron/dist/electron'), args: [targetMain, '--ozone-platform=x11'], env });
  const target = await targetApp.firstWindow();
  // COSMIC may deny an unsolicited Wayland activation. Use a named XWayland
  // test target that can be explicitly focused; production still uses Wayland.
  const targetId = execFileSync('xdotool', ['search', '--name', '^VoxTux insertion test$'], { encoding: 'utf8' }).trim().split('\n').at(-1);
  execFileSync('xdotool', ['windowactivate', '--sync', targetId]);
  await until(() => targetApp.evaluate(() => global.target.isFocused()), 'test target focus');
  const field = target.locator('textarea');
  await field.fill('Before | after');
  await field.evaluate(element => { element.focus(); element.setSelectionRange(7, 7); });
  async function gesture(command) {
    execFileSync('xdotool', ['windowactivate', '--sync', targetId]);
    await until(() => targetApp.evaluate(() => global.target.isFocused()), 'test target focus');
    assert.ok(await targetApp.evaluate(() => global.target.isFocused()), 'Test target must own keyboard focus');
    const done = once(lines, 'line'); keyboard.stdin.write(command + '\n'); await done;
  }
  await gesture('single'); await delay(500);
  assert.equal(await app.evaluate(() => global.voxtuxTest.service.state.phase), 'idle');
  await gesture('chord'); await delay(500);
  assert.equal(await app.evaluate(() => global.voxtuxTest.service.state.phase), 'idle');
  await gesture('double');
  await until(() => app.evaluate(() => global.voxtuxTest.service.state.phase === 'recording'), 'double Alt starts recording');
  console.log('PASS: physical event path ignores single Alt/chords; double Alt starts capture.');
  await delay(300); // Wait for the compositor to settle the newly mapped panel.
  if (!await targetApp.evaluate(() => global.target.isFocused())) {
    console.log('Focus diagnostic:', await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(window => ({ url: window.webContents.getURL(), focused: window.isFocused(), visible: window.isVisible() }))));
    try { console.log('Native focused window:', execFileSync('xdotool', ['getactivewindow', 'getwindowname'], { encoding: 'utf8' }).trim()); } catch { console.log('No XWayland active window is reported.'); }
    assert.fail('Recorder must preserve destination focus. Do not interact with the desktop during this test.');
  }
  const recorder = app.windows().find(page => page.url().endsWith('/panel.html'));
  const placement = await app.evaluate(({ BrowserWindow, screen }) => {
    const panel = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('/panel.html'));
    const display = screen.getDisplayMatching(panel.getBounds());
    return { bounds: panel.getBounds(), area: display.workArea, display: display.bounds };
  });
  const top = platformArgs.length ? Math.max(placement.area.y, placement.display.y + 48) : placement.area.y;
  assert.equal(placement.bounds.y, top + 8, 'Recorder sits below the top system bar');
  assert.ok(Math.abs(placement.bounds.x + placement.bounds.width / 2 - (placement.area.x + placement.area.width / 2)) <= 1, 'Recorder is centered');
  await recorder.locator('button[aria-label="Finish and insert"]').waitFor();
  const layout = await recorder.evaluate(() => ['cancel', 'bars', 'label', 'time', 'stop'].map(id => {
    const rect = document.getElementById(id).getBoundingClientRect(); return { x: rect.x, right: rect.right, width: rect.width };
  }));
  assert.ok(layout.every((rect, index) => !index || rect.x >= layout[index - 1].right), 'Cancel, waveform, words, time, and confirm follow the reference order');
  assert.ok(layout[0].width === 32 && layout[4].width === 32, 'Equal, easy-to-click controls');
  await until(() => app.evaluate(() => global.voxtuxTest.service.state.elapsed >= 0.6), 'audio graph ready');
  player = spawn('pw-play', ['--target', sink, (process.env.WHISPER_SAMPLE || path.join(root, '.runtime/whisper.cpp/samples/jfk.wav'))]);
  const previewStarted = Date.now();
  const playback = once(player, 'close');
  await until(() => app.evaluate(() => Boolean(global.voxtuxTest.service.state.partialText)), 'live words before stopping', 20000);
  timings.firstPreviewSeconds = (Date.now() - previewStarted) / 1000;
  assert.equal(await app.evaluate(() => global.voxtuxTest.service.state.phase), 'recording');
  assert.equal(await app.evaluate(() => global.voxtuxTest.store.value.entries.length), 0, 'Preview is not saved');
  assert.equal(await field.inputValue(), 'Before | after', 'Preview is not pasted');
  assert.match(await recorder.locator('#label').innerText(), /[a-z]{3}/i);
  await recorder.waitForFunction(() => window.panelState?.level > 0.1, undefined, { polling: 100 });
  const captures = process.env.VOXTUX_TEST_RESULTS || path.join(root, 'test-results'); mkdirSync(captures, { recursive: true });
  writeFileSync(path.join(captures, 'recorder-top.png'), Buffer.from(await app.evaluate(async ({ BrowserWindow }) => Array.from((await BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('/panel.html')).webContents.capturePage()).toPNG()))));
  await playback; player = undefined;
  const stoppedAt = Date.now();
  await gesture('right-double');
  await until(() => app.evaluate(() => global.voxtuxTest.service.state.message === 'Inserted at your cursor'), 'automatic text insertion', 30000);
  timings.shortcutToInsertionSeconds = (Date.now() - stoppedAt) / 1000;
  const state = await app.evaluate(() => global.voxtuxTest.snapshot());
  assert.equal(state.entries.length, 1);
  assert.equal(state.entries[0].backend, process.env.VOXTUX_BACKEND || 'docker');
  assert.equal(state.entries[0].speechModel, process.env.VOXTUX_MODEL || 'whisper-base');
  console.log('Tested model:', state.entries[0].model, 'final inference:', state.entries[0].processingSeconds, 'seconds');
  assert.match(state.entries[0].text, /ask not what your country can do for you/i);
  assert.equal(await field.inputValue(), 'Before ' + state.entries[0].text + '| after');
  assert.ok(await targetApp.evaluate(() => global.target.isFocused()));
  console.log('PASS: second double Alt stops; Docker transcript inserts at the existing cursor exactly once.');
  // Exercise the same delivery path with Unicode; no clipboard modification.
  await field.fill(''); await field.focus();
  await app.evaluate(() => global.voxtuxTest.service.emit('transcript', { source: 'Microphone', kind: 'microphone', text: 'नमस्ते संसार — café $(`literal`)\nDone' }));
  await until(async () => (await field.inputValue()).includes('Done'), 'Unicode insertion');
  assert.equal(await field.inputValue(), 'नमस्ते संसार — café $(`literal`) Done');
  await app.evaluate(() => global.voxtuxTest.service.emit('transcript', { source: 'sample.wav', kind: 'file', text: 'DO NOT INSERT IMPORTS' }));
  await delay(400);
  assert.equal(await field.inputValue(), 'नमस्ते संसार — café $(`literal`) Done');
  console.log('PASS: Unicode inserts literally, control characters cannot submit, and imports do not type.');
  // Closing main window keeps gesture available; cancel leaves history unchanged.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('/index.html')).close());
  await gesture('double');
  await until(() => app.evaluate(() => global.voxtuxTest.service.state.phase === 'recording'), 'background shortcut');
  await recorder.locator('#cancel').click();
  await delay(300);
  assert.equal(await app.evaluate(() => global.voxtuxTest.store.value.entries.length), 1);
  // The new checkmark must finish and insert just like the keyboard shortcut.
  await field.fill('Confirm: ');
  await field.evaluate(element => element.setSelectionRange(element.value.length, element.value.length));
  await gesture('double');
  await until(() => app.evaluate(() => global.voxtuxTest.service.state.elapsed >= 0.6 && global.voxtuxTest.service.state.phase === 'recording'), 'confirm-button recording');
  player = spawn('pw-play', ['--target', sink, (process.env.WHISPER_SAMPLE || path.join(root, '.runtime/whisper.cpp/samples/jfk.wav'))]);
  const shortPlayback = once(player, 'close');
  await delay(4000); player.kill(); await shortPlayback; player = undefined;
  const checkmark = await recorder.locator('#stop').boundingBox();
  const clickBounds = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('/panel.html')).getBounds());
  const mouseBefore = Object.fromEntries(execFileSync('xdotool', ['getmouselocation', '--shell'], { encoding: 'utf8' }).trim().split('\n').map(line => line.split('=')));
  const clickedAt = Date.now();
  const recorderId = execFileSync('xdotool', ['search', '--onlyvisible', '--name', '^VoxTux recorder$'], { encoding: 'utf8' }).trim().split('\n').at(-1);
  const nativeBounds = Object.fromEntries(execFileSync('xdotool', ['getwindowgeometry', '--shell', recorderId], { encoding: 'utf8' }).trim().split('\n').map(line => line.split('=')));
  console.log('Recorder geometry:', JSON.stringify({ clickBounds, nativeBounds }));
  execFileSync('xdotool', ['mousemove', '--sync', String(Math.round(Number(nativeBounds.X) + checkmark.x + checkmark.width / 2)), String(Math.round(Number(nativeBounds.Y) + checkmark.y + checkmark.height / 2))]);
  await delay(200); // Let COSMIC route the warped pointer before injecting a click.
  console.log('Pointer before Finish:', execFileSync('xdotool', ['getmouselocation', '--shell'], { encoding: 'utf8' }).trim().replace(/\n/g, ' '), 'recorder:', recorderId);
  execFileSync('xdotool', ['click', '--repeat', '2', '--delay', '60', '1']);
  await delay(150);
  execFileSync('xdotool', ['mousemove', mouseBefore.X, mouseBefore.Y]);
  try {
    await until(() => app.evaluate(() => global.voxtuxTest.service.state.message === 'Inserted at your cursor'), 'confirm-button insertion', 15000);
  } catch (error) {
    console.log('Mouse test diagnostic:', JSON.stringify({ clickBounds, checkmark, state: await app.evaluate(({ BrowserWindow }) => ({ state: global.voxtuxTest.service.state, windows: BrowserWindow.getAllWindows().map(window => ({ url: window.webContents.getURL(), focused: window.isFocused(), visible: window.isVisible(), bounds: window.getBounds() })) })), targetFocused: await targetApp.evaluate(() => global.target.isFocused()), targetText: await field.inputValue() }));
    throw error;
  }
  timings.clickToInsertionSeconds = (Date.now() - clickedAt) / 1000;
  const confirmed = await app.evaluate(() => global.voxtuxTest.snapshot());
  assert.equal(confirmed.entries.length, 2);
  assert.equal(await field.inputValue(), 'Confirm: ' + confirmed.entries[0].text);
  assert.ok(await targetApp.evaluate(() => global.target.isFocused()), 'Confirm button preserves target focus');
  // A late click must neither reopen the dashboard nor start another recording.
  await recorder.locator('#stop').click();
  await recorder.evaluate(() => Promise.all([window.voxtux.call('finish'), window.voxtux.call('finish')]));
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().endsWith('/index.html')).isVisible()), false);
  assert.equal(await app.evaluate(() => global.voxtuxTest.service.state.phase), 'idle');
  assert.equal(await app.evaluate(() => global.voxtuxTest.store.value.entries.length), 2);
  console.log('PASS: real mouse double-click and late checkmark clicks preserve target focus and never show the dashboard.');
  // Exercise changing shortcuts and button order through the same settings IPC.
  await main.evaluate(() => window.voxtux.call('settings', { shortcut: { mode: 'double-ctrl' }, finishOnLeft: true }));
  await until(() => app.evaluate(() => global.voxtuxTest.snapshot().shortcutAvailable), 'changed shortcut listener');
  await delay(700);
  await gesture('double'); await delay(500);
  assert.equal(await app.evaluate(() => global.voxtuxTest.service.state.phase), 'idle', 'Previous shortcut disabled');
  await gesture('ctrl-double');
  await until(() => app.evaluate(() => global.voxtuxTest.service.state.phase === 'recording'), 'custom Ctrl gesture');
  const swapped = await recorder.evaluate(() => document.getElementById('stop').getBoundingClientRect().x < document.getElementById('cancel').getBoundingClientRect().x);
  assert.equal(swapped, true);
  await recorder.locator('#cancel').click();
  await main.evaluate(() => window.voxtux.call('settings', { shortcut: { mode: 'custom', modifiers: ['Super', 'Alt'], key: 'd' }, finishOnLeft: false }));
  await delay(1800); // COSMIC reloads the custom binding file asynchronously.
  await gesture('super-custom');
  await until(() => app.evaluate(() => global.voxtuxTest.service.state.phase === 'recording'), 'native Super + Alt + D starts capture');
  assert.ok(await targetApp.evaluate(() => global.target.isFocused()));
  await recorder.locator('#cancel').click();
  await main.evaluate(() => window.voxtux.call('settings', { shortcut: { mode: 'double-alt' } }));
  console.log('PASS: double Ctrl and native COSMIC Super + Alt + D work; old shortcut disabled; recorder buttons swap.');
  const displays = await app.evaluate(({ screen }) => screen.getAllDisplays().map(display => display.bounds));
  for (const display of displays) {
    execFileSync('xdotool', ['windowactivate', '--sync', targetId]);
    execFileSync('xdotool', ['mousemove', String(display.x + display.width / 2), String(display.y + display.height / 2)]);
    await app.evaluate(() => global.voxtuxTest.toggle());
    await until(() => app.evaluate(() => global.voxtuxTest.service.state.elapsed > 0.7), 'multi-monitor recording');
    const rect = await recorder.locator('#stop').boundingBox();
    const id = execFileSync('xdotool', ['search', '--onlyvisible', '--name', '^VoxTux recorder$'], { encoding: 'utf8' }).trim().split('\n').at(-1);
    const geometry = Object.fromEntries(execFileSync('xdotool', ['getwindowgeometry', '--shell', id], { encoding: 'utf8' }).trim().split('\n').map(line => line.split('=')));
    assert.ok(Number(geometry.X) >= display.x && Number(geometry.X) < display.x + display.width);
    execFileSync('xdotool', ['mousemove', '--sync', String(Math.round(Number(geometry.X) + rect.x + rect.width / 2)), String(Math.round(Number(geometry.Y) + rect.y + rect.height / 2))]);
    await delay(200);
    execFileSync('xdotool', ['click', '1']);
    await until(() => app.evaluate(() => global.voxtuxTest.service.state.phase === 'error'), 'physical Finish on each monitor');
    assert.match(await app.evaluate(() => global.voxtuxTest.service.state.message), /silent/);
    assert.ok(await targetApp.evaluate(() => global.target.isFocused()), 'Clicking recorder on either monitor preserves the target');
    await recorder.evaluate(() => window.voxtux.call('cancel'));
  }
  execFileSync('xdotool', ['mousemove', mouseBefore.X, mouseBefore.Y]);
  console.log(`PASS: physical Finish clicks on all ${displays.length} monitors stay below COSMIC panels and preserve target focus.`);
  const output = process.env.VOXTUX_TEST_RESULTS || path.join(root, 'test-results'); mkdirSync(output, { recursive: true });
  writeFileSync(path.join(output, 'automatic-insertion.png'), Buffer.from(await targetApp.evaluate(async () => Array.from((await global.target.webContents.capturePage()).toPNG()))));
  console.log('PASS: top-centered recorder, live words before stop, reference layout, Cancel and Confirm buttons; all desktop integration checks passed.');
  writeFileSync(path.join(output, 'latency.json'), JSON.stringify(timings, null, 2));
  console.log('Measured desktop latency:', JSON.stringify(timings));
} finally {
  player?.kill();
  keyboard?.stdin.end();
  lines?.close();
  if (app) await app.close();
  const currentShortcuts = existsSync(shortcutFile) ? readFileSync(shortcutFile, 'utf8') : '{}';
  if (JSON.stringify(shortcuts.entries(currentShortcuts)) === JSON.stringify(shortcuts.entries(originalShortcuts))) {
    if (hadShortcuts) writeFileSync(shortcutFile, originalShortcuts);
    else rmSync(shortcutFile, { force: true });
  }
  if (targetApp) await targetApp.close();
  if (audioModule) execFileSync('pactl', ['unload-module', audioModule]);
  rmSync(profile, { recursive: true, force: true });
}
