const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('popchat', {
  get: () => ipcRenderer.invoke('get-config'),
  save: cfg => ipcRenderer.invoke('save-config', cfg),
});
