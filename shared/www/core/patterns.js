// Exelix pattern recognition.
// Each closed candle becomes a short "shape" token, measured against the coin's own recent volatility (ATR),
// so a candle on a 0.30 coin and one on a 90,000 coin can be compared:
//   colour + body size:  G1 G2 G3 (green small/medium/big), R1 R2 R3 (red), D (doji, almost no body)
//   wick:                ^ long top wick (sellers pushed it back down), v long bottom wick (buyers pushed it back up)
//   pressure:            + high volume and buyers took most of it, - high volume and sellers did, ! high volume, balanced
// Two pattern families are counted:
//   "detail" — the last 3 candles with every detail above,
//   "shape"  — the last 5 candles by colour and size only (catches runs like 3-4 same colour then a turn).
// A pattern that looks alike but is not identical candle-for-candle falls in the same family, because tokens are buckets.
// For every place a family appears, the miner records what the next H candles did. Families that leaned one way
// in the older years AND still leaned the same way in the most recent year are kept in the library.

export const DIRSIZE = ['D', 'G1', 'G2', 'G3', 'R1', 'R2', 'R3'];
export const WICK = ['', '^', 'v'];
export const PRESS = ['', '+', '-', '!'];
export const SESSIONS = ['00-04', '04-08', '08-12', '12-16', '16-20', '20-24'];   // UTC hours
export const FAMILIES = {
  detail: { len: 3, alpha: DIRSIZE.length * WICK.length * PRESS.length },
  shape: { len: 5, alpha: DIRSIZE.length },
};
export const HORIZON = 3;   // candles ahead that decide the result

const names = {
  D: 'doji', G1: 'small green', G2: 'green', G3: 'big green', R1: 'small red', R2: 'red', R3: 'big red',
  '^': 'long top wick', v: 'long bottom wick', '+': 'buyers on high volume', '-': 'sellers on high volume', '!': 'high volume',
};

// Streaming tokenizer: feed closed candles in time order, get a token for each one once warmed up.
// Candle: {t, o, h, l, c, v, tb?} where tb is taker-buy volume (Binance kline column 9).
export class Tokenizer {
  constructor() { this.atr = null; this.prevC = null; this.trs = []; this.vols = []; }
  push(k) {
    const tr = this.prevC == null ? k.h - k.l : Math.max(k.h - k.l, Math.abs(k.h - this.prevC), Math.abs(k.l - this.prevC));
    const atr = this.atr, volAvg = this.vols.length >= 20 ? this.vols.reduce((a, b) => a + b, 0) / this.vols.length : null;
    // update state for the next candle (this candle is measured against the PREVIOUS volatility)
    if (this.atr == null) { this.trs.push(tr); if (this.trs.length === 14) this.atr = this.trs.reduce((a, b) => a + b, 0) / 14; }
    else this.atr = (this.atr * 13 + tr) / 14;
    this.vols.push(k.v); if (this.vols.length > 20) this.vols.shift();
    this.prevC = k.c;
    if (atr == null || volAvg == null || atr <= 0) return null;
    return { ...classify(k, atr, volAvg), atr };
  }
}

// Shape of one candle (also works on the forming candle so far).
export function classify(k, atr, volAvg) {
  const range = k.h - k.l, body = k.c - k.o, b = Math.abs(body) / atr;
  let ds = 0;
  if (!(range > 0 && Math.abs(body) < 0.1 * range) && b >= 0.1) ds = (body > 0 ? 1 : 4) + (b < 0.5 ? 0 : b < 1.2 ? 1 : 2);
  const up = range > 0 ? (k.h - Math.max(k.o, k.c)) / range : 0, lo = range > 0 ? (Math.min(k.o, k.c) - k.l) / range : 0;
  const wk = up >= 0.45 && up > lo ? 1 : lo >= 0.45 ? 2 : 0;
  const hv = volAvg > 0 && k.v >= 1.5 * volAvg;
  const share = k.v > 0 && k.tb != null ? k.tb / k.v : 0.5;
  const pr = !hv ? 0 : share >= 0.55 ? 1 : share <= 0.45 ? 2 : 3;
  return { ds, wk, pr, d: (ds * WICK.length + wk) * PRESS.length + pr };
}

export const tokenText = d => { const pr = d % 4, wk = Math.floor(d / 4) % 3, ds = Math.floor(d / 12); return DIRSIZE[ds] + WICK[wk] + PRESS[pr]; };
export const keyText = (fam, key) => {
  const f = FAMILIES[fam], out = [];
  for (let i = 0; i < f.len; i++) { const d = key % f.alpha; key = Math.floor(key / f.alpha); out.unshift(fam === 'detail' ? tokenText(d) : DIRSIZE[d]); }
  return out.join(' ');
};
export function describeToken(tok) {
  const m = tok.match(/^(D|[GR][123])([\^v]?)([+\-!]?)$/); if (!m) return tok;
  return [names[m[1]], m[2] && names[m[2]], m[3] && names[m[3]]].filter(Boolean).join(', ');
}
export const describeKey = text => text.split(' ').map(describeToken).join(' → ');

// Pattern counts for one timeframe, in flat typed arrays (fast and small enough for millions of candles).
export class Miner {
  constructor(cutoff, horizon = HORIZON) {
    this.cutoff = cutoff; this.h = horizon; this.f = {};
    for (const [fam, f] of Object.entries(FAMILIES)) {
      const n = f.alpha ** f.len;
      this.f[fam] = { n, nTr: new Uint32Array(n), upTr: new Uint32Array(n), nTe: new Uint32Array(n), upTe: new Uint32Array(n),
        retTr: new Float32Array(n), retTe: new Float32Array(n), mfeL: new Float32Array(n), mfeS: new Float32Array(n),
        sesN: new Uint32Array(n * 6), sesUp: new Uint32Array(n * 6) };
    }
    this.candles = 0; this.symbols = new Set();
  }
  // Feed one coin's closed candles for this timeframe, oldest first. Gaps between files are fine.
  addSeries(symbol, ks) {
    this.symbols.add(symbol);
    const tz = new Tokenizer(), toks = new Array(ks.length).fill(null), atrs = new Float64Array(ks.length);
    for (let i = 0; i < ks.length; i++) { const t = tz.push(ks[i]); if (t) { toks[i] = t; atrs[i] = t.atr; } }
    const H = this.h, D = this.f.detail, S = this.f.shape, aD = FAMILIES.detail.alpha, aS = FAMILIES.shape.alpha;
    for (let i = 4; i < ks.length - H; i++) {
      if (!toks[i] || !toks[i - 1] || !toks[i - 2]) continue;
      const atr = atrs[i], c0 = ks[i].c, end = ks[i + H].c;
      let hi = -Infinity, lo = Infinity;
      for (let j = i + 1; j <= i + H; j++) { if (ks[j].h > hi) hi = ks[j].h; if (ks[j].l < lo) lo = ks[j].l; }
      const ret = (end - c0) / atr, up = end > c0 ? 1 : 0, test = ks[i].t >= this.cutoff;
      const ses = Math.floor(new Date(ks[i].t).getUTCHours() / 4);
      const kd = (toks[i - 2].d * aD + toks[i - 1].d) * aD + toks[i].d;
      this.#count(D, kd, up, ret, test, (hi - c0) / atr, (c0 - lo) / atr, ses);
      if (toks[i - 3] && toks[i - 4]) {
        let ks5 = 0; for (let j = i - 4; j <= i; j++) ks5 = ks5 * aS + toks[j].ds;
        this.#count(S, ks5, up, ret, test, (hi - c0) / atr, (c0 - lo) / atr, ses);
      }
      this.candles++;
    }
  }
  #count(F, k, up, ret, test, mfeL, mfeS, ses) {
    if (test) { F.nTe[k]++; F.upTe[k] += up; F.retTe[k] += ret; F.mfeL[k] += mfeL; F.mfeS[k] += mfeS; }
    else { F.nTr[k]++; F.upTr[k] += up; F.retTr[k] += ret; }
    F.sesN[k * 6 + ses]++; F.sesUp[k * 6 + ses] += up;
  }
  // Keep families that leaned the same way before the cutoff and after it, with enough cases on both sides.
  library(tf, opts = {}) {
    const minN = opts.minN ?? 200, minEdge = opts.minEdge ?? 0.07, minTestEdge = opts.minTestEdge ?? 0.05, minZ = opts.minZ ?? 3;
    const patterns = [];
    for (const [fam, F] of Object.entries(this.f)) {
      for (let k = 0; k < F.n; k++) {
        const nTr = F.nTr[k], nTe = F.nTe[k];
        if (nTr < minN || nTe < minN / 4) continue;
        const wTr = F.upTr[k] / nTr, wTe = F.upTe[k] / nTe;
        const z = Math.abs(F.upTr[k] - nTr / 2) / Math.sqrt(nTr / 4);
        const side = wTr >= 0.5 ? 'long' : 'short';
        const eTr = Math.abs(wTr - 0.5), eTe = side === 'long' ? wTe - 0.5 : 0.5 - wTe;
        const mTr = F.retTr[k] / nTr, mTe = F.retTe[k] / nTe;
        if (eTr < minEdge || z < minZ || eTe < minTestEdge || Math.sign(mTr) !== Math.sign(mTe) || (side === 'long') !== (mTe > 0)) continue;
        const text = keyText(fam, k);
        const sessions = SESSIONS.map((s, i) => { const n = F.sesN[k * 6 + i]; const u = F.sesUp[k * 6 + i]; return { utc: s, n, win: n ? +(100 * (side === 'long' ? u / n : 1 - u / n)).toFixed(1) : null }; });
        patterns.push({
          id: `${tf}-${fam}-${k}`, family: fam, key: k, tokens: text, name: describeKey(text), side,
          cases: nTr + nTe, casesRecent: nTe,
          winOld: +(100 * (side === 'long' ? wTr : 1 - wTr)).toFixed(1), winRecent: +(100 * (side === 'long' ? wTe : 1 - wTe)).toFixed(1),
          avgMoveAtr: +Math.abs(mTe).toFixed(3),
          bestMoveAtr: +((side === 'long' ? F.mfeL[k] : F.mfeS[k]) / nTe).toFixed(3),
          sessions,
        });
      }
    }
    patterns.sort((a, b) => b.winRecent - a.winRecent || b.casesRecent - a.casesRecent);
    return { tf, horizon: this.h, built: new Date().toISOString(), testFrom: new Date(this.cutoff).toISOString().slice(0, 10),
      symbols: [...this.symbols], candles: this.candles, rules: { minN, minEdge, minTestEdge, minZ }, patterns };
  }
}

// Live: which library patterns are complete on the last closed candles, and which are forming in the current candle.
// candles: chart candles, the last one may be forming (closed === false). lib: a library from Miner.library().
export function matchLive(candles, lib) {
  if (!lib?.patterns?.length || candles.length < 30) return { complete: [], forming: [] };
  const closed = candles.at(-1).closed === false ? candles.slice(0, -1) : candles;
  const tz = new Tokenizer(); let toks = [];
  for (const k of closed) toks.push(tz.push(k));
  const vols = closed.slice(-20).map(k => k.v), volAvg = vols.reduce((a, b) => a + b, 0) / vols.length;
  const formingTok = candles.at(-1).closed === false && tz.atr ? classify(candles.at(-1), tz.atr, volAvg) : null;
  const idx = lib.index || (lib.index = buildIndex(lib));
  const aD = FAMILIES.detail.alpha, aS = FAMILIES.shape.alpha, n = toks.length;
  const complete = [], forming = [];
  const keyD = arr => arr.every(Boolean) ? arr.reduce((k, t) => k * aD + t.d, 0) : null;
  const keyS = arr => arr.every(Boolean) ? arr.reduce((k, t) => k * aS + t.ds, 0) : null;
  const add = (list, fam, key, extra) => { const p = key != null && idx.get(fam + key); if (p) list.push({ ...p, ...extra }); };
  add(complete, 'detail', keyD(toks.slice(n - 3)), { state: 'complete' });
  add(complete, 'shape', keyS(toks.slice(n - 5)), { state: 'complete' });
  if (formingTok) {
    add(forming, 'detail', keyD([...toks.slice(n - 2), formingTok]), { state: 'forming' });
    add(forming, 'shape', keyS([...toks.slice(n - 4), formingTok]), { state: 'forming' });
  }
  return { complete, forming };
}
function buildIndex(lib) { const m = new Map(); for (const p of lib.patterns) m.set(p.family + p.key, p); return m; }

// One-line summary for chat / the Market tab.
export const patternLine = (p, tf) =>
  `${tf} ${p.state === 'forming' ? 'forming' : 'just completed'}: ${p.name}. In the past this went ${p.side === 'long' ? 'UP' : 'DOWN'} over the next ${HORIZON} candles ${p.winRecent}% of the time in the latest year (${p.casesRecent} cases).`;

// Does the library back a trade on this side right now? Returns {agree, against} — the strongest pattern on each side.
export function patternVote(live, side) {
  const all = [...live.complete, ...live.forming];
  const best = s => all.filter(p => p.side === s).sort((a, b) => b.winRecent - a.winRecent)[0] || null;
  return { agree: best(side), against: best(side === 'long' ? 'short' : 'long') };
}
