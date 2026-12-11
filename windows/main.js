// Exelix AI v2 - Windows shell (Electron). Gives the shared app: HTTP without CORS limits,
// mouse clicks and typing (via a small PowerShell helper), screen capture and on-device text recognition.
const { app, BrowserWindow, ipcMain, desktopCapturer, screen, session, shell } = require('electron');
const path = require('path');
const { spawn } = require('child_process');

let win, ps, psQueue = [], psBuf = '', psReady;

function startInput() {
  const script = path.join(__dirname, 'native', 'input-server.ps1').replace('app.asar', 'app.asar.unpacked');
  ps = spawn('powershell.exe', ['-NoProfile', '-NoLogo', '-ExecutionPolicy', 'Bypass', '-File', script], { windowsHide: true });
  psReady = new Promise(res => { psQueue.push({ resolve: res, reject: res }); });
  ps.stdout.on('data', d => {
    psBuf += d.toString();
    let i; while ((i = psBuf.indexOf('\n')) >= 0) {
      const line = psBuf.slice(0, i).trim(); psBuf = psBuf.slice(i + 1);
      const job = psQueue.shift(); if (!job) continue;
      line.startsWith('err') ? job.reject(new Error(line.slice(4))) : job.resolve(line);
    }
  });
  ps.stderr.on('data', d => console.error('input helper:', d.toString()));
  ps.on('exit', () => { psQueue.forEach(j => j.reject(new Error('Input helper stopped'))); psQueue = []; ps = null; });
}
async function input(cmd) {
  if (!ps) startInput();
  await psReady;
  return new Promise((resolve, reject) => { psQueue.push({ resolve, reject }); ps.stdin.write(cmd + '\n'); });
}

// ---- screen capture + OCR (primary display, physical pixels) ----
async function captureScreen() {
  const d = screen.getPrimaryDisplay();
  const size = { width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor) };
  const [src] = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
  return { img: src.thumbnail, scale: src.thumbnail.getSize().width / size.width, origin: { x: Math.round(d.bounds.x * d.scaleFactor), y: Math.round(d.bounds.y * d.scaleFactor) } };
}
let ocrWorker;
async function ocr(pngBuffer, rectangle) {
  if (!ocrWorker) {
    const { createWorker } = require('tesseract.js');
    ocrWorker = await createWorker('eng', 1, { cachePath: path.join(app.getPath('userData'), 'ocr') });
  }
  const { data } = await ocrWorker.recognize(pngBuffer, rectangle ? { rectangle } : {}, { text: true, blocks: true });
  return data;
}
function ocrItems(data, scale, origin) {
  const items = [];
  for (const b of data.blocks || []) for (const p of b.paragraphs || []) for (const l of p.lines || []) {
    const add = (t, bb, conf) => { if (!t.trim() || conf < 40) return; items.push({ text: t.trim(), x: origin.x + (bb.x0 + bb.x1) / 2 / scale, y: origin.y + (bb.y0 + bb.y1) / 2 / scale, w: (bb.x1 - bb.x0) / scale, h: (bb.y1 - bb.y0) / scale }); };
    add(l.text, l.bbox, l.confidence);
    if ((l.words || []).length > 1) for (const w of l.words) add(w.text, w.bbox, w.confidence);
  }
  return items;
}
async function hideWhile(fn) {
  const wasVisible = win.isVisible() && !win.isMinimized();
  if (wasVisible) { win.minimize(); await new Promise(r => setTimeout(r, 450)); }
  try { return await fn(); } finally { if (wasVisible) win.restore(); }
}
async function readScreen() {
  return hideWhile(async () => { const s = await captureScreen(); return ocrItems(await ocr(s.img.toPNG()), s.scale, s.origin); });
}
function norm(s) { return s.toLowerCase().replace(/[^a-z0-9/%.]/g, ''); }
async function tapText(text) {
  const items = await readScreenNoHide();
  const want = norm(text);
  const hit = items.find(i => norm(i.text) === want) || items.find(i => norm(i.text).includes(want));
  if (!hit) return false;
  await input(`click ${Math.round(hit.x)} ${Math.round(hit.y)}`); return true;
}
async function readScreenNoHide() { const s = await captureScreen(); return ocrItems(await ocr(s.img.toPNG()), s.scale, s.origin); }

function ipc() {
  const h = (name, fn) => ipcMain.handle(name, async (_e, ...a) => fn(...a));
  h('http', async (method, url, headers, body) => {
    const allowed = /^https:\/\/(fapi|demo-fapi)\.binance\.com\//.test(url);
    if (!allowed) throw new Error('Blocked URL');
    const r = await fetch(url, { method, headers, body: body || undefined });
    return { status: r.status, body: await r.text() };
  });
  h('tap', (x, y) => input(`click ${Math.round(x)} ${Math.round(y)}`));
  h('typeText', t => input('type ' + Buffer.from(String(t), 'utf8').toString('base64')));
  h('key', k => input('key ' + k));
  h('ensureBinanceForeground', async () => { const r = await input('activate Binance'); return r === 'ok'; });
  h('recordTap', () => hideWhile(async () => {
    await new Promise(r => setTimeout(r, 4000));
    const [x, y] = (await input('pos')).split(' ').map(Number);
    // Try to read the label under the cursor.
    let text = '';
    try { const items = await readScreenNoHide(); const near = items.filter(i => Math.abs(i.x - x) < Math.max(40, i.w / 2 + 8) && Math.abs(i.y - y) < Math.max(14, i.h / 2 + 6)); near.sort((a, b) => a.text.length - b.text.length); text = near[0]?.text || ''; } catch {}
    return { x, y, text };
  }));
  h('readScreen', () => readScreen());
  h('tapText', t => tapText(t));
  h('tapNode', t => t ? tapText(t) : false);
  h('ocrRegion', async (x, y, w, hgt) => {
    const s = await captureScreen();
    const rect = { left: Math.round((x - s.origin.x) * s.scale), top: Math.round((y - s.origin.y) * s.scale), width: Math.round(w * s.scale), height: Math.round(hgt * s.scale) };
    return (await ocr(s.img.toPNG(), rect)).text;
  });
  h('status', () => ({ platform: 'windows', service: true }));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1400, height: 900, backgroundColor: '#0b0e11', title: 'Exelix AI v2', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  win.loadFile(path.join(__dirname, 'www', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
}

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(perm === 'notifications'));
  ipc(); startInput(); createWindow();
});
app.on('window-all-closed', () => { ps?.kill(); ocrWorker?.terminate(); app.quit(); });
