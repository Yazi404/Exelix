import './native-android.js';
import { vault, store } from './core/vault.js';
import { Engine, fmt, modeName, DEFAULT_LIMITS } from './core/engine.js';
import { Chat, HELP } from './core/chat.js';
import { INTERVALS } from './core/rules.js';
import { KB } from './core/knowledge.js';
import { calculate } from './core/calc.js';
import { ELEMENTS, screenMap } from './core/screen.js';
import { ema } from './core/indicators.js';
import { matchLive, patternLine, HORIZON } from './core/patterns.js';
import { pub } from './core/binance.js';

const $ = id => document.getElementById(id);
const native = globalThis.exelixNative || null;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const md = s => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|\s)_(.+?)_(?=\s|$)/g, '$1<i>$2</i>');
let engine, chat;

// ---------------- Lock ----------------
function setupLock() {
  const first = !vault.hasPassword();
  $('lockMsg').textContent = first ? 'Create a password to protect Exelix (8+ characters). It also encrypts your API keys.' : 'Enter your password';
  $('lockPw2').classList.toggle('hidden', !first);
  $('lockBtn').textContent = first ? 'Create password' : 'Unlock';
  const go = async () => {
    $('lockErr').textContent = '';
    const pw = $('lockPw').value;
    try {
      if (first) {
        if (pw !== $('lockPw2').value) throw new Error('Passwords do not match.');
        await vault.setPassword(pw);
      } else {
        const fails = store.get('pwFails', 0);
        if (fails >= 5 && Date.now() - store.get('pwLastFail', 0) < 60000) throw new Error('Too many tries. Wait a minute.');
        if (!(await vault.unlock(pw))) { store.set('pwLastFail', Date.now()); throw new Error('Wrong password.'); }
      }
      $('lockPw').value = $('lockPw2').value = '';
      $('lock').classList.add('hidden');
      boot();
    } catch (e) { $('lockErr').textContent = e.message; }
  };
  $('lockBtn').onclick = go;
  $('lockPw').onkeydown = $('lockPw2').onkeydown = e => { if (e.key === 'Enter') go(); };
  $('lockPw').focus();
}

// Locking hides the app behind the password. The bot keeps running underneath, so rules and stops still work.
function lockNow() {
  $('lock').classList.remove('hidden'); $('lockMsg').textContent = 'Locked. The bot keeps running. Enter your password.';
  $('lockPw2').classList.add('hidden'); $('lockBtn').textContent = 'Unlock'; $('lockErr').textContent = '';
  $('lockBtn').onclick = relock; $('lockPw').onkeydown = e => { if (e.key === 'Enter') relock(); }; $('lockPw').focus();
}
async function relock() {
  if (store.get('pwFails', 0) >= 5 && Date.now() - store.get('pwLastFail', 0) < 60000) { $('lockErr').textContent = 'Too many tries. Wait a minute.'; return; }
  if (await vault.verify($('lockPw').value)) { store.set('pwFails', 0); $('lockPw').value = ''; $('lock').classList.add('hidden'); resetIdle(); }
  else { store.set('pwFails', store.get('pwFails', 0) + 1); store.set('pwLastFail', Date.now()); $('lockErr').textContent = 'Wrong password.'; }
}
let idleTimer;
function resetIdle() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(lockNow, store.get('autoLockMin', 15) * 60000);
}

function askPassword(msg) {
  return new Promise(res => {
    $('pwAskMsg').textContent = msg; $('pwAskIn').value = ''; $('pwAsk').classList.remove('hidden'); $('pwAskIn').focus();
    const done = async ok => { $('pwAsk').classList.add('hidden'); res(ok ? !!(await vault.verify($('pwAskIn').value)) : false); };
    $('pwAskOk').onclick = () => done(true); $('pwAskNo').onclick = () => done(false);
    $('pwAskIn').onkeydown = e => { if (e.key === 'Enter') done(true); };
  });
}

// ---------------- Boot ----------------
let booted = false;
async function boot() {
  if (booted) return; booted = true;
  ['click', 'keydown', 'touchstart'].forEach(ev => document.addEventListener(ev, resetIdle, { passive: true })); resetIdle();
  engine = new Engine(native);
  chat = new Chat(engine, { bot: botMsg, openCalc, askPassword });
  INTERVALS.forEach(iv => $('ivl').add(new Option(iv, iv)));
  const last = store.get('view', { symbol: 'BTCUSDT', interval: '1m' });
  $('sym').value = last.symbol; $('ivl').value = last.interval;
  $('mode').value = engine.mode;

  engine.on((t, d) => {
    if (t === 'log') logLine(d);
    if (t === 'positions') renderPositions();
    if (t === 'rules') renderRules();
    if (t === 'running') renderRun();
    if (t === 'mode') { $('mode').value = d; renderScreenStatus(); }
    if (t === 'trade') { renderHistory(); renderScalp(); }
    if (t === 'scalper') renderScalp();
    if (t === 'ask') { chat.pendingAction = { kind: 'order', o: d.order }; botMsg(`🔔 ${d.text}\nReply **yes** to place it.`, { confirm: true }); notify(d.text); }
    if (t === 'suggestImprove') botMsg(`Rule **${d.id}** has ${d.stats.trades} closed trades (${d.stats.wins} wins, ${d.stats.pnl.toFixed(2)} USDT). Type **improve rule ${d.id}** and I'll look for a better version that still passes the 77% rule.`);
    if (t === 'log' && ['filled', 'closed', 'blocked', 'error'].includes(d.kind)) { botMsg(({ blocked: '🛑 ', error: '⚠️ ', filled: '✅ ', closed: '✅ ' })[d.kind] + d.msg); notify(d.msg); }
  });
  engine.market.on((t) => {
    if (t === 'kline' || t === 'load' || t === 'mark') scheduleChart();
    if (t === 'trade' || t === 'depth') scheduleFlow();
    if (t === 'status') $('chartInfo').dataset.status = engine.market.status;
  });

  wireUI();
  if (innerWidth <= 900) document.querySelector('[data-tab=home]').click();
  botMsg('Welcome to **Exelix AI v2**. I only trade the way you tell me. Every order passes your limits first.\nTry: **long btc 10x $10 sl 1%**, **scalper on**, or tap **Help**.');
  loadPatterns();
  try { await engine.start(last.symbol, last.interval); }
  catch (e) { botMsg('⚠️ Could not reach Binance: ' + e.message + '. Check your internet connection, or whether Binance is available in your region.'); }
  $('mode').value = engine.mode;
  renderAll();
  setInterval(() => { renderPositions(); pushOverlay(); if ($('tab-scalp').classList.contains('on')) renderScalp(); }, 1000);
  setInterval(screenCrossCheck, 5000);
  setInterval(() => { if ($('tab-flow').classList.contains('on')) renderPatNow(); }, 5000);
}

// ---------------- Patterns ----------------
// The library is a folder in the app: www/patterns/index.json plus one file per timeframe (1m.json, 5m.json, 15m.json).
const PAT_TFS = ['1m', '5m', '15m'];
async function loadPatterns() {
  // Loaded as JS modules (patterns/*.js): fetch() of the app's own files is blocked by the page's CSP
  // on Android and by file:// on Windows, while module imports work on both.
  engine.patterns = {}; engine.patternError = null;
  try {
    const idx = (await import('./patterns/index.js')).default;
    engine.patternIndex = idx;
    for (const t of idx.timeframes || []) {
      try { engine.patterns[t.tf] = (await import('./patterns/' + t.file.replace(/\.json$/, '.js'))).default; }
      catch (e) { engine.patternError = `${t.tf}: ${e.message || e}`; }
    }
  } catch (e) { engine.patternIndex = null; engine.patternError = String(e.message || e); }
  if (engine.patternError) console.warn('Pattern library:', engine.patternError);
}
function patMissingNote() {
  return engine.patternError
    ? `The pattern library is in this build but could not be loaded (${esc(engine.patternError)}).`
    : engine.patternIndex ? 'The pattern library is loading…' : 'The pattern library is not in this build yet. It arrives with the next update.';
}
const patCache = {};   // symbol|tf -> {at, candles}
async function candlesFor(symbol, tf) {
  const m = engine.market;
  if (m.symbol === symbol && m.interval === tf && m.candles.length) return m.candles;
  const f = engine.feedFor?.(symbol, tf); if (f?.candles?.length) return f.candles;
  const k = symbol + '|' + tf, c = patCache[k];
  if (c && Date.now() - c.at < 20000) return c.candles;
  const candles = await pub.klines(symbol, tf, 200); candles.at(-1).closed = false;
  patCache[k] = { at: Date.now(), candles }; return candles;
}
async function renderPatNow() {
  const el = $('patNow'), sym = engine.market.symbol;
  if (!Object.keys(engine.patterns || {}).length) { el.innerHTML = `<h4>🧩 Patterns now</h4><div class="note">${patMissingNote()}</div>`; return; }
  const rows = [];
  for (const tf of PAT_TFS) {
    const lib = engine.patterns[tf]; if (!lib) continue;
    try {
      const live = matchLive(await candlesFor(sym, tf), lib);
      for (const p of [...live.complete, ...live.forming]) rows.push(`<div class="pat ${p.side === 'long' ? 'green' : 'red'}">${p.side === 'long' ? '▲' : '▼'} ${esc(patternLine(p, tf))}</div>`);
    } catch {}
  }
  el.innerHTML = `<h4>🧩 Patterns now · ${esc(sym)}</h4>` + (rows.join('') || '<div class="note">No known pattern on 1m, 5m or 15m right now.</div>');
}
function renderPatLib() {
  const idx = engine.patternIndex, libs = engine.patterns || {};
  if (!idx || !Object.keys(libs).length) { $('patLib').innerHTML = `<div class="note">${patMissingNote()}</div>`; return; }
  $('patLib').innerHTML = `<p class="note">Built ${new Date(idx.built).toLocaleDateString()} from ${idx.years} years of Binance futures candles. Each pattern below went the same way before ${esc(Object.values(libs)[0].testFrom)} AND in the year after it, which it was not learned from. "Win" means the price was higher (▲) or lower (▼) ${HORIZON} candles later.</p>` +
    PAT_TFS.filter(tf => libs[tf]).map(tf => {
      const L = libs[tf];
      const fam = f => L.patterns.filter(p => p.family === f);
      const item = p => `<details class="patitem"><summary><b class="${p.side === 'long' ? 'green' : 'red'}">${p.side === 'long' ? '▲' : '▼'} ${p.winRecent}%</b> ${esc(p.tokens)}</summary>
        <div>${esc(p.name)}</div><div class="note">${p.cases.toLocaleString()} cases (${p.casesRecent.toLocaleString()} in the latest year) · older years ${p.winOld}% · usual move ${p.avgMoveAtr}× a normal candle · best moment ${p.bestMoveAtr}×</div>
        <div class="note">By UTC time: ${p.sessions.map(s => `${s.utc} ${s.win ?? '–'}%`).join(' · ')}</div></details>`;
      return `<details class="folder"><summary>📁 ${tf} · ${L.patterns.length} patterns · ${L.symbols.length} coins</summary>
        <details class="folder"><summary>📁 3-candle details (${fam('detail').length})</summary>${fam('detail').map(item).join('')}</details>
        <details class="folder"><summary>📁 5-candle shapes (${fam('shape').length})</summary>${fam('shape').map(item).join('')}</details></details>`;
    }).join('') +
    `<details class="folder"><summary>ℹ️ How to read the codes</summary><div class="note">G = green, R = red, D = doji (almost no body). 1/2/3 = small/medium/big body compared to the coin's normal candle. ^ = long top wick (sellers pushed it down), v = long bottom wick (buyers pushed it up). + = high volume mostly buyers, - = high volume mostly sellers, ! = high volume, balanced.</div></details>`;
}

function renderAll() { renderScalp(); renderRun(); renderRules(); renderHistory(); renderKB(); renderSettings(); renderScreen(); renderPositions(); scheduleChart(); }

function notify(text) {
  try { if ('Notification' in window && Notification.permission === 'granted' && document.hidden) new Notification('Exelix', { body: text }); } catch {}
}
function pushOverlay() {
  if (!native?.setOverlay) return;
  const p = engine.positions; const s = engine.running ? 'BOT ON' : 'BOT OFF';
  const t = p.length ? p.map(x => `${x.side === 'long' ? 'L' : 'S'} ${x.symbol.replace('USDT', '')} ${x.pnl >= 0 ? '+' : ''}${x.pnl.toFixed(2)}`).join(' | ') : 'no positions';
  native.setOverlay(`Exelix ${s} · ${t}`).catch(() => {});
}

// ---------------- Wiring ----------------
function wireUI() {
  const show = name => {
    document.body.classList.toggle('view-home', name === 'home');
    const navName = ['rules', 'history', 'screen', 'learn', 'settings', 'patterns'].includes(name) ? 'more' : name;
    document.querySelectorAll('#tabs button').forEach(x => x.classList.toggle('on', x.dataset.tab === navName));
    if (name !== 'home') document.querySelectorAll('.tab').forEach(x => x.classList.toggle('on', x.id === 'tab-' + name));
    if (name === 'flow') { scheduleFlow(); renderPatNow(); }
    if (name === 'patterns') renderPatLib();
    if (name === 'home') scheduleChart();
    if (name === 'scalp') renderScalp();
    window.scrollTo(0, 0);
  };
  document.querySelectorAll('#tabs button').forEach(b => b.onclick = () => show(b.dataset.tab));
  document.querySelectorAll('[data-go]').forEach(b => b.onclick = () => show(b.dataset.go));
  document.querySelectorAll('#chips [data-say]').forEach(b => b.onclick = () => { meMsg(b.dataset.say); chat.handle(b.dataset.say); });
  const loadView = async () => {
    const s = $('sym').value.trim().toUpperCase().replace(/[^A-Z0-9]/g, ''); const symbol = s.endsWith('USDT') ? s : s + 'USDT';
    $('sym').value = symbol;
    try { await engine.market.load(symbol, $('ivl').value); store.set('view', { symbol, interval: $('ivl').value }); }
    catch (e) { botMsg('⚠️ ' + symbol + ': ' + e.message); }
  };
  $('sym').onchange = loadView; $('ivl').onchange = loadView;
  $('chatForm').onsubmit = e => { e.preventDefault(); const t = $('chatIn').value.trim(); if (!t) return; $('chatIn').value = ''; meMsg(t); chat.handle(t); };
  $('runBtn').onclick = () => chat.handle(engine.running ? 'pause' : 'resume');
  $('calcBtn').onclick = openCalc; $('calcClose').onclick = () => $('calc').classList.add('hidden');
  $('lockNow').onclick = lockNow;
  $('mode').onchange = async () => {
    const m = $('mode').value;
    if ((m === 'api' || m === 'screen') && !(await askPassword(`Enter your password to switch to ${modeName(m)}`))) { $('mode').value = engine.mode; return; }
    try { await engine.setMode(m); botMsg(`Mode: **${modeName(m)}**.` + (m === 'screen' ? ' Make sure every button on the Screen tab is taught, and keep Binance open on the coin you trade.' : '')); }
    catch (e) { botMsg('⚠️ ' + e.message); $('mode').value = engine.mode; }
  };
  ['cSide', 'cLev', 'cEntry', 'cExit', 'cMargin', 'cBal', 'cMmr', 'cFee'].forEach(id => $(id).oninput = renderCalc);
  $('calcUse').onclick = () => { $('chatIn').value = `${$('cSide').value} ${engine.market.symbol.replace('USDT', '').toLowerCase()} ${$('cLev').value}x $${$('cMargin').value} sl ${(+calcLast.safeStop).toPrecision(6)}`; $('calc').classList.add('hidden'); document.querySelector('[data-tab=chat]').click(); $('chatIn').focus(); };
  if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
  wireSettings(); wireScreen(); wireScalp();
  window.addEventListener('resize', scheduleChart);
  $('chart').addEventListener('wheel', e => { e.preventDefault(); chartBars = Math.max(30, Math.min(400, chartBars + Math.sign(e.deltaY) * 10)); scheduleChart(); }, { passive: false });
}

// ---------------- Chat UI ----------------
function meMsg(t) { const d = document.createElement('div'); d.className = 'msg me'; d.textContent = t; $('msgs').append(d); d.scrollIntoView(); }
function botMsg(t, opts = {}) {
  const d = document.createElement('div'); d.className = 'msg bot'; d.innerHTML = md(t);
  if (opts.confirm) {
    const a = document.createElement('div'); a.className = 'acts';
    const y = document.createElement('button'); y.className = 'primary'; y.textContent = 'Yes';
    const n = document.createElement('button'); n.textContent = 'No';
    y.onclick = () => { a.remove(); meMsg('yes'); chat.handle('yes'); }; n.onclick = () => { a.remove(); meMsg('no'); chat.handle('no'); };
    a.append(y, n); d.append(a);
  }
  $('msgs').append(d); d.scrollIntoView();
}
function logLine(d) {
  const el = document.createElement('div'); el.textContent = `${new Date(d.t).toLocaleTimeString()} [${d.kind}] ${d.msg}`;
  $('logs').prepend(el); while ($('logs').children.length > 200) $('logs').lastChild.remove();
}
function renderRun() { $('runBtn').textContent = engine.running ? 'Bot running' : 'Bot paused'; $('runBtn').classList.toggle('on', engine.running); }

// ---------------- Chart ----------------
let chartBars = innerWidth < 500 ? 50 : innerWidth < 900 ? 80 : 120, chartQueued = false;
function scheduleChart() { if (chartQueued) return; chartQueued = true; requestAnimationFrame(() => { chartQueued = false; drawChart(); }); }
function drawChart() {
  const m = engine.market, cv = $('chart'), ctx = cv.getContext('2d');
  const dpr = devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
  if (cv.width !== W * dpr || cv.height !== H * dpr) { cv.width = W * dpr; cv.height = H * dpr; }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
  if (!m.candles.length) return;
  $('price').textContent = fmt(m.last); $('price').className = 'price ' + (m.candles.at(-1).c >= m.candles.at(-1).o ? 'green' : 'red');
  const all = m.candles, closes = all.map(c => c.c), e9 = ema(closes, 9), e21 = ema(closes, 21);
  const start = Math.max(0, all.length - chartBars), cs = all.slice(start);
  const axisW = W < 500 ? 58 : 70, volH = H * 0.16, top = 22, bottom = H - volH - 18;
  let hi = Math.max(...cs.map(c => c.h)), lo = Math.min(...cs.map(c => c.l));
  const pos = engine.positions.filter(p => p.symbol === m.symbol);
  const pad = (hi - lo) * 0.06 || hi * 0.001; hi += pad; lo -= pad;
  const y = v => top + (hi - v) / (hi - lo) * (bottom - top);
  const bw = (W - axisW) / cs.length, x = i => i * bw + bw / 2;
  // grid + axis
  ctx.font = '11px system-ui'; ctx.fillStyle = '#8a929c'; ctx.strokeStyle = '#1c2129'; ctx.lineWidth = 1;
  for (let k = 0; k <= 5; k++) { const v = lo + (hi - lo) * k / 5, yy = y(v); ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(W - axisW, yy); ctx.stroke(); ctx.fillText(fmt(v), W - axisW + 4, yy + 4); }
  // volume
  const vmax = Math.max(...cs.map(c => c.v));
  cs.forEach((c, i) => { const h = c.v / vmax * volH; ctx.fillStyle = c.c >= c.o ? 'rgba(14,203,129,.35)' : 'rgba(246,70,93,.35)'; ctx.fillRect(x(i) - bw * 0.35, H - 14 - h, bw * 0.7, h); });
  // candles
  cs.forEach((c, i) => {
    const col = c.c >= c.o ? '#0ecb81' : '#f6465d'; ctx.strokeStyle = ctx.fillStyle = col;
    ctx.beginPath(); ctx.moveTo(x(i), y(c.h)); ctx.lineTo(x(i), y(c.l)); ctx.stroke();
    const yo = y(c.o), yc = y(c.c); ctx.fillRect(x(i) - bw * 0.35, Math.min(yo, yc), Math.max(1, bw * 0.7), Math.max(1, Math.abs(yc - yo)));
  });
  // EMAs
  for (const [arr, col] of [[e9, '#f0b90b'], [e21, '#4c8dff']]) {
    ctx.strokeStyle = col; ctx.beginPath(); let st = false;
    cs.forEach((_, i) => { const v = arr[start + i]; if (isNaN(v)) return; st ? ctx.lineTo(x(i), y(v)) : ctx.moveTo(x(i), y(v)); st = true; }); ctx.stroke();
  }
  const hline = (v, col, label, dash = []) => { if (!v || v < lo || v > hi) return; ctx.setLineDash(dash); ctx.strokeStyle = col; ctx.beginPath(); ctx.moveTo(0, y(v)); ctx.lineTo(W - axisW, y(v)); ctx.stroke(); ctx.setLineDash([]); ctx.fillStyle = col; ctx.fillRect(W - axisW, y(v) - 8, axisW, 16); ctx.fillStyle = '#0b0e11'; ctx.fillText(label ? label : fmt(v), W - axisW + 3, y(v) + 4); };
  for (const p of pos) { hline(p.entry, p.side === 'long' ? '#0ecb81' : '#f6465d', (p.side === 'long' ? 'L ' : 'S ') + fmt(p.entry)); hline(p.tp, '#0ecb81', 'TP', [4, 4]); hline(p.sl, '#f6465d', 'SL', [4, 4]); hline(p.liq, '#b36bff', 'LIQ', [2, 3]); }
  hline(m.last, m.candles.at(-1).c >= m.candles.at(-1).o ? '#0ecb81' : '#f6465d');
  const f = m.flow(60);
  $('chartInfo').innerHTML = `${m.symbol} ${m.interval} · <span class="gold">EMA9</span> <span style="color:#4c8dff">EMA21</span> · buys ${f.buyPct.toFixed(0)}% · funding ${m.funding != null ? (m.funding * 100).toFixed(3) + '%' : '-'}`;
}

// ---------------- Order book & trades ----------------
let flowQueued = false;
function scheduleFlow() { if (flowQueued || !$('tab-flow').classList.contains('on')) return; flowQueued = true; setTimeout(() => { flowQueued = false; drawFlow(); }, 250); }
function drawFlow() {
  const m = engine.market, { bids, asks } = m.book, n = 12;
  const a = asks.slice(0, n).reverse(), b = bids.slice(0, n), mx = Math.max(...a.map(x => x[1]), ...b.map(x => x[1]), 1e-9);
  const row = (x, cls) => `<div class="lvl ${cls}"><i style="width:${(x[1] / mx * 100).toFixed(1)}%"></i><span>${fmt(x[0])}</span><span>${fmt(x[1])}</span></div>`;
  $('book').innerHTML = a.map(x => row(x, 'ask')).join('') + `<div class="mid">${fmt(m.last)}</div>` + b.map(x => row(x, 'bid')).join('');
  $('tape').innerHTML = m.trades.slice(-26).reverse().map(t => `<div class="lvl"><span class="${t.buyerMaker ? 'red' : 'green'}">${fmt(t.p)}</span><span>${fmt(t.q)}</span><span class="note">${new Date(t.t).toLocaleTimeString()}</span></div>`).join('');
  const f60 = m.flow(60), f300 = m.flow(300), im = m.imbalance(), w = m.walls(1);
  $('flowStats').innerHTML = [
    ['Buys 60s', f60.buyPct.toFixed(0) + '%', f60.buyPct >= 50 ? 'green' : 'red'], ['Delta 5m', (f300.delta / 1000).toFixed(1) + 'k', f300.delta >= 0 ? 'green' : 'red'],
    ['Bid/ask ±0.5%', im.ratio.toFixed(2), im.ratio >= 1 ? 'green' : 'red'], ['Spread', fmt(im.spread), ''],
    ['Bid wall', w.bids[0] ? fmt(w.bids[0][0]) : '-', 'green'], ['Ask wall', w.asks[0] ? fmt(w.asks[0][0]) : '-', 'red'],
    ['Trades 60s', f60.count, ''], ['Trend', (m.describe().split(': ')[1] || '-').split(',')[0], ''],
  ].map(([k, v, c]) => `<div><div class="k">${k}</div><div class="v ${c}">${v}</div></div>`).join('');
}

// ---------------- Positions ----------------
function renderPositions() {
  const ps = engine.positions;
  $('positions').innerHTML = ps.length ? '' : '<div class="note">No open positions.</div>';
  let sum = 0;
  for (const p of ps) {
    sum += p.pnl;
    const d = document.createElement('div'); d.className = 'pos';
    d.innerHTML = `<div><b class="${p.side === 'long' ? 'green' : 'red'}">${p.side.toUpperCase()} ${p.symbol}</b><span class="k">${p.leverage || '-'}x · ${fmt(p.qty)}</span></div>` +
      `<div><span class="k">Entry / Mark</span>${fmt(p.entry)} / ${fmt(p.mark)}</div>` +
      `<div><span class="k">PnL (ROE)</span><b class="${p.pnl >= 0 ? 'green' : 'red'}">${p.pnl >= 0 ? '+' : ''}${p.pnl.toFixed(2)} (${p.roe.toFixed(1)}%)</b></div>` +
      `<div><span class="k">Liq · TP · SL</span>${fmt(p.liq)} · ${fmt(p.tp)} · ${fmt(p.sl)}</div>`;
    const btn = document.createElement('button'); btn.className = 'danger'; btn.textContent = 'Close';
    btn.onclick = () => { meMsg(`close ${p.symbol}`); chat.handle(`close ${p.symbol.toLowerCase()}`); document.querySelector('[data-tab=chat]').click(); };
    d.append(btn); $('positions').append(d);
  }
  $('pnlSum').innerHTML = ps.length ? `<b class="${sum >= 0 ? 'green' : 'red'}">${sum >= 0 ? '+' : ''}${sum.toFixed(2)} USDT</b>` : `<span class="note">${modeName(engine.mode)}</span>`;
}

// ---------------- Rules ----------------
function renderRules() {
  const L = $('rulesList'); L.innerHTML = engine.rules.length ? '' : '<div class="note">No rules yet. Describe one in Chat, e.g. "when rsi below 30 on 5m long btc 10x $10 tp 1.5% sl 0.8%".</div>';
  for (const r of engine.rules) {
    const d = document.createElement('div'); d.innerHTML = md(chat.ruleLine(r));
    const a = document.createElement('div'); a.className = 'row';
    const b = (t, cmd, cls) => { const x = document.createElement('button'); x.textContent = t; if (cls) x.className = cls; x.onclick = () => { document.querySelector('[data-tab=chat]').click(); meMsg(cmd); chat.handle(cmd); }; a.append(x); };
    b(r.active ? 'Turn off' : 'Turn on', `${r.active ? 'disable' : 'enable'} rule ${r.id}`);
    b('Backtest', `backtest rule ${r.id}`); b('Improve', `improve rule ${r.id}`); b('Delete', `delete rule ${r.id}`, 'danger');
    d.append(a); L.append(d);
  }
}

// ---------------- History ----------------
function renderHistory() {
  const s = engine.stats();
  $('histStats').innerHTML = [['Trades', s.trades], ['Win rate', s.winRate.toFixed(0) + '%'], ['Net PnL', s.pnl.toFixed(2)], ['Today loss', engine.dailyLoss().toFixed(2)]]
    .map(([k, v]) => `<div><div class="k">${k} (${engine.mode})</div><div class="v">${v}</div></div>`).join('');
  $('hist').innerHTML = engine.history.filter(h => h.kind === 'close').slice(-60).reverse().map(h =>
    `<div>${new Date(h.t).toLocaleString()} · <b class="${h.side === 'long' ? 'green' : 'red'}">${h.side.toUpperCase()} ${h.symbol}</b> · ${fmt(h.entry)} → ${fmt(h.exit)} · <b class="${h.net >= 0 ? 'green' : 'red'}">${h.net >= 0 ? '+' : ''}${h.net.toFixed(2)}</b> · ${esc(h.why || '')} · ${h.mode}${h.ruleId ? ' · ' + h.ruleId : ''}</div>`).join('') || '<div class="note">No closed trades yet.</div>';
}

// ---------------- Learn ----------------
function renderKB() {
  $('kb').innerHTML = '<p class="note">Built-in futures notes. Ask in chat too, e.g. "what is funding?"</p>' +
    KB.map(e => `<div class="kbitem"><b>${esc(e.t)}</b><br>${esc(e.a)}</div>`).join('') +
    '<h4>Binance buttons Exelix knows</h4>' + ELEMENTS.map(e => `<div class="kbitem"><b>${esc(e.label)}</b><br>${esc(e.desc)}</div>`).join('');
}

// ---------------- Calculator ----------------
let calcLast = {};
function openCalc() {
  $('cEntry').value = engine?.market.last ? +engine.market.last.toPrecision(6) : '';
  if (!$('cExit').value) $('cExit').value = engine?.market.last ? +(engine.market.last * 1.01).toPrecision(6) : '';
  $('cLev').value = engine.tradeDefaults.leverage; $('cMargin').value = engine.tradeDefaults.margin;
  $('calc').classList.remove('hidden'); renderCalc();
}
function renderCalc() {
  const v = id => +$(id).value;
  if (!v('cEntry') || !v('cLev') || !v('cMargin')) { $('calcOut').innerHTML = '<div>Fill in entry, leverage and margin.</div>'; return; }
  const r = calcLast = calculate({ side: $('cSide').value, entry: v('cEntry'), exit: v('cExit') || v('cEntry'), leverage: v('cLev'), margin: v('cMargin'), balance: v('cBal') || 0, mmr: v('cMmr') / 100, feeRate: v('cFee') / 100 });
  const cell = (k, val, cls = '') => `<div><span class="k">${k}</span><b class="${cls}">${val}</b></div>`;
  $('calcOut').innerHTML = cell('Position value', fmt(r.notional) + ' USDT') + cell('Quantity', fmt(r.qty)) +
    cell('PnL after fees', (r.net >= 0 ? '+' : '') + r.net.toFixed(2) + ' USDT', r.net >= 0 ? 'green' : 'red') + cell('ROE', r.roe.toFixed(2) + '%', r.roe >= 0 ? 'green' : 'red') +
    cell('Liquidation price', fmt(r.liq), 'red') + cell('Safe stop (' + r.stopReason + ')', fmt(r.safeStop), 'gold') +
    cell('Loss at safe stop', r.lossAtStop.toFixed(2) + ' USDT') + cell('Fees (entry+exit)', r.fees.toFixed(3) + ' USDT') +
    cell('Maintenance margin', r.maintenanceMargin.toFixed(3) + ' USDT') + cell('Max loss cap (2% balance)', (r.balance * 0.02).toFixed(2) + ' USDT');
}

// ---------------- Settings ----------------
const LIMIT_LABELS = { maxMarginPerOrder: 'Max margin per order (USDT)', maxPositionValue: 'Max position value per order (USDT)', maxLeverage: 'Max leverage', maxOpenPositions: 'Max open positions',
  maxDailyLoss: 'Max loss per day (USDT)', maxOrdersPerDay: 'Max orders per day', requireStop: 'Always use a stop loss', require77: 'Rules must pass 77% rule + second check for real money',
  confirmChatOrders: 'Ask me before chat orders', allowedSymbols: 'Allowed coins (comma separated, empty = all)' };
const DEF_LABELS = { leverage: 'Default leverage', margin: 'Default margin (USDT)', tpPct: 'Default take profit %', slPct: 'Default stop loss %' };
function renderSettings() {
  for (const k of ['apiKey', 'demoKey']) $(k).value = vault.secret(k);
  for (const k of ['apiSecret', 'demoSecret', 'claudeKey']) $(k).value = vault.secret(k) ? '••••••••' : '';
  $('limitsForm').innerHTML = Object.keys(DEFAULT_LIMITS).map(k => {
    const v = engine.limits[k];
    if (typeof v === 'boolean') return `<label class="check" style="grid-column:1/-1"><input type="checkbox" data-l="${k}" ${v ? 'checked' : ''} > ${LIMIT_LABELS[k]}</label>`;
    if (Array.isArray(v)) return `<label style="grid-column:1/-1">${LIMIT_LABELS[k]}<input data-l="${k}" value="${v.join(', ')}"></label>`;
    return `<label>${LIMIT_LABELS[k]}<input type="number" step="any" data-l="${k}" value="${v}"></label>`;
  }).join('');
  $('defaultsForm').innerHTML = Object.keys(DEF_LABELS).map(k => `<label>${DEF_LABELS[k]}<input type="number" step="any" data-d="${k}" value="${engine.tradeDefaults[k]}"></label>`).join('');
  $('autoLock').value = store.get('autoLockMin', 15);
}
function wireSettings() {
  $('saveKeys').onclick = async () => {
    for (const k of ['apiKey', 'demoKey']) await vault.setSecret(k, $(k).value.trim());
    for (const k of ['apiSecret', 'demoSecret', 'claudeKey']) if (!$(k).value.startsWith('••')) await vault.setSecret(k, $(k).value.trim());
    botMsg('Keys saved (encrypted with your password).'); renderSettings();
    if (engine.mode.startsWith('api')) engine.setMode(engine.mode).catch(e => botMsg('⚠️ ' + e.message));
  };
  $('saveLimits').onclick = async () => {
    if (!(await askPassword('Enter your password to change limits'))) return botMsg('Wrong password. Limits unchanged.');
    document.querySelectorAll('[data-l]').forEach(i => {
      const k = i.dataset.l; engine.limits[k] = i.type === 'checkbox' ? i.checked : Array.isArray(DEFAULT_LIMITS[k]) ? i.value.split(',').map(s => s.trim().toUpperCase()).filter(Boolean).map(s => s.endsWith('USDT') ? s : s + 'USDT') : +i.value;
    });
    document.querySelectorAll('[data-d]').forEach(i => engine.tradeDefaults[i.dataset.d] = +i.value);
    store.set('autoLockMin', Math.max(1, +$('autoLock').value || 15));
    engine.save(); botMsg('Limits and defaults saved.'); renderSettings();
  };
  $('changePw').onclick = async () => {
    try { await vault.changePassword($('oldPw').value, $('newPw').value); $('oldPw').value = $('newPw').value = ''; botMsg('Password changed.'); }
    catch (e) { botMsg('⚠️ ' + e.message); }
  };
  $('resetPaper').onclick = () => { if (engine.mode !== 'paper') return botMsg('Switch to paper mode first.'); engine.broker.reset(1000); engine.refreshPositions(); botMsg('Paper balance reset to 1,000 USDT.'); };
}

// ---------------- Screen (button teaching) ----------------
async function renderScreenStatus() {
  let s = '';
  if (!native) s = 'Screen control needs the Exelix Windows or Android app. In a normal browser only API and paper modes work.';
  else if (native.platform === 'android') {
    try { const st = await native.status(); s = st.service ? '✅ Accessibility service is on. Exelix can read the Binance app and tap its buttons.' : '❌ Turn on the Exelix accessibility service so Exelix can read and tap the Binance app.'; if (!st.service) s += ' <button id="openAcc">Open settings</button>'; }
    catch (e) { s = e.message; }
  } else s = '✅ Windows: Exelix clicks with your mouse and reads the screen with on-device text recognition. Keep the Binance window visible on your main screen.';
  s += `<br>Mode now: <b>${modeName(engine.mode)}</b>.`;
  $('screenStatus').innerHTML = s;
  $('openAcc')?.addEventListener('click', () => native.openAccessibilitySettings());
}
function renderScreen() {
  renderScreenStatus();
  $('scrProfile').value = screenMap.profile(); $('scrUnit').value = screenMap.amountUnit();
  const L = $('elements'); L.innerHTML = '';
  for (const e of ELEMENTS) {
    const t = screenMap.get(e.id);
    const d = document.createElement('div'); d.className = 'el';
    d.innerHTML = `<div><b>${esc(e.label)}</b> ${t ? '<span class="green">✓ taught</span>' : '<span class="note">not taught</span>'}<div class="d">${esc(e.desc)}</div>` +
      (t ? `<div class="d">${t.text ? 'label "' + esc(t.text) + '" · ' : ''}${t.viewId ? esc(t.viewId) + ' · ' : ''}x ${Math.round(t.x)}, y ${Math.round(t.y)}</div>` : '') + '</div>';
    const a = document.createElement('div'); a.className = 'acts';
    const teach = document.createElement('button'); teach.textContent = 'Teach'; teach.onclick = () => teachElement(e);
    const pick = document.createElement('button'); pick.textContent = 'Pick'; pick.title = 'Pick from the captured screen'; pick.onclick = () => { pickFor = e.id; botMsgScreen(`Now click the matching item in the captured list for "${e.label}".`); };
    a.append(teach, pick);
    if (t) {
      const test = document.createElement('button'); test.textContent = 'Test';
      test.onclick = async () => {
        if (['long_button', 'short_button', 'confirm_button', 'close_button', 'close_confirm'].includes(e.id) && !confirm(`Testing "${e.label}" taps it for real and may place or close an order. Continue?`)) return;
        try { if (native.ensureBinanceForeground) await native.ensureBinanceForeground(); await engine.driver.tapEl(t); } catch (er) { alert(er.message); }
      };
      const clr = document.createElement('button'); clr.textContent = '✕'; clr.onclick = () => { screenMap.clear(e.id); renderScreen(); };
      a.append(test, clr);
    }
    d.append(a); L.append(d);
  }
  const ms = screenMap.macros(); const sel = $('macroSel'); const cur = sel.value;
  sel.innerHTML = Object.keys(ms).map(k => `<option>${k}</option>`).join(''); if (cur) sel.value = cur;
  $('macroTxt').value = JSON.stringify(ms[sel.value], null, 1);
}
let pickFor = null;
function botMsgScreen(t) { $('scrPrice').textContent = t; }
async function teachElement(e) {
  if (!native?.recordTap) return alert('Teaching needs the Exelix Windows or Android app.');
  try {
    if (native.platform === 'android') { botMsgScreen(`Opening Binance. Tap "${e.label}" there within 30 seconds (leave the amount empty so Buy/Sell can't place an order). Then come back to Exelix.`); await native.openBinance(); }
    else botMsgScreen(`Move your mouse over "${e.label}" in the Binance window. Exelix will hide and record the spot in 4 seconds.`);
    const p = await native.recordTap();
    screenMap.set(e.id, p); botMsgScreen(`Saved "${e.label}"${p.text ? ' (' + p.text + ')' : ''} at ${Math.round(p.x)}, ${Math.round(p.y)}.`);
    renderScreen();
  } catch (er) { botMsgScreen('⚠️ ' + er.message); }
}
function wireScreen() {
  $('scrProfile').onchange = () => { screenMap.setProfile($('scrProfile').value); renderScreen(); };
  $('scrUnit').onchange = () => screenMap.setAmountUnit($('scrUnit').value);
  $('macroSel').onchange = () => { $('macroTxt').value = JSON.stringify(screenMap.macros()[$('macroSel').value], null, 1); };
  $('macroSave').onclick = () => { try { const v = JSON.parse($('macroTxt').value); if (!Array.isArray(v)) throw new Error('Steps must be a list.'); screenMap.setMacro($('macroSel').value, v); botMsgScreen('Steps saved.'); } catch (e) { alert(e.message); } };
  $('scrCapture').onclick = async () => {
    if (!native?.readScreen) return botMsgScreen('Needs the Windows or Android app.');
    botMsgScreen(native.platform === 'android' ? 'Reading the last Binance screen you opened...' : 'Exelix will hide for a moment and read your screen...');
    try {
      const nodes = await native.readScreen();
      const box = $('scrNodes'); box.classList.remove('hidden');
      box.innerHTML = nodes.length ? '' : '<div class="note">Nothing found. Open the Binance futures trade page first, then capture again.</div>';
      nodes.forEach(n => { const d = document.createElement('div'); d.textContent = `${n.text}${n.viewId ? '  [' + n.viewId + ']' : ''}  @ ${Math.round(n.x)},${Math.round(n.y)}${n.clickable ? '  (button)' : ''}`;
        d.onclick = () => { if (!pickFor) return botMsgScreen('Press "Pick" next to a button first.'); screenMap.set(pickFor, { x: n.x, y: n.y, text: n.text, viewId: n.viewId || '' }); botMsgScreen('Saved.'); pickFor = null; renderScreen(); };
        box.append(d); });
      botMsgScreen(`${nodes.length} items found. Press "Pick" on a button below, then click the matching item.`);
    } catch (e) { botMsgScreen('⚠️ ' + e.message); }
  };
  $('scrRead').onclick = async () => { const v = await engine.driver.readPrice(engine.market.last); botMsgScreen(v ? `Screen shows ${fmt(v)} · API ${fmt(engine.market.last)} · difference ${((v / engine.market.last - 1) * 100).toFixed(3)}%` : 'Could not find the price on screen. Teach the two "Live price" corners, or open Binance on this coin.'); };
}
async function screenCrossCheck() {
  if (engine?.mode !== 'screen' || !native) return;
  const v = await engine.driver.readPrice(engine.market.last);
  if (v) $('scrPrice').textContent = `Screen ${fmt(v)} vs API ${fmt(engine.market.last)}`;
}

setupLock();

// ---------------- Scalper ----------------
function renderScalp() {
  if (!engine) return;
  const sc = engine.scalper, td = sc.today();
  $('scalpBtn').textContent = sc.enabled ? 'Scalper on' : 'Scalper off'; $('scalpBtn').classList.toggle('on', sc.enabled);
  $('scalpAuto').checked = sc.auto;
  $('scalpStatus').innerHTML = `${esc(sc.status)} · coin <b>${esc(sc.coin || '-')}</b> · ${modeName(engine.mode)}${engine.running ? '' : ' · <span class="red">bot paused (Scalper won\'t open trades)</span>'}` +
    (td.net < 0 ? ' · <span class="gold">recovery mode</span>' : '');
  $('scalpStats').innerHTML = [['Trades today', td.trades], ['Wins', td.wins], ['Net today', (td.net >= 0 ? '+' : '') + td.net.toFixed(2)], ['Stops', `${td.stops}/${sc.P.maxStopsPerDay}`]]
    .map(([k, v]) => `<div><div class="k">${k}</div><div class="v">${v}</div></div>`).join('');
  const t = sc.trade;
  $('scalpTrade').innerHTML = t ? `<div class="list"><div><b class="${t.side === 'long' ? 'green' : 'red'}">${t.type.toUpperCase()} · ${t.side.toUpperCase()} ${t.symbol}</b> · entry ${fmt(t.entry)} · margin ${t.margin} USDT × ${sc.P.leverage}x · stop ${fmt(t.slPrice)} · net now <b class="${(t.net || 0) >= 0 ? 'green' : 'red'}">${(t.net || 0) >= 0 ? '+' : ''}${(t.net || 0).toFixed(2)} USDT</b></div></div>` : '';
  $('scalpScanList').innerHTML = sc.scan.length ? '' : '<div class="note">No scan yet. Press "Scan now".</div>';
  for (const x of sc.scan.slice(0, 15)) {
    const d = document.createElement('div'); d.style.cursor = 'pointer';
    d.innerHTML = `${x.symbol === sc.coin ? '▶ ' : ''}<b>${x.symbol}</b> · score ${x.score.toFixed(0)} · ${x.signals} turns · ${x.winRate.toFixed(0)}% reached +0.10 · ${x.reached075} reached +0.75 · ${x.stops} stops · avg 1m move ${x.avgRangePct.toFixed(2)}%`;
    d.onclick = () => { meMsg('scalper coin ' + x.symbol.toLowerCase()); chat.handle('scalper coin ' + x.symbol.toLowerCase()); $('sym').value = x.symbol; $('ivl').value = '1m'; $('sym').onchange(); };
    $('scalpScanList').append(d);
  }
}
function wireScalp() {
  $('scalpBtn').onclick = () => { const c = engine.scalper.enabled ? 'scalper off' : 'scalper on'; meMsg(c); chat.handle(c); };
  $('scalpAuto').onchange = () => { const c = $('scalpAuto').checked ? 'scalper auto' : 'scalper coin ' + (engine.scalper.coin || engine.market.symbol).toLowerCase(); meMsg(c); chat.handle(c); };
  $('scalpScan').onclick = () => { meMsg('scan'); chat.handle('scan'); };
}
