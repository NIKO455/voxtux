(() => {
'use strict';
const api = window.voxtux;
const content = document.getElementById('content');
let data, page = 'dashboard', query = '', toastTimer, recordingShortcut = false;
const pages = [
  ['dashboard', 'Dashboard', 'gauge', 'orange'],
  ['transcribe', 'Transcribe', 'wave', 'red'],
  ['history', 'History', 'document', 'pink'],
  ['models', 'AI Models', 'chip', 'brown'],
  ['audio', 'Audio', 'mic', 'gray']
];
const paths = {
  gauge: '<path d="M4 17a9 9 0 1 1 16 0M12 4v2M5 8l2 1M19 8l-2 1M12 13l4-4"/><circle cx="12" cy="14" r="2"/>',
  wave: '<path d="M3 10v4m4-8v12m5-15v18m5-15v12m4-8v4"/>',
  document: '<path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8l-5-5Zm0 0v5h5M9 12h6m-6 4h6"/>',
  chip: '<rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9" y="9" width="6" height="6" rx="1"/><path d="M9 3v3m6-3v3M9 18v3m6-3v3M3 9h3m-3 6h3m12-6h3m-3 6h3"/>',
  mic: '<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 11v1a7 7 0 0 0 14 0v-1m-7 8v3m-4 0h8"/>',
  shield: '<path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6l8-3Z"/><path d="m8 12 3 3 5-6"/>',
  copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V3H3v13h5"/>',
  settings: '<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="3"/><circle cx="15" cy="17" r="3"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  arrow: '<path d="M5 12h14m-5-5 5 5-5 5"/>'
};
const icon = (name, cls = '') => `<svg class="icon ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.document}</svg>`;
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const duration = seconds => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
const words = text => text.trim().split(/\s+/u).filter(Boolean).length;
function toast(message) {
  const element = document.getElementById('toast');
  clearTimeout(toastTimer); element.textContent = message; element.classList.remove('hidden');
  toastTimer = setTimeout(() => element.classList.add('hidden'), 4500);
}
async function action(channel, value) {
  try { return await api.call(channel, value); }
  catch (error) { toast(error.message); if (channel === 'settings') await refresh(); }
}
function header(title, subtitle, extra = '') {
  return `<div class="page-heading"><div><h1>${title}</h1><p>${subtitle}</p></div>${extra}</div>`;
}
function empty(title, description) {
  return `<div class="empty"><div class="empty-icon">${icon('wave')}</div><h3>${title}</h3><p>${description}</p></div>`;
}
function entryCard(entry) {
  return `<article class="transcript"><div class="transcript-meta"><span>${new Date(entry.createdAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span><span>${duration(entry.duration)} · ${escape(entry.model)}</span></div><p>${escape(entry.text)}</p><div class="transcript-bottom"><span>${words(entry.text)} words · ${escape(entry.source)}</span><div><button class="text-button" data-copy="${entry.id}">${icon('copy')} Copy</button><button class="text-button delete" data-delete="${entry.id}" aria-label="Delete transcript">Delete</button></div></div></article>`;
}
function dashboard() {
  const totalWords = data.entries.reduce((sum, entry) => sum + words(entry.text), 0);
  const seconds = data.entries.reduce((sum, entry) => sum + entry.duration, 0);
  const saved = Math.max(0, totalWords / 40 - seconds / 60);
  const greeting = new Date().getHours() < 12 ? 'Good morning' : new Date().getHours() < 18 ? 'Good afternoon' : 'Good evening';
  return `${header(`${greeting}, there`, 'A little less typing. A little more thinking.')}
    <section class="hero"><div class="hero-copy"><span class="eyebrow">YOUR VOICE, IN WORDS</span><h2>${data.entries.length ? `You have saved <em>${saved.toFixed(1)} minutes</em><br>with VoxTux.` : 'Start recording to build<br>your <em>VoxTux progress.</em>'}</h2><p>Speak naturally. Turn your thoughts into text, privately.</p><button class="hero-button" data-action="record">${icon('mic')} Start dictating ${icon('arrow')}</button></div><div class="hero-art" aria-hidden="true">${icon('mic')}<span class="art-ring"></span></div></section>
    <section class="stats" aria-label="Your dictation statistics"><div class="stat"><span>${icon('document')} Words captured</span><strong>${totalWords.toLocaleString()}</strong><small>Across your saved transcripts</small></div><div class="stat"><span>${icon('mic')} Speaking time</span><strong>${duration(seconds)}</strong><small>${data.entries.length} ${data.entries.length === 1 ? 'session' : 'sessions'} transcribed</small></div><div class="stat"><span>${icon('clock')} Estimated time saved</span><strong>${saved.toFixed(1)} <i>min</i></strong><small>Compared with typing at 40 wpm</small></div></section>
    <div class="section-heading"><h2>Recent transcripts</h2><button class="text-button" data-page="history">View history ${icon('arrow')}</button></div>
    ${data.entries.length ? data.entries.slice(0, 2).map(entryCard).join('') : empty('Your next thought starts here', 'Record your voice below. Your transcripts will appear here automatically.')}
    <div class="privacy-note">${icon('shield')} Processed on this device. No account or internet needed after setup.</div>`;
}
function history() {
  const matches = data.entries.filter(entry => entry.text.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  return `${header('History', `${data.entries.length} saved transcripts. Every thought, in one place.`, '<button class="secondary" data-action="export">Export text</button>')}
    <label class="search"><span>Search transcripts</span><input id="search" type="search" placeholder="Search your words…" value="${escape(query)}" autocomplete="off"></label>
    <div id="history-list">${matches.length ? matches.map(entryCard).join('') : empty(query ? 'No matching transcripts' : 'A fresh page', query ? 'Try another word or phrase.' : 'Your completed recordings are saved here.')}</div>`;
}
function transcribe() {
  return `${header('Transcribe', 'From your microphone or an existing recording.')}
    <section class="capture-card"><div class="capture-icon">${icon('mic')}</div><h2>Say what’s on your mind</h2><p>Start recording, speak naturally, then stop.<br>Your words are transcribed offline with ${escape(data.modelName)}.</p><button class="primary" data-action="record">${icon('mic')} Start recording</button><span class="muted">Up to 15 minutes per recording</span></section>
    <section class="setting-row"><div><h3>Already have a recording?</h3><p>Import a 16 kHz, mono, 16-bit WAV file.</p></div><button class="secondary" data-action="import">Choose WAV file</button></section>
    <div class="privacy-note">${icon('shield')} Temporary audio is removed after transcription. Only text is kept.</div>`;
}
function models() {
  const parakeet = data.settings.speechModel === 'parakeet-v3';
  return `${header('AI Models', 'Private speech recognition, right on your computer.')}
    <section class="setting-row"><div><h3>Speech model</h3><p>Choose the model used for dictation, live previews, and file transcription.</p></div>${modelSelect()}</section>
    <section class="model-card"><div class="model-title"><div class="model-icon">${icon('chip')}</div><div><h2>${escape(data.modelName)}</h2><p>${parakeet ? 'NVIDIA Parakeet TDT 0.6B V3 · 25 languages' : 'Multilingual · OpenAI Whisper / whisper.cpp'}</p></div><span class="badge">${data.ready ? 'Ready' : 'Setup needed'}</span></div><p>${parakeet ? 'The Parakeet V3 model family used by VoiceInk on Mac, adapted for Linux. Supports English and 24 other European languages with automatic language detection. Runs offline in a container on your CPU.' : 'A compact speech model for everyday dictation, including Nepali and Hindi. Runs on your CPU and supports automatic language detection.'}</p><div class="model-facts"><div><small>Model size</small><strong>${parakeet ? '671 MB' : '148 MB'}</strong></div><div><small>Processing</small><strong>Offline</strong></div><div><small>Engine</small><strong>${parakeet ? 'sherpa-onnx 2.0.3' : 'whisper.cpp 1.8.3'}</strong></div></div></section>
    ${!data.ready ? `<div class="notice">${data.containerized ? 'The bundled model is unavailable. Rebuild and restart the VoxTux app container.' : parakeet ? 'Start Docker. Install with <code>npm run setup:parakeet</code>, then <code>docker compose build parakeet</code>.' : 'Run <code>npm run setup</code> to install Whisper. For Docker, also run <code>docker compose build engine</code>.'}</div>` : ''}
    <section class="setting-row"><div><h3>Spoken language</h3><p>${parakeet ? 'Parakeet automatically handles its supported languages.' : 'Choose a language when automatic detection is unreliable.'}</p></div>${languageSelect()}</section>
    <div class="notice">${parakeet ? 'Parakeet V3 does not support Nepali or Hindi. Use Whisper Base for those languages. The Linux ONNX runtime differs from the Mac Core ML runtime; results and speed can differ.' : 'Parakeet V3 is also available above. AI enhancement providers and the Mac app’s full model library have not been ported yet.'}</div>`;
}
function modelSelect() {
  return `<select id="speech-model" aria-label="Speech model"><option value="parakeet-v3" ${data.settings.speechModel === 'parakeet-v3' ? 'selected' : ''}>Parakeet V3</option><option value="whisper-base" ${data.settings.speechModel === 'whisper-base' ? 'selected' : ''}>Whisper Base</option></select>`;
}
function languageSelect() {
  if (data.settings.speechModel === 'parakeet-v3') return '<select id="language" aria-label="Spoken language" disabled><option value="auto">Automatic · 25 languages</option></select>';
  const languages = { auto: 'Detect automatically', en: 'English', ne: 'Nepali', hi: 'Hindi', es: 'Spanish', fr: 'French', de: 'German', ja: 'Japanese', zh: 'Chinese', pt: 'Portuguese', ar: 'Arabic' };
  return `<select id="language" aria-label="Spoken language">${Object.entries(languages).map(([value, label]) => `<option value="${value}" ${data.settings.language === value ? 'selected' : ''}>${label}</option>`).join('')}</select>`;
}
function audio() {
  void api.call('microphone').then(name => { const target = document.getElementById('device'); if (target) target.textContent = name; }).catch(() => {});
  return `${header('Audio', 'A clear voice starts with the right input.')}
    <section class="model-card"><div class="model-title"><div class="model-icon">${icon('mic')}</div><div><h2>System default microphone</h2><p>Connected through PipeWire</p></div><span class="badge">System managed</span></div><p id="device" class="device">Reading microphone…</p><p>Choose or unmute your microphone in Pop!_OS Settings → Sound. VoxTux uses the current system default when you start a recording.</p></section>
    <section class="setting-row"><div><h3>Check your microphone</h3><p>Start a recording and watch the level meter below. Cancel to discard it.</p></div><button class="secondary" data-action="record">Record a sample</button></section>`;
}
function settings() {
  return `${header('Settings', 'Make VoxTux feel at home.')}
    <section class="model-card"><h3>Recording shortcut</h3><p>Start and finish dictation from any app. Current: <strong>${escape(data.shortcutLabel)}</strong>.</p><div class="setting-row"><select id="shortcut-mode" aria-label="Recording shortcut"><option value="double-alt" ${data.settings.shortcut.mode === 'double-alt' ? 'selected' : ''}>Double tap Alt</option><option value="double-ctrl" ${data.settings.shortcut.mode === 'double-ctrl' ? 'selected' : ''}>Double tap Ctrl</option><option value="custom" ${data.settings.shortcut.mode === 'custom' ? 'selected' : ''} ${!data.customShortcutAvailable ? 'disabled' : ''}>Custom key combination</option></select><button class="secondary" id="edit-shortcut" ${!data.customShortcutAvailable ? 'disabled' : ''}>Change shortcut</button></div><p id="shortcut-help">${recordingShortcut ? 'Press Ctrl, Alt, or Super with a letter, number, Space, or F key. Escape cancels.' : 'Choose an unused combination, such as Super + Alt + D. Existing desktop shortcuts are preserved.'}</p>${!data.shortcutAvailable ? '<p>Double taps need keyboard device access. You can also bind the command below in your desktop settings.</p>' : ''}<div class="command"><code>${escape(data.shortcutCommand)}</code><button class="text-button" data-action="copy-command">Copy</button></div></section>
    <section class="setting-row"><div><h3>Recorder buttons</h3><p>Choose which side has the finish checkmark. The × always cancels.</p></div><select id="recorder-buttons" aria-label="Recorder buttons"><option value="right" ${!data.settings.finishOnLeft ? 'selected' : ''}>Finish on right</option><option value="left" ${data.settings.finishOnLeft ? 'selected' : ''}>Finish on left</option></select></section>
    <section class="setting-row"><div><h3>Speech model</h3><p>Parakeet V3 for its supported European languages; Whisper also supports Nepali and Hindi.</p></div>${modelSelect()}</section>
    <section class="setting-row"><div><h3>Speech engine</h3><p>${data.containerized ? 'Both models run offline inside the app. No separate speech service is needed.' : data.settings.speechModel === 'parakeet-v3' ? 'Parakeet V3 runs offline in a container.' : 'Both options work offline. Docker must be running for the container engine.'}</p></div><select id="backend" aria-label="Speech engine">${data.containerized ? '<option value="bundled" selected>App container (Podman)</option>' : `<option value="docker" ${data.settings.backend === 'docker' ? 'selected' : ''}>Docker container</option><option value="local" ${data.settings.backend === 'local' ? 'selected' : ''} ${data.settings.speechModel === 'parakeet-v3' ? 'disabled' : ''}>Local process</option>`}</select></section>
    <section class="settings-group"><div class="setting-row"><div><h3>Insert at cursor automatically</h3><p>When dictation finishes, type the result into the focused app. File imports stay in History.</p></div><label class="switch"><input id="auto-paste" type="checkbox" ${data.settings.autoPaste ? 'checked' : ''} aria-label="Insert at cursor automatically"><span></span></label></div><div class="setting-row"><div><h3>Copy completed transcripts</h3><p>Also keep a copy of the result on your clipboard.</p></div><label class="switch"><input id="copy-on-complete" type="checkbox" ${data.settings.copyOnComplete ? 'checked' : ''} aria-label="Copy completed transcripts"><span></span></label></div><div class="setting-row"><div><h3>Spoken language</h3><p>Used for microphone and file transcription.</p></div>${languageSelect()}</div></section>
    <section class="model-card"><h3>Ready when you are</h3><p>Place your cursor where you want the text and use your recording shortcut. Keep that field focused until insertion finishes. The checkmark finishes without opening the dashboard.</p><p>Parakeet stays loaded for quicker live words and insertion, using about 1 GB of memory. Closing this window keeps VoxTux running. Quit below to release the model and stop listening for shortcuts.</p></section>
    <section class="setting-row"><div><h3>Local history</h3><p>Transcripts and preferences are stored only on this computer.</p></div><button class="secondary" data-action="data-folder">Open folder</button></section>
    <section class="setting-row"><div><h3>Quit VoxTux</h3><p>Stop the shortcut listener and cancel any active recording.</p></div><button class="secondary" data-action="quit">Quit VoxTux</button></section>
    <div class="about"><strong>VoxTux ${escape(data.version)}</strong><p>Independent Linux adaptation of VoiceInk by Pax · GPL-3.0-only<br>Offline dictation preview · ${escape(data.desktop)} / ${escape(data.session)}</p></div>`;
}
function render() {
  document.getElementById('navigation').innerHTML = pages.map(([id, label, glyph, color]) => `<button data-page="${id}" class="nav-item ${id === page ? 'selected' : ''}" ${id === page ? 'aria-current="page"' : ''}><span class="nav-icon ${color}">${icon(glyph)}</span>${label}</button>`).join('');
  document.querySelector('.settings-link').classList.toggle('selected', page === 'settings');
  document.querySelector('.settings-link span').innerHTML = icon('settings');
  document.getElementById('breadcrumb').textContent = `Workspace / ${pages.find(([id]) => id === page)?.[1] || 'Settings'}`;
  content.innerHTML = ({ dashboard, history, transcribe, models, audio, settings })[page]();
  updateStatus(data);
}
function updateStatus(state) {
  if (!data) return;
  Object.assign(data, state);
  const busy = ['starting', 'recording', 'stopping', 'transcribing'].includes(data.phase);
  const labels = { idle: data.message || 'Ready when you are', starting: 'Opening microphone…', recording: 'Listening…', stopping: 'Finishing recording…', transcribing: 'Transcribing on your device…', error: 'Recording needs attention' };
  document.getElementById('status-title').textContent = labels[data.phase];
  document.getElementById('status-detail').textContent = data.phase === 'error' ? data.message : data.engineError ? data.engineError : data.ready ? `${data.modelName} · ${data.settings.backend === 'bundled' ? 'Podman · Offline' : data.settings.backend === 'docker' ? 'Docker · Offline' : 'On your device'}` : 'Engine unavailable — check AI Models and Settings';
  document.getElementById('status-detail').title = data.message;
  document.getElementById('status-dot').className = `dot ${busy ? 'recording' : data.phase === 'error' ? 'error' : ''}`;
  document.getElementById('elapsed').textContent = duration(data.elapsed);
  document.getElementById('cancel').classList.toggle('hidden', !busy && data.phase !== 'error');
  const button = document.getElementById('record-button');
  button.textContent = ['recording', 'starting'].includes(data.phase) ? 'Stop recording' : ['stopping', 'transcribing'].includes(data.phase) ? 'Transcribing…' : 'Start recording';
  button.disabled = ['stopping', 'transcribing'].includes(data.phase) || !data.ready;
  button.classList.toggle('stop-button', ['recording', 'starting'].includes(data.phase));
  document.querySelectorAll('[data-action="record"]').forEach(element => { element.disabled = busy || !data.ready; });
  Array.from(document.getElementById('meter').children).forEach((bar, i) => { bar.style.height = `${3 + data.level * (6 + 20 * Math.abs(Math.sin(i * 1.7 + data.elapsed * 8)))}px`; });
}
async function refresh() { data = await api.call('snapshot'); render(); }
document.addEventListener('click', async event => {
  const target = event.target.closest('button');
  if (!target) return;
  if (target.id === 'edit-shortcut') { recordingShortcut = true; render(); return; }
  if (target.dataset.page) { page = target.dataset.page; render(); content.scrollTop = 0; }
  if (target.dataset.copy) { try { await api.call('copy', target.dataset.copy); toast('Transcript copied'); } catch (error) { toast(error.message); } }
  if (target.dataset.delete) await action('remove', target.dataset.delete);
  if (target.dataset.action) {
    const name = target.dataset.action;
    await action(name === 'record' ? 'toggle' : name);
    if (name === 'copy-command') toast('Shortcut command copied');
  }
});
document.addEventListener('input', event => {
  if (event.target.id === 'search') {
    query = event.target.value;
    const matches = data.entries.filter(entry => entry.text.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
    document.getElementById('history-list').innerHTML = matches.length ? matches.map(entryCard).join('') : empty('No matching transcripts', 'Try another word or phrase.');
  }
});
document.addEventListener('change', event => {
  if (event.target.id === 'shortcut-mode') {
    if (event.target.value === 'custom') { recordingShortcut = true; render(); }
    else { recordingShortcut = false; void action('settings', { shortcut: { mode: event.target.value } }); }
  }
  if (event.target.id === 'recorder-buttons') void action('settings', { finishOnLeft: event.target.value === 'left' });
  if (event.target.id === 'speech-model') void action('settings', event.target.value === 'parakeet-v3' ? { speechModel: 'parakeet-v3', backend: 'docker', language: 'auto' } : { speechModel: 'whisper-base' });
  if (event.target.id === 'backend') void action('settings', { backend: event.target.value });
  if (event.target.id === 'language') void action('settings', { language: event.target.value });
  if (event.target.id === 'copy-on-complete') void action('settings', { copyOnComplete: event.target.checked });
  if (event.target.id === 'auto-paste') void action('settings', { autoPaste: event.target.checked });
});
document.getElementById('record-button').addEventListener('click', () => action('toggle'));
document.getElementById('cancel').addEventListener('click', () => action('cancel'));
document.addEventListener('keydown', event => {
  if (recordingShortcut) {
    event.preventDefault(); event.stopPropagation();
    if (event.key === 'Escape') { recordingShortcut = false; render(); return; }
    if (event.repeat || ['Control', 'Alt', 'Meta', 'Shift'].includes(event.key)) return;
    const modifiers = [event.metaKey && 'Super', event.ctrlKey && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift'].filter(Boolean);
    const key = event.key === ' ' ? 'space' : /^F\d+$/.test(event.key) ? event.key : event.key.toLowerCase();
    recordingShortcut = false;
    void action('settings', { shortcut: { mode: 'custom', modifiers, key } });
    return;
  }
  if (event.key === 'Escape' && data.phase !== 'idle') void action('cancel');
});
for (let i = 0; i < 24; i++) document.getElementById('meter').appendChild(document.createElement('i'));
api.on('status', updateStatus);
api.on('refresh', () => { void refresh().catch(error => toast(error.message)); });
refresh().catch(error => { content.textContent = `Could not open VoxTux: ${error.message}`; });
})();
