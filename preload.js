// The safe bridge between the window and main.js.
// The window can only use the functions listed here.
const { contextBridge, ipcRenderer } = require('electron');

const listen = (channel) => (callback) => ipcRenderer.on(channel, (event, payload) => callback(payload));

contextBridge.exposeInMainWorld('api', {
  getState: () => ipcRenderer.invoke('state:get'),
  login: (email, password) => ipcRenderer.invoke('auth:login', email, password),
  logout: () => ipcRenderer.invoke('auth:logout'),
  importLink: (url) => ipcRenderer.invoke('import', url),
  sync: () => ipcRenderer.invoke('sync'),
  openLibrary: () => ipcRenderer.invoke('library:open'),

  onLog: listen('log'),
  onImportProgress: listen('import-progress'),
  onSyncStatus: listen('sync-status'),
});
