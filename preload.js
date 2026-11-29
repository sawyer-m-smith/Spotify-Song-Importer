const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  importLink: (url) => ipcRenderer.invoke('import-link', url),
    login: (email, password) => ipcRenderer.invoke('login', email, password),
    sync: () => ipcRenderer.invoke('sync'),
});