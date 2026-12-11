// Builds the Exelix pattern library from Binance USDⓈ-M futures history.
// Data: Binance's public history files (data.binance.vision), monthly kline zips, plus fapi for the coin list.
// Usage: node --max-old-space-size=6144 mine.mjs [--years 5] [--tf 1m,5m,15m] [--coins 0] [--top1m 30] [--out ../../shared/www/patterns]
//   --coins N  limits 5m/15m to the N busiest coins (0 = every trading USDT perpetual)
//   --top1m N  1m data is large (about 30 GB for every coin), so 1m uses only the N busiest coins
import { unzipSync, strFromU8 } from 'fflate';
import fs from 'node:fs';
import path from 'node:path';
import { Miner } from '../../shared/www/core/patterns.js';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const YEARS = +arg('years', 5), TFS = arg('tf', '1m,5m,15m').split(','), COINS = +arg('coins', 0), TOP1M = +arg('top1m', 30);
const OUT = path.resolve(arg('out', new URL('../../shared/www/patterns', import.meta.url).pathname));
const KEEP = +arg('keep', 400);
const FAPI = 'https://fapi.binance.com', DATA = 'https://data.binance.vision/data/futures/um/monthly/klines';
fs.mkdirSync(OUT, { recursive: true });

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function get(url, tries = 4) {
  for (let i = 0; ; i++) {
    try { const r = await fetch(url); if (r.status === 404) return null; if (!r.ok) throw new Error(r.status + ' ' + url); return r; }
    catch (e) { if (i >= tries) throw e; await sleep(1000 * 2 ** i); }
  }
}

function months(fromMs) {
  const out = [], now = new Date(), end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));   // last full month is before this
  let d = new Date(fromMs); d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
  while (d < end) { out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`); d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)); }
  return out;
}

function parseCsv(text) {
  const out = [];
  for (const line of text.split('\n')) {
    if (!line || line.charCodeAt(0) > 57) continue;   // skip the header row some files have
    const f = line.split(',');
    out.push({ t: +f[0], o: +f[1], h: +f[2], l: +f[3], c: +f[4], v: +f[5], tb: +f[9] });
  }
  return out;
}

async function series(sym, tf, fromMs) {
  const ms = months(fromMs), parts = new Array(ms.length);
  let next = 0;
  const worker = async () => {
    while (next < ms.length) {
      const i = next++, r = await get(`${DATA}/${sym}/${tf}/${sym}-${tf}-${ms[i]}.zip`);
      if (!r) { parts[i] = []; continue; }
      const files = unzipSync(new Uint8Array(await r.arrayBuffer()));
      parts[i] = Object.values(files).flatMap(u => parseCsv(strFromU8(u)));
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  const all = parts.flat(); all.sort((a, b) => a.t - b.t);
  return all;
}

const t0 = Date.now();
const info = await (await get(`${FAPI}/fapi/v1/exchangeInfo`)).json();
const tick = await (await get(`${FAPI}/fapi/v1/ticker/24hr`)).json();
const vol = Object.fromEntries(tick.map(t => [t.symbol, +t.quoteVolume]));
const syms = info.symbols.filter(s => s.contractType === 'PERPETUAL' && s.quoteAsset === 'USDT' && s.status === 'TRADING')
  .map(s => ({ symbol: s.symbol, onboard: s.onboardDate, vol: vol[s.symbol] || 0 })).sort((a, b) => b.vol - a.vol);
const from = Date.now() - YEARS * 365.25 * 864e5;
const cutoff = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1) - 365 * 864e5;   // the most recent 12 full months are the check
console.log(`${syms.length} USDT perpetuals. Learning from ${new Date(from).toISOString().slice(0, 10)}, checking on ${new Date(cutoff).toISOString().slice(0, 10)} onward.`);

const index = { built: new Date().toISOString(), years: YEARS, timeframes: [] };
for (const tf of TFS) {
  const list = tf === '1m' ? syms.slice(0, TOP1M) : COINS ? syms.slice(0, COINS) : syms;
  const miner = new Miner(cutoff);
  let done = 0;
  for (const s of list) {
    try {
      const ks = await series(s.symbol, tf, Math.max(from, s.onboard || 0));
      if (ks.length > 500) miner.addSeries(s.symbol, ks);
      done++;
      if (done % 10 === 0 || done === list.length) console.log(`${tf}: ${done}/${list.length} coins, ${(miner.candles / 1e6).toFixed(1)}M patterns counted, ${((Date.now() - t0) / 60000).toFixed(1)} min`);
    } catch (e) { console.log(`${tf} ${s.symbol}: ${e.message}`); }
  }
  const minN = { '1m': 400, '5m': 200, '15m': 120 }[tf] ?? 200;
  const lib = miner.library(tf, { minN });
  const total = lib.patterns.length; lib.patterns = lib.patterns.slice(0, KEEP); lib.found = total;
  fs.writeFileSync(path.join(OUT, `${tf}.json`), JSON.stringify(lib));
  fs.writeFileSync(path.join(OUT, `${tf}.js`), 'export default ' + JSON.stringify(lib) + ';\n');   // what the app loads
  index.timeframes.push({ tf, file: `${tf}.json`, coins: lib.symbols.length, candles: lib.candles, found: total, kept: lib.patterns.length, testFrom: lib.testFrom });
  console.log(`${tf}: kept ${lib.patterns.length} of ${total} patterns that held up in the latest year.`);
}
fs.writeFileSync(path.join(OUT, 'index.json'), JSON.stringify(index, null, 1));
fs.writeFileSync(path.join(OUT, 'index.js'), 'export default ' + JSON.stringify(index, null, 1) + ';\n');
console.log('Done in', ((Date.now() - t0) / 60000).toFixed(1), 'min. Library in', OUT);
