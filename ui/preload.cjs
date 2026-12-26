const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('anomalyhunt', {
  send: (command) => ipcRenderer.send('command', command),
  onState: (f) => { ipcRenderer.on('state', (_e, s) => f(s)); ipcRenderer.send('loaded'); },
});
