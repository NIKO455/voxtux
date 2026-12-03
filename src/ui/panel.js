const bars = document.getElementById('bars');
for (let index = 0; index < 10; index++) bars.appendChild(document.createElement('i'));
function update(state) {
  document.body.dataset.phase = state.phase;
  const label = document.getElementById('label');
  const fallback = ({ starting: 'Opening microphone…', recording: state.previewUnavailable ? 'Listening · preview unavailable' : 'Listening…', stopping: 'Finishing recording…', transcribing: 'Transcribing…', error: state.message || 'Recording stopped', idle: state.message || 'Ready' })[state.phase];
  const text = state.phase !== 'error' && state.partialText ? state.partialText : fallback;
  if (label.textContent !== text) {
    label.textContent = text;
    label.classList.toggle('overflowing', label.scrollWidth > label.clientWidth);
    label.scrollLeft = label.scrollWidth;
  }
  label.title = state.phase === 'error' ? state.message : [text, state.message].filter(Boolean).join('\n');
  document.getElementById('time').textContent = `${Math.floor(state.elapsed / 60)}:${String(Math.floor(state.elapsed % 60)).padStart(2, '0')}`;
  const stop = document.getElementById('stop');
  stop.disabled = ['starting', 'stopping', 'transcribing'].includes(state.phase);
  const action = ({ idle: 'Finished', starting: 'Opening microphone', recording: 'Finish and insert', stopping: 'Finishing recording', transcribing: 'Transcribing recording', error: 'Recording stopped' })[state.phase];
  stop.setAttribute('aria-label', action); stop.title = action;
  const cancel = document.getElementById('cancel');
  const cancelAction = ['idle', 'error'].includes(state.phase) ? 'Dismiss recorder' : 'Cancel recording';
  cancel.setAttribute('aria-label', cancelAction); cancel.title = cancelAction;
  Array.from(bars.children).forEach((bar, i) => { bar.style.height = `${3 + state.level * (6 + 9 * Math.abs(Math.sin(i * 1.7 + state.elapsed * 8)))}px`; });
  window.panelState = state;
}
window.voxtux.on('status', update);
window.voxtux.call('snapshot').then(update);
async function controls() {
  const { settings } = await window.voxtux.call('snapshot');
  document.getElementById('stop').style.order = settings.finishOnLeft ? '-1' : '5';
  document.getElementById('cancel').style.order = settings.finishOnLeft ? '5' : '-1';
}
window.voxtux.on('refresh', () => void controls());
void controls();
document.getElementById('stop').addEventListener('click', () => window.voxtux.call('finish'));
document.getElementById('cancel').addEventListener('click', () => window.voxtux.call('cancel'));
