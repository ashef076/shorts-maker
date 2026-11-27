const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('api', {
  pickVideo: () => ipcRenderer.invoke('pickVideo'),
  pickDir: () => ipcRenderer.invoke('pickDir'),
  setup: (model) => ipcRenderer.invoke('setup', model),
  transcribe: (o) => ipcRenderer.invoke('transcribe', o),
  exportClips: (o) => ipcRenderer.invoke('exportClips', o),
  suggest: (words, opt) => ipcRenderer.invoke('suggest', words, opt),
  openPath: (p) => ipcRenderer.invoke('openPath', p),
  loadState: () => ipcRenderer.invoke('loadState'),
  saveState: (s) => ipcRenderer.invoke('saveState', s),
  cancel: () => ipcRenderer.invoke('cancel'),
  on: (ch, fn) => ipcRenderer.on(ch, (_e, d) => fn(d)),
});
