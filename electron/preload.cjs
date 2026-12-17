/** OWNER: packaging. Exposes the small desktop bridge the client menu uses (`window.saltwake`). */
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const info = ipcRenderer.sendSync('saltwake:info') || { version: '0.0.0', platform: 'unknown' };

contextBridge.exposeInMainWorld('saltwake', {
  /** Start (or reuse) the bundled game server on this machine. Resolves once it accepts connections. */
  hostServer: (port) => ipcRenderer.invoke('saltwake:hostServer', port),
  stopServer: () => ipcRenderer.invoke('saltwake:stopServer'),
  quit: () => ipcRenderer.send('saltwake:quit'),
  version: info.version,
  platform: info.platform,
});
