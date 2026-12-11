// Bridges the Android app's Java/Kotlin interface (window.ExelixAndroid) into the same promise API
// the Windows app exposes as window.exelixNative.
if (window.ExelixAndroid && !window.exelixNative) {
  const pending = new Map(); let seq = 0;
  window.__exelixCb = (id, json) => {
    const p = pending.get(id); if (!p) return; pending.delete(id);
    try { const r = JSON.parse(json); r && r.error ? p.reject(new Error(r.error)) : p.resolve(r ? r.result : null); } catch (e) { p.reject(e); }
  };
  const call = (method, args = {}) => new Promise((resolve, reject) => {
    const id = ++seq; pending.set(id, { resolve, reject });
    window.ExelixAndroid.call(id, method, JSON.stringify(args));
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error(method + ' timed out')); } }, method === 'recordTap' ? 35000 : 30000);
  });
  window.exelixNative = {
    platform: 'android',
    http: (method, url, headers, body) => call('http', { method, url, headers, body }),
    status: () => call('status'),
    openAccessibilitySettings: () => call('openAccessibilitySettings'),
    openBinance: () => call('openBinance'),
    ensureBinanceForeground: () => call('ensureBinanceForeground'),
    tap: (x, y) => call('tap', { x, y }),
    tapNode: (text, viewId) => call('tapNode', { text, viewId }),
    tapText: text => call('tapNode', { text, viewId: '' }),
    typeText: text => call('typeText', { text }),
    readScreen: () => call('readScreen'),
    recordTap: () => call('recordTap'),
    setOverlay: text => call('setOverlay', { text }),
    keepAwake: on => call('keepAwake', { on }),
  };
}
