const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('memo', {
  notes: () => ipcRenderer.invoke('notes'), add: (t) => ipcRenderer.invoke('add', t), remove: (t) => ipcRenderer.invoke('remove', t), settings: () => ipcRenderer.invoke('settings'), close: () => ipcRenderer.invoke('close'),
  onNotes: (f) => ipcRenderer.on('notes', (_e, n) => f(n)), onFocus: (f) => ipcRenderer.on('focus', () => f()),
});
