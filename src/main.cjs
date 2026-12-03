const { app, BrowserWindow, ipcMain, clipboard, dialog, screen, Menu, shell, Tray } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { fileURLToPath } = require('node:url');
const { execFile } = require('node:child_process');
const { Store, Dictation } = require('./core.cjs');
const { AltShortcut, deliverTranscript } = require('./desktop.cjs');
const { CosmicShortcut, shortcutLabel } = require('./shortcuts.cjs');
const { NativePanel } = require('./native-panel.cjs');

const root = path.resolve(__dirname, '..');
const testing = process.env.VOXTUX_TEST === '1';
const containerized = process.env.VOXTUX_CONTAINER === '1';
const desktopEnabled = !testing || process.env.VOXTUX_TEST_DESKTOP === '1';
app.setName('VoxTux');
if (testing && process.env.VOXTUX_TEST_DATA) app.setPath('userData', process.env.VOXTUX_TEST_DATA);
const lock = app.requestSingleInstanceLock();
let mainWindow, panel, service, store, hideTimer, shortcut, tray, dockerTimer;
let quitting = false, delivering = false, deliveryEpoch = 0, startPending = false;
let recorderDisplayId;
let cosmicShortcut;
let nativePanel;
const recorderSize = { width: 456, height: 48 };
const shellQuote = value => `'${value.replace(/'/g, `'\\''`)}'`;
const command = `${shellQuote(process.env.VOXTUX_HOST_LAUNCHER || path.join(root, 'voxtux'))} --toggle`;
const icon = path.join(root, 'assets/icon.png');

function trusted(url) {
  try { return ['index.html', 'panel.html'].some(name => fileURLToPath(url) === path.join(__dirname, 'ui', name)); }
  catch { return false; }
}
function protect(window) {
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => { if (!trusted(url)) event.preventDefault(); });
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  window.webContents.session.setPermissionCheckHandler(() => false);
}
function snapshot() {
  return { ...service.status(), containerized, entries: store.value.entries, settings: store.value.settings, shortcutLabel: shortcutLabel(store.value.settings.shortcut), customShortcutAvailable: /cosmic/i.test(process.env.XDG_CURRENT_DESKTOP || ''), shortcutAvailable: Boolean(shortcut?.ready), shortcutCommand: command, dataDirectory: app.getPath('userData'), session: process.env.XDG_SESSION_TYPE || 'unknown', desktop: process.env.XDG_CURRENT_DESKTOP || 'Linux', version: app.getVersion() };
}
function startShortcut() {
  shortcut?.stop();
  shortcut = new AltShortcut({ testDeviceOnly: testing, mode: store.value.settings.shortcut.mode });
  shortcut.on('toggle', async () => { if (await sessionActive()) void toggle(); });
  let ready;
  shortcut.on('change', () => { if (ready !== shortcut.ready) { ready = shortcut.ready; send('refresh'); } });
  shortcut.start();
  tray?.setToolTip(`VoxTux — ${shortcutLabel(store.value.settings.shortcut)} to dictate`);
}
function send(channel, payload) {
  for (const window of [mainWindow, panel]) if (window && !window.isDestroyed()) window.webContents.send(channel, payload);
}
function showMain() {
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show(); mainWindow.focus();
}
async function checkDocker() {
  if (containerized) return;
  service.dockerError = '';
  [service.dockerReady, service.parakeetReady] = await Promise.all(['voxtux-engine:0.1.0', 'voxtux-parakeet:0.2.0'].map(image => new Promise(resolve => execFile('docker', ['image', 'inspect', image], { timeout: 5000 }, error => {
    if (error?.code === 'ENOENT') service.dockerError = 'Docker is not installed. Use the Podman app launcher, or choose Whisper Base with Local process.';
    resolve(!error);
  }))));
}
function positionPanel(retainDisplay = false) {
  const display = (retainDisplay && screen.getAllDisplays().find(item => item.id === recorderDisplayId)) || screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  recorderDisplayId = display.id;
  const area = display.workArea;
  // COSMIC's XWayland does not publish _NET_WORKAREA. Its top layer can
  // otherwise cover our controls, especially on an external monitor.
  const cosmic = /cosmic/i.test(process.env.XDG_CURRENT_DESKTOP || '') && process.env.XDG_SESSION_TYPE === 'wayland';
  const top = cosmic ? Math.max(area.y, display.bounds.y + 48) : area.y;
  panel.setBounds({ ...recorderSize, x: Math.round(area.x + (area.width - recorderSize.width) / 2), y: top + 8 });
}
async function sessionActive() {
  return new Promise(resolve => execFile('loginctl', ['show-session', process.env.XDG_SESSION_ID || 'auto', '-p', 'LockedHint', '-p', 'Active'], { timeout: 1500 }, (error, status) => resolve(!error && status.includes('LockedHint=no') && status.includes('Active=yes'))));
}
async function toggle() {
  try {
    if (delivering || startPending) return;
    if (['recording', 'starting'].includes(service.state.phase)) await service.stop();
    else if (!service.job) {
      startPending = true;
      try {
        if (store.value.settings.backend === 'docker') await checkDocker();
        service.assertReady();
        if (desktopEnabled && store.value.settings.autoPaste) mainWindow.hide();
        await service.start();
      } finally { startPending = false; }
    }
  } catch (error) { service.update({ phase: 'error', message: error.message }); }
}

if (!lock) app.quit();
else {
  app.on('second-instance', (_event, argv) => {
    if (!service) return;
    if (argv.includes('--quit')) app.quit();
    else if (argv.includes('--toggle')) void sessionActive().then(active => { if (active) void toggle(); });
    else if (!argv.includes('--background')) showMain();
  });
  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    store = new Store(app.getPath('userData'));
    if (containerized) {
      store.settings({ backend: 'bundled', ...(!fs.existsSync(store.file) ? { speechModel: 'parakeet-v3', language: 'auto' } : {}) });
      const files = path.join(app.getPath('userData'), 'Files');
      fs.mkdirSync(files, { recursive: true, mode: 0o700 });
      app.setPath('documents', files);
    }
    const quote = shellQuote;
    const testCommand = [...(containerized && process.env.VOXTUX_TEST_CONTAINER_NAME ? ['podman', 'exec', process.env.VOXTUX_TEST_CONTAINER_NAME] : []), 'env', '-u', 'ELECTRON_RUN_AS_NODE', 'VOXTUX_TEST=1', 'VOXTUX_TEST_DESKTOP=1', `VOXTUX_TEST_DATA=${app.getPath('userData')}`, process.execPath, root, '--ozone-platform=x11', '--toggle'].map(quote).join(' ');
    cosmicShortcut = new CosmicShortcut({
      file: testing && process.env.VOXTUX_TEST_COSMIC !== '1' ? path.join(app.getPath('userData'), 'cosmic-shortcuts') : path.join(app.getPath('home'), '.config/cosmic/com.system76.CosmicSettings.Shortcuts/v1/custom'),
      defaults: '/usr/share/cosmic/com.system76.CosmicSettings.Shortcuts/v1/defaults', command: testing ? testCommand : command,
    });
    service = new Dictation({ store, engine: process.env.WHISPER_ENGINE || path.join(root, '.runtime/whisper.cpp/build/bin/whisper-cli'), model: process.env.WHISPER_MODEL || path.join(root, '.runtime/models/ggml-base.bin'), embeddedParakeet: containerized ? { python: '/opt/voxtux/bin/python', script: path.join(__dirname, 'parakeet.py'), models: '/models/parakeet-v3' } : null });
    await checkDocker();
    if (!testing && !fs.existsSync(store.file)) {
      if (service.parakeetReady) store.settings({ backend: 'docker', speechModel: 'parakeet-v3', language: 'auto' });
      else if (service.dockerReady) store.settings({ backend: 'docker' });
    }
    const preferences = { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true };
    mainWindow = new BrowserWindow({ width: 950, height: 750, minWidth: 880, minHeight: 620, title: 'VoxTux', icon, show: false, backgroundColor: '#f8f9fb', webPreferences: preferences });
    protect(mainWindow);
    const area = screen.getPrimaryDisplay().workArea;
    panel = new BrowserWindow({ ...recorderSize, x: Math.round(area.x + (area.width - recorderSize.width) / 2), y: area.y + 8, frame: false, transparent: true, resizable: false, movable: false, alwaysOnTop: true, skipTaskbar: true, focusable: false, show: false, webPreferences: { ...preferences, backgroundThrottling: false } });
    protect(panel);
    panel.setAlwaysOnTop(true, 'floating');
    const reposition = () => { if (panel && !panel.isDestroyed() && panel.isVisible()) positionPanel(true); };
    screen.on('display-metrics-changed', reposition);
    screen.on('display-removed', reposition);
    panel.on('close', event => { if (service.job) { event.preventDefault(); service.cancel(); panel.hide(); } });
    mainWindow.on('close', event => { if (!quitting) { event.preventDefault(); mainWindow.hide(); } });
    service.on('change', state => {
      send('status', state);
      if (!desktopEnabled) return;
      clearTimeout(hideTimer);
      if (nativePanel?.ready) {
        nativePanel.send({ state, settings: store.value.settings });
        return;
      }
      if (state.phase !== 'idle') {
        if (!panel.isVisible()) { positionPanel(); panel.showInactive(); }
      }
      else hideTimer = setTimeout(() => { if (!panel.isDestroyed()) panel.hide(); }, state.message ? 3000 : 0);
    });
    service.on('transcript', async entry => {
      send('refresh');
      if (!desktopEnabled) return;
      delivering = true;
      const epoch = ++deliveryEpoch;
      try {
        const message = await deliverTranscript(entry, {
          settings: { ...store.value.settings }, clipboard,
          canType: async () => await sessionActive() && !mainWindow.isFocused() && !panel.isFocused() && process.env.XDG_SESSION_TYPE === 'wayland',
          modifiers: () => Boolean(shortcut?.modifiers),
          cancelled: () => quitting || deliveryEpoch !== epoch
        });
        if (!quitting && deliveryEpoch === epoch) service.update({ message });
      } finally { delivering = false; }
    });
    const handle = (name, action) => ipcMain.handle(name, async (event, ...args) => {
      if (!trusted(event.senderFrame?.url || '')) return { ok: false, error: 'Untrusted window.' };
      try { return { ok: true, data: await action(...args) }; }
      catch (error) { return { ok: false, error: error.message }; }
    });
    handle('snapshot', snapshot);
    handle('toggle', toggle);
    // Finish is idempotent, even if the renderer still shows the previous phase.
    handle('finish', () => service.stop());
    handle('cancel', () => { deliveryEpoch++; service.cancel(); });
    handle('quit', () => app.quit());
    handle('show-main', showMain);
    handle('settings', async patch => {
      if (service.job || delivering) throw new Error('Finish or cancel the recording before changing settings.');
      if (containerized && Object.hasOwn(patch, 'backend')) patch = { ...patch, backend: 'bundled' };
      const settings = store.settings(patch, false);
      let rollback;
      if (Object.hasOwn(patch, 'shortcut')) {
        if (settings.shortcut.mode === 'custom' && !/cosmic/i.test(process.env.XDG_CURRENT_DESKTOP || '')) throw new Error('Custom combinations currently use COSMIC keyboard shortcuts. On other desktops, bind the command below in system settings.');
        rollback = cosmicShortcut.apply(settings.shortcut);
      }
      try { store.settings(patch); } catch (error) { rollback?.(); throw error; }
      if (Object.hasOwn(patch, 'shortcut') && desktopEnabled) startShortcut();
      if (store.value.settings.backend === 'docker') await checkDocker();
      void service.prepare().catch(() => {});
      send('refresh');
    });
    handle('copy', id => {
      const entry = store.value.entries.find(item => item.id === id);
      if (!entry) throw new Error('Transcript not found.');
      clipboard.writeText(entry.text);
    });
    handle('copy-command', () => clipboard.writeText(command));
    handle('remove', async id => {
      const entry = store.value.entries.find(item => item.id === id);
      if (!entry) throw new Error('Transcript not found.');
      const result = await dialog.showMessageBox(mainWindow, { type: 'question', title: 'Delete transcript?', message: 'Delete this transcript from history?', detail: 'This cannot be undone. Export it first if you need a copy.', buttons: ['Keep', 'Delete'], defaultId: 0, cancelId: 0 });
      if (result.response === 1) { store.remove(id); send('refresh'); }
    });
    handle('export', async () => {
      const result = await dialog.showSaveDialog(mainWindow, { defaultPath: path.join(app.getPath('documents'), `VoxTux-${new Date().toISOString().slice(0, 10)}.txt`), filters: [{ name: 'Text', extensions: ['txt'] }] });
      if (!result.canceled && result.filePath) fs.writeFileSync(result.filePath, store.value.entries.map(entry => `${entry.createdAt}\n${entry.text}`).join('\n\n'), { mode: 0o600 });
    });
    handle('import', async () => {
      service.assertReady();
      const result = await dialog.showOpenDialog(mainWindow, { title: 'Transcribe a WAV file', defaultPath: app.getPath('documents'), properties: ['openFile'], filters: [{ name: 'WAV audio', extensions: ['wav'] }] });
      if (!result.canceled) void service.importFile(result.filePaths[0]).catch(error => service.update({ phase: 'error', message: error.message }));
    });
    handle('data-folder', () => shell.openPath(app.getPath('userData')));
    handle('microphone', () => new Promise(resolve => execFile('pactl', ['get-default-source'], { timeout: 3000 }, (error, stdout) => resolve(error ? 'System default microphone' : stdout.trim()))));
    await Promise.all([mainWindow.loadFile(path.join(__dirname, 'ui/index.html')), panel.loadFile(path.join(__dirname, 'ui/panel.html'))]);
    if (desktopEnabled && process.env.VOXTUX_NATIVE_PANEL === '1' && (!testing || process.env.VOXTUX_TEST_NATIVE_PANEL === '1') && process.env.XDG_SESSION_TYPE === 'wayland') {
      nativePanel = new NativePanel();
      nativePanel.on('finish', () => void service.stop());
      nativePanel.on('cancel', () => { deliveryEpoch++; service.cancel(); });
      if (!await nativePanel.start()) throw new Error('The native recorder could not start. Rebuild the VoxTux desktop container.');
      nativePanel.on('closed', () => {
        if (!quitting) { service.cancel(); service.update({ phase: 'error', message: 'The recorder closed unexpectedly. Restart VoxTux to restore its controls.' }); }
      });
    }
    if (desktopEnabled) {
      // At login the app can become ready before Docker Desktop finishes booting.
      dockerTimer = setInterval(async () => {
        if (quitting || service.job || store.value.settings.backend !== 'docker') return;
        const previous = service.status().ready;
        await checkDocker();
        if (service.status().ready && previous !== service.status().ready) void service.prepare().catch(() => {});
        if (!quitting && previous !== service.status().ready) send('refresh');
      }, 15000);
      startShortcut();
      if (!testing) {
        tray = new Tray(icon);
        tray.setToolTip(`VoxTux — ${shortcutLabel(store.value.settings.shortcut)} to dictate`);
        tray.setContextMenu(Menu.buildFromTemplate([
          { label: 'Open VoxTux', click: showMain },
          { label: 'Start / stop recording', click: () => void toggle() },
          { type: 'separator' }, { label: 'Quit VoxTux', click: () => app.quit() }
        ]));
        tray.on('click', showMain);
      }
    }
    if (!testing) void service.prepare().catch(() => {});
    if (process.argv.includes('--toggle')) await toggle();
    else if (!process.argv.includes('--background')) mainWindow.show();
    if (testing) global.voxtuxTest = { service, store, snapshot, shortcut, toggle, nativePanel };
  }).catch(error => { dialog.showErrorBox('VoxTux could not start', error.message); app.quit(); });
  app.on('before-quit', () => { quitting = true; deliveryEpoch++; clearTimeout(hideTimer); clearInterval(dockerTimer); shortcut?.stop(); service?.dispose(); nativePanel?.stop(); tray?.destroy(); if (testing) { try { cosmicShortcut?.apply({ mode: 'double-alt' }); } catch {} } });
  process.on('SIGTERM', () => app.quit());
  app.on('window-all-closed', () => app.quit());
}
