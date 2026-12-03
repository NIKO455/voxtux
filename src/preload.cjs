const { contextBridge, ipcRenderer } = require('electron');
const channels = new Set(['snapshot', 'toggle', 'finish', 'cancel', 'show-main', 'settings', 'copy', 'copy-command', 'remove', 'export', 'import', 'data-folder', 'microphone', 'quit']);
contextBridge.exposeInMainWorld('voxtux', {
  call: async (channel, value) => {
    if (!channels.has(channel)) throw new Error('Unknown action');
    const response = await ipcRenderer.invoke(channel, value);
    if (!response.ok) throw new Error(response.error);
    return response.data;
  },
  on: (channel, listener) => {
    if (!['status', 'refresh'].includes(channel)) throw new Error('Unknown event');
    const handler = (_event, value) => listener(value);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  }
});
