// Bundled to dist/preload.cjs. Loads the SmartSpectra preload bridge and adds a
// small, explicit API for the Thump renderer. No Node access leaks through.
require('@smartspectra/node-sdk/preload');
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('thump', {
  config: () => ipcRenderer.invoke('thump:config'),
  apiKey: () => ipcRenderer.invoke('thump:key'),
  saveKey: (key) => ipcRenderer.invoke('thump:saveKey', key),
  forgetKey: () => ipcRenderer.invoke('thump:forgetKey'),
  setTelemetry: (on) => ipcRenderer.invoke('thump:setTelemetry', on),
  copy: (text) => ipcRenderer.invoke('thump:copy', text),
  open: (url) => ipcRenderer.invoke('thump:open', url),
});
