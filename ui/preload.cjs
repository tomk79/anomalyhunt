const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('anomalyhunt', {
  send: (command) => ipcRenderer.send('command', command),
  onState: (f) => { ipcRenderer.on('state', (_e, s, key) => f(s, key)); ipcRenderer.send('loaded'); },
  onPlayKey: (f) => { ipcRenderer.on('playKey', () => f()); },
});
