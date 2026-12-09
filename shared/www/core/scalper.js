// Exelix Scalper: the user's 1-minute candle strategy.
// - Entry: after 3+ closed 1m candles of one colour, trade the turn once the current candle flips colour
//   and live taker flow agrees.
// - Trade types: SAFE (close at +0.75 USDT), MAIN (+1..2 USDT before the next candle, else +0.75, never below +0.10),
//   MAX effort (rare, strongest signals, trails profit). Profits are NET of fees. Never closes at a loss except at the stop.
// - Stop on every order: 25% of the way from entry to liquidation.
// - Margin by balance at 20x: <15 → 2, ≥15 → 3, ≥25 → 4, ≥30 → 5 USDT.
// - Scans liquid coins and picks the one whose 1m chart turns most predictably.
import { pub } from './binance.js';
import { Market } from './market.js';
import { liquidationPrice } from './calc.js';
import { store } from './vault.js';

export const SCALP_DEFAULTS = {
  interval: '1m', leverage: 20, runLength: 3, maxRunLength: 8,
  safeTarget: 0.75, mainMin: 1, mainMax: 2, floorTarget: 0.10,
  stopFraction: 0.25,                 // stop sits 25% of the way from entry to liquidation
  feeRate: 0.0005,                    // taker fee per side, used for net profit
  flowSafe: 55, flowMain: 60, flowMax: 65, bookMax: 1.3,
  maxEffortPerDay: 2, maxStopsPerDay: 3,
  enterWithinSec: 45,                 // only enter in the first 45s of a candle
  scanEverySec: 180, scanCoins: 25, minQuoteVolume: 20e6,
  marginTiers: [[30, 5], [25, 4], [15, 3], [0, 2]],
};

export const marginForBalance = (bal, tiers = SCALP_DEFAULTS.marginTiers) => (tiers.find(([min]) => bal >= min) || tiers.at(-1))[1];

export function netPnl(side, entry, price, qty, feeRate) {
  const dir = side === 'long' ? 1 : -1;
  return (price - entry) * qty * dir - (entry + price) * qty * feeRate;
}

// Same-colour run that ends at index i (closed candles). Returns {len, dir:'up'|'down'|null}.
export function runAt(candles, i) {
  const col = c => c.c > c.o ? 'up' : c.c < c.o ? 'down' : null;
  const d = col(candles[i]); if (!d) return { len: 0, dir: null };
  let n = 0; for (let j = i; j >= 0 && col(candles[j]) === d; j--) n++;
  return { len: n, dir: d };
}

// Decide the entry for the forming candle. ctx: {candles (last is forming), flowPct (buy %), bookRatio, recovering, maxLeft}
export function signal(ctx, P = SCALP_DEFAULTS) {
  const c = ctx.candles, cur = c.at(-1), run = runAt(c, c.length - 2);
  if (run.len < P.runLength) return null;
  const side = run.dir === 'up' ? 'short' : 'long';
  const flipped = side === 'short' ? cur.c < cur.o : cur.c > cur.o;
  if (!flipped) return null;
  const agree = side === 'short' ? 100 - ctx.flowPct : ctx.flowPct;     // % of taker volume on our side
  const bookOk = side === 'short' ? ctx.bookRatio <= 1 / P.bookMax : ctx.bookRatio >= P.bookMax;
  let type = null;
  if (run.len >= P.maxRunLength && agree >= P.flowMax && bookOk && ctx.maxLeft > 0) type = 'max';
  else if (agree >= P.flowMain) type = 'main';
  else if (agree >= P.flowSafe && !ctx.recovering) type = 'safe';   // recovering days only take strong signals
  return type ? { side, type, run: run.len, agree } : null;
}

// Exit decision on each tick. t: open trade, now: ms, candleOpen: start of current candle, net: current net PnL.
export function exitDecision(t, net, now, candleOpen, P = SCALP_DEFAULTS) {
  const k = Math.floor((candleOpen - t.candleT) / 60000);   // candles since entry candle (0 = entry candle)
  const sec = (now - candleOpen) / 1000;
  t.peak = Math.max(t.peak ?? -Infinity, net);
  if (t.type === 'safe') {
    if (net >= P.safeTarget) return 'safe target +0.75';
    if (k >= 3 && net >= P.floorTarget) return 'floor +0.10';
    return null;
  }
  if (t.type === 'main') {
    if (net >= P.mainMax) return 'main target +2';
    if (net >= P.mainMin && (sec >= 50 || net <= t.peak - 0.4)) return 'main target +1';
    if (k >= 1 && net >= P.safeTarget) return 'fallback +0.75';
    if (k >= 2 && net >= P.floorTarget) return 'floor +0.10';
    return null;
  }
  // max effort: let it run, trail once +1 is reached, never give back below +0.10
  if (t.peak >= P.mainMin && net <= Math.max(P.floorTarget, t.peak * 0.7)) return 'max trail';
  if (k >= 4 && net >= P.floorTarget && t.peak < P.mainMin) return 'floor +0.10';
  return null;
}

// Rough predictability score from candles only (no flow history): how often a 3+ run is followed by a turn,
// and whether 1m candles move enough to pay the targets at this size.
export function scoreCoin(candles, margin, P = SCALP_DEFAULTS) {
  const notional = margin * P.leverage;
  let signals = 0, turns = 0, reached075 = 0, reached010 = 0, stops = 0, rangeSum = 0;
  for (let i = 1; i < candles.length; i++) rangeSum += (candles[i].h - candles[i].l) / candles[i].o;
  for (let i = P.runLength; i < candles.length - 4; i++) {
    const run = runAt(candles, i - 1); if (run.len < P.runLength) continue;
    const nx = candles[i]; const side = run.dir === 'up' ? 'short' : 'long';
    if (side === 'short' ? nx.c >= nx.o : nx.c <= nx.o) continue;  // the turn did not happen
    signals++;
    const entry = nx.c, qty = notional / entry;
    const liq = liquidationPrice(side, entry, P.leverage); const stop = entry + (liq - entry) * P.stopFraction;
    let best = -Infinity, hitStop = false;
    for (let j = i + 1; j <= i + 3; j++) {
      const k = candles[j];
      const adverse = side === 'short' ? k.h >= stop : k.l <= stop;
      if (adverse) { hitStop = true; break; }
      best = Math.max(best, netPnl(side, entry, side === 'short' ? k.l : k.h, qty, P.feeRate));
    }
    if (hitStop && best < P.floorTarget) stops++;
    else { turns++; if (best >= P.safeTarget) reached075++; if (best >= P.floorTarget) reached010++; }
  }
  const avgRangePct = rangeSum / Math.max(1, candles.length - 1) * 100;
  const winRate = signals ? reached010 / signals * 100 : 0;
  const score = signals < 3 ? 0 : winRate * (0.5 + 0.5 * Math.min(1, signals / 15)) * (reached075 ? 1 + reached075 / signals : 1);
  return { signals, winRate, reached075, reached010, stops, avgRangePct, score };
}

export class Scalper {
  constructor(engine) {
    this.e = engine; this.P = { ...SCALP_DEFAULTS, ...store.get('scalpParams', {}) };
    this.enabled = store.get('scalpOn', false);
    this.trade = store.get('scalpTrade', null);       // the one open scalper trade
    this.coin = store.get('scalpCoin', null); this.auto = store.get('scalpAuto', true);
    this.scan = []; this.market = null; this.lastEntryCandle = 0; this.status = 'off'; this.busy = false;
  }
  save() { store.set('scalpOn', this.enabled); store.set('scalpTrade', this.trade); store.set('scalpCoin', this.coin); store.set('scalpAuto', this.auto); }

  today() {
    const d = new Date().toISOString().slice(0, 10);
    const h = this.e.history.filter(x => x.kind === 'close' && x.ruleId === 'scalper' && new Date(x.t).toISOString().slice(0, 10) === d);
    return { trades: h.length, wins: h.filter(x => x.net > 0).length, net: h.reduce((s, x) => s + x.net, 0),
      stops: h.filter(x => x.net < 0).length, maxUsed: this.e.history.filter(x => x.kind === 'open' && x.scalpType === 'max' && new Date(x.t).toISOString().slice(0, 10) === d).length };
  }

  async start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick().catch(e => this.e.log('warn', 'Scalper: ' + e.message)), 300);
    this.scanTimer = setInterval(() => this.enabled && this.auto && this.runScan().catch(e => this.e.log('warn', 'Scanner: ' + e.message)), this.P.scanEverySec * 1000);
    if (this.enabled) await this.prepare();
  }
  async setEnabled(on) {
    this.enabled = on; this.save();
    if (on) await this.prepare(); else this.status = 'off';
    this.e.emit('scalper', this);
  }
  async prepare() {
    if (this.auto && (!this.coin || !this.scan.length)) await this.runScan();
    if (this.coin) await this.watch(this.coin);
  }
  async watch(symbol) {
    if (this.market?.symbol === symbol) return;
    if (this.trade && this.trade.symbol !== symbol) return;  // never switch coin with a trade open
    const old = this.market;
    let m = this.e.feedFor(symbol, '1m');
    if (!m) { m = new Market(); await m.load(symbol, '1m'); this.e.keepFeeds.set(symbol + '|1m', m); }
    this.market = m;
    if (old && old !== m && old !== this.e.market && this.e.keepFeeds.get(old.symbol + '|1m') === old) { old.stream?.close(); this.e.keepFeeds.delete(old.symbol + '|1m'); }
    this.coin = symbol; this.save(); this.e.emit('scalper', this);
  }

  async balance() {
    try { const b = await this.e.broker.balance(); if (b.total != null) return b.total; } catch {}
    return store.get('scalpManualBalance', 10);  // screen mode can't read Binance's balance
  }

  async runScan() {
    this.status = 'scanning';
    const info = await pub.exchangeInfo();
    const margin = marginForBalance(await this.balance(), this.P.marginTiers);
    const tick = await pub.tickersAll();
    const cands = tick.filter(t => info[t.symbol] && +t.quoteVolume >= this.P.minQuoteVolume && info[t.symbol].minNotional <= margin * this.P.leverage * 0.95)
      .sort((a, b) => +b.quoteVolume - +a.quoteVolume).slice(0, this.P.scanCoins);
    const out = [];
    for (const t of cands) {
      try { const k = await pub.klines(t.symbol, '1m', 500); k.pop(); out.push({ symbol: t.symbol, vol: +t.quoteVolume, ...scoreCoin(k, margin, this.P) }); } catch {}
    }
    out.sort((a, b) => b.score - a.score || b.vol - a.vol);
    this.scan = out; this.scanAt = Date.now();
    if (this.auto && out[0] && !this.trade) await this.watch(out[0].symbol);
    this.status = this.enabled ? 'watching' : 'off';
    this.e.emit('scalper', this);
    return out;
  }

  async tick() {
    if (this.busy) return;
    // Manage the open trade even when the scalper is switched off, so it still exits in profit.
    if (this.trade) return this.manage();
    if (!this.enabled || !this.e.running || !this.market || this.market.candles.length < 20) return;
    const td = this.today();
    if (td.stops >= this.P.maxStopsPerDay) { this.status = `paused for today: ${td.stops} stop-outs`; return; }
    if (this.e.positions.some(p => p.symbol === this.market.symbol)) { this.status = 'waiting: another position is open on this coin'; return; }
    const m = this.market, cur = m.candles.at(-1);
    const sec = (Date.now() - cur.t) / 1000;
    if (cur.t === this.lastEntryCandle || sec < 3 || sec > this.P.enterWithinSec) { this.status = 'watching ' + m.symbol; return; }
    const sig = signal({ candles: m.candles, flowPct: m.flow(30).buyPct, bookRatio: m.imbalance().ratio, recovering: td.net < 0, maxLeft: this.P.maxEffortPerDay - td.maxUsed }, this.P);
    if (!sig) { this.status = `watching ${m.symbol} · run ${runAt(m.candles, m.candles.length - 2).len}`; return; }
    this.lastEntryCandle = cur.t;
    await this.enter(sig);
  }

  async enter(sig) {
    this.busy = true;
    try {
      const m = this.market, price = m.last, P = this.P;
      const margin = marginForBalance(await this.balance(), P.marginTiers);
      const liq = liquidationPrice(sig.side, price, P.leverage);
      const slPrice = price + (liq - price) * P.stopFraction;
      const o = { symbol: m.symbol, side: sig.side, margin, leverage: P.leverage, price, slPrice, tpPrice: null, ruleId: 'scalper' };
      this.e.log('order', `Scalper ${sig.type.toUpperCase()}: ${sig.run} ${sig.side === 'short' ? 'green' : 'red'} candles then a turn, ${sig.agree.toFixed(0)}% of flow agrees.`);
      const res = await this.e.openOrder(o, 'scalper ' + sig.type);
      this.e.history.at(-1).scalpType = sig.type; this.e.save();
      this.trade = { symbol: m.symbol, side: sig.side, type: sig.type, entry: res.fill || price, qty: res.qty || (margin * P.leverage) / price,
        margin, slPrice, candleT: m.candles.at(-1).t, openedAt: Date.now(), peak: -Infinity };
      this.save(); this.e.emit('scalper', this);
    } finally { this.busy = false; }
  }

  async manage() {
    const t = this.trade;
    const pos = this.e.positions.find(p => p.symbol === t.symbol && p.side === t.side);
    if (!pos && Date.now() - t.openedAt > 8000) {   // closed elsewhere (stop hit on Binance, or by hand)
      this.e.log('closed', `Scalper ${t.side} ${t.symbol} is no longer open (stop loss or closed by hand).`);
      if (this.e.mode.startsWith('api')) this.e.history.push({ kind: 'close', mode: this.e.mode, symbol: t.symbol, side: t.side, entry: t.entry,
        exit: t.slPrice, net: netPnl(t.side, t.entry, t.slPrice, t.qty, this.P.feeRate), ruleId: 'scalper', why: 'stop (on Binance)', t: Date.now() });
      this.trade = null; this.save(); this.e.save(); this.e.emit('scalper', this); return;
    }
    const m = this.market?.symbol === t.symbol ? this.market : this.e.feedFor(t.symbol, '1m');
    if (!m || !m.last) return;
    const net = netPnl(t.side, t.entry, m.last, t.qty, this.P.feeRate);
    t.net = net;
    const why = exitDecision(t, net, Date.now(), m.candles.at(-1).t, this.P);
    this.status = `${t.type.toUpperCase()} ${t.side} ${t.symbol} · net ${net >= 0 ? '+' : ''}${net.toFixed(2)} USDT`;
    if (!why || !pos) return;
    this.busy = true;
    try { await this.e.closePosition(t.symbol, t.side, 100, 'scalper ' + why); this.trade = null; this.save(); this.e.emit('scalper', this); }
    finally { this.busy = false; }
  }
}
