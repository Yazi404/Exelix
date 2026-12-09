// UI smoke test with a fake Binance (no network). Run: node ui.mjs
import { chromium } from '/opt/node-tools/node_modules/playwright/index.mjs';
import http from 'http'; import fs from 'fs'; import path from 'path';
const root = path.resolve('../shared/www');
const srv = http.createServer((q, r) => { const f = path.join(root, decodeURIComponent(q.url.split('?')[0]) === '/' ? 'index.html' : decodeURIComponent(q.url.split('?')[0])); if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'content-type': f.endsWith('.js') ? 'text/javascript' : f.endsWith('.css') ? 'text/css' : 'text/html' }); r.end(fs.readFileSync(f)); }).listen(8765);

const mock = () => {
  const calls = window.__calls = [];
  let px = 65000; const now = Date.now(); const k = [];
  for (let i = 1500; i > 0; i--) { const t = now - i * 60000; const o = px; px = 65000 + 800 * Math.sin(i / 15) + 120 * Math.sin(i * 1.3); k.push([t, o + '', Math.max(o, px) + 20 + '', Math.min(o, px) - 20 + '', px + '', '12.5']); }
  window.__px = px;
  const resp = (url, method) => {
    const u = new URL(url); const p = u.pathname;
    if (p === '/fapi/v1/klines') { const lim = +u.searchParams.get('limit'); const end = +u.searchParams.get('endTime') || Infinity; return k.filter(x => x[0] <= end).slice(-lim); }
    if (p === '/fapi/v1/premiumIndex') return { markPrice: window.__px + '', lastFundingRate: '0.0001' };
    if (p === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: 'BTCUSDT', contractType: 'PERPETUAL', status: 'TRADING', baseAsset: 'BTC', quoteAsset: 'USDT', pricePrecision: 2, quantityPrecision: 3,
      filters: [{ filterType: 'PRICE_FILTER', tickSize: '0.10' }, { filterType: 'LOT_SIZE', stepSize: '0.001', minQty: '0.001' }, { filterType: 'MARKET_LOT_SIZE', stepSize: '0.001', maxQty: '120' }, { filterType: 'MIN_NOTIONAL', notional: '100' }] },
      { symbol: 'EDENUSDT', contractType: 'PERPETUAL', status: 'TRADING', baseAsset: 'EDEN', quoteAsset: 'USDT', pricePrecision: 5, quantityPrecision: 0,
      filters: [{ filterType: 'PRICE_FILTER', tickSize: '0.00001' }, { filterType: 'LOT_SIZE', stepSize: '1', minQty: '1' }, { filterType: 'MARKET_LOT_SIZE', stepSize: '1', maxQty: '1000000' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
    if (p === '/fapi/v1/ticker/24hr') return [{ symbol: 'BTCUSDT', quoteVolume: '9000000000' }, { symbol: 'EDENUSDT', quoteVolume: '700000000' }];
    if (p === '/fapi/v1/time') return { serverTime: Date.now() };
    if (p === '/fapi/v1/positionSide/dual') return { dualSidePosition: false };
    if (p === '/fapi/v3/balance') return [{ asset: 'USDT', balance: '500', availableBalance: '480' }];
    if (p === '/fapi/v3/positionRisk') return window.__livePos || [];
    if (p === '/fapi/v1/order') { const q = u.searchParams; window.__livePos = q.get('reduceOnly') ? [] : [{ symbol: 'BTCUSDT', positionAmt: q.get('quantity'), entryPrice: window.__px + '', markPrice: window.__px + '', unRealizedProfit: '0', isolatedMargin: '10', notional: String(q.get('quantity') * window.__px), liquidationPrice: '60000', positionSide: 'BOTH' }]; return { status: 'FILLED', avgPrice: window.__px + '', executedQty: q.get('quantity') }; }
    if (p === '/fapi/v1/algoOrder') return { algoId: 1 };
    return { ok: true };
  };
  window.exelixNative = { platform: 'test', http: async (method, url) => { calls.push({ method, url }); return { status: 200, body: JSON.stringify(resp(url, method)) }; } };
  class FakeWS { constructor(url) { this.url = url; setTimeout(() => this.onopen?.(), 10);
      this.iv = setInterval(() => { window.__px += (Math.random() - 0.5) * 30; const t = Date.now(), d = window.__px;
        const send = data => this.onmessage?.({ data: JSON.stringify({ stream: 'x', data }) });
        if (url.includes('/public/')) send({ e: 'depthUpdate', E: t, b: Array.from({ length: 20 }, (_, i) => [d - 0.1 - i, 1 + Math.random() * 3 + '']), a: Array.from({ length: 20 }, (_, i) => [d + 0.1 + i, 1 + Math.random() * 3 + '']) });
        else { send({ e: 'aggTrade', p: d + '', q: '0.05', T: t, m: Math.random() > 0.5 }); send({ e: 'markPriceUpdate', p: d + '', i: d + '', r: '0.0001', T: t + 3600e3 });
          send({ e: 'kline', k: { t: Math.floor(t / 60000) * 60000, o: d + '', h: d + 10 + '', l: d - 10 + '', c: d + '', v: '3', x: false } }); } }, 200); }
    close() { clearInterval(this.iv); } }
  window.WebSocket = FakeWS;
};

const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, bypassCSP: true });
const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
await page.addInitScript(mock);
await page.goto('http://localhost:8765/');
await page.fill('#lockPw', 'testpass123'); await page.fill('#lockPw2', 'testpass123'); await page.click('#lockBtn');
await page.waitForTimeout(1500);
const say = async (t, wait = 800) => { await page.fill('#chatIn', t); await page.press('#chatIn', 'Enter'); await page.waitForTimeout(wait); };
const lastBot = () => page.$$eval('.msg.bot', m => m.at(-1).innerText);
await page.selectOption('#mode', 'paper'); await page.waitForTimeout(300);
await say('long btc 10x $10 tp 2% sl 1%'); console.log('ORDER PROMPT:', (await lastBot()).slice(0, 200));
await say('yes', 1500); console.log('FILL:', await lastBot());
console.log('POSITIONS:', (await page.innerText('#positions')).replace(/\n/g, ' | '));
await say('long btc 50x $100'); console.log('LIMIT BLOCK:', await lastBot());
await say('when rsi below 35 on 1m long btc 10x $10 tp 0.5% sl 2%', 3000); console.log('RULE:', (await lastBot()).slice(0, 400));
await say('yes', 800); await say('rules'); console.log('RULES:', (await lastBot()).slice(0, 300));
await say('what is funding?'); console.log('KB:', (await lastBot()).slice(0, 120));
await say('how is the market going?'); console.log('DESCRIBE:', await lastBot());
await say('close btc'); await say('yes', 1200); console.log('CLOSE:', await lastBot());
await page.click('#calcBtn'); await page.waitForTimeout(300); console.log('CALC:', (await page.innerText('#calcOut')).replace(/\n/g, ' ').slice(0, 300));
await page.screenshot({ path: '/tmp/calc.png' }); await page.click('#calcClose');
await page.click('[data-tab=flow]'); await page.waitForTimeout(800); await page.screenshot({ path: '/tmp/flow.png' });
await page.click('[data-tab=more]'); await page.click('[data-go=patterns]'); await page.waitForTimeout(300); console.log('PATLIB:', (await page.textContent('#patLib')).slice(0, 160)); await page.click('[data-tab=flow]'); await page.waitForTimeout(1500); console.log('PATNOW:', (await page.textContent('#patNow')).slice(0, 200));
await page.click('[data-tab=more]'); await page.click('[data-go=screen]'); await page.waitForTimeout(300); await page.screenshot({ path: '/tmp/screen.png' });
// Live API mode with fake keys: check the order request Exelix builds
await page.click('[data-tab=more]'); await page.click('[data-go=settings]'); await page.fill('#apiKey', 'KEY'); await page.fill('#apiSecret', 'SECRET'); await page.click('#saveKeys'); await page.waitForTimeout(300);
await page.selectOption('#mode', 'api'); await page.fill('#pwAskIn', 'testpass123'); await page.click('#pwAskOk'); await page.waitForTimeout(1200);
await page.click('[data-tab=chat]');
await say('long btc 10x $15 sl 1%'); await say('yes', 300); await page.fill('#pwAskIn', 'testpass123'); await page.click('#pwAskOk'); await page.waitForTimeout(2000);
console.log('LIVE FILL:', await lastBot());
const calls = await page.evaluate(() => window.__calls.filter(c => /order|leverage|marginType|algo/.test(c.url)).map(c => c.method + ' ' + c.url.replace(/signature=\w+/, 'signature=…').replace(/timestamp=\d+/, 'timestamp=…')));
console.log('LIVE CALLS:\n' + calls.join('\n'));
await page.waitForTimeout(3500);
await page.screenshot({ path: '/tmp/main.png' });
await say('close btc'); await say('yes', 1500);
await page.click('[data-tab=scalp]'); await page.click('#scalpScan'); await page.waitForTimeout(2500);
await page.click('#scalpBtn'); await page.waitForTimeout(2500);
console.log('SCALP STATUS:', (await page.innerText('#scalpStatus')));
console.log('SCAN:', (await page.innerText('#scalpScanList')).split('\n').slice(0, 2).join(' | '));
await page.screenshot({ path: '/tmp/scalp.png' });
await page.click('[data-tab=chat]'); console.log('CHAT:', (await lastBot()).slice(0, 300));
console.log('ERRORS:', errors);
await browser.close(); srv.close();
