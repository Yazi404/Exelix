const { contextBridge, ipcRenderer } = require('electron');
const call = (n, ...a) => ipcRenderer.invoke(n, ...a);
contextBridge.exposeInMainWorld('exelixNative', {
  platform: 'windows',
  http: (method, url, headers, body) => call('http', method, url, headers, body),
  tap: (x, y) => call('tap', x, y),
  typeText: t => call('typeText', t),
  key: k => call('key', k),
  ensureBinanceForeground: () => call('ensureBinanceForeground'),
  recordTap: () => call('recordTap'),
  readScreen: () => call('readScreen'),
  tapText: t => call('tapText', t),
  ocrRegion: (x, y, w, h) => call('ocrRegion', x, y, w, h),
  status: () => call('status'),
});
