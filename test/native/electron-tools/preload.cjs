const { contextBridge, ipcRenderer, webUtils } = require('electron');
contextBridge.exposeInMainWorld('api', { call: (name, x) => ipcRenderer.invoke(name, x), pathOf: (f) => webUtils.getPathForFile(f) });
