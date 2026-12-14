const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  isElectron: true,
  saveKdbxFile: (payload) => ipcRenderer.invoke('save-kdbx-file', payload),
  focusWindow: () => ipcRenderer.send('focus-window'),
  selectDirectory: () => ipcRenderer.invoke('select-directory'),
  getAlwaysOnTop: () => ipcRenderer.invoke('get-always-on-top'),
  toggleAlwaysOnTop: () => ipcRenderer.invoke('toggle-always-on-top'),
  loadFtpProfiles: () => ipcRenderer.invoke('ftp-profiles-load'),
  saveFtpProfiles: (profiles) => ipcRenderer.invoke('ftp-profiles-save', profiles),
  onAlwaysOnTopChanged: (callback) => {
    const handler = (_event, isOnTop) => callback(Boolean(isOnTop));
    ipcRenderer.on('always-on-top-changed', handler);
    return () => ipcRenderer.removeListener('always-on-top-changed', handler);
  },
});
