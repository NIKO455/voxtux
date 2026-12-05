(() => {
  const pending = new Map(), listeners = new Map();
  const actions = new Set(['snapshot', 'toggle', 'finish', 'cancel', 'show-main', 'settings', 'copy', 'copy-command', 'remove', 'export', 'import', 'data-folder', 'microphone', 'quit']);
  let sequence = 0;
  Object.defineProperty(window, 'voxtux', { value: Object.freeze({
    call(action, value) {
      if (!actions.has(action)) return Promise.reject(new Error('Unknown action'));
      return new Promise((resolve, reject) => {
        const id = ++sequence;
        pending.set(id, { resolve, reject });
        window.webkit.messageHandlers.voxtux.postMessage(JSON.stringify({ id, action, value }));
      });
    },
    on(event, listener) {
      if (!['status', 'refresh'].includes(event)) throw new Error('Unknown event');
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(listener);
      return () => listeners.get(event)?.delete(listener);
    }
  }) });
  window.__voxtuxReply = (id, response) => {
    const waiter = pending.get(id); if (!waiter) return;
    pending.delete(id);
    if (response.ok) waiter.resolve(response.data); else waiter.reject(new Error(response.error));
  };
  window.__voxtuxEvent = (event, value) => {
    for (const listener of listeners.get(event) || []) listener(value);
  };
})();
