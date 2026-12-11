// Three ways to execute: Binance API (live), screen taps/clicks (live, via the Binance app or website), paper.
import { FuturesAccount, pub, roundStep, roundTick } from './binance.js';
import { liquidationPrice } from './calc.js';
import { store } from './vault.js';

const FEE = 0.0005;
const key = (s, side) => `${s}:${side}`;

function mkPos(p, mark) {
  const dir = p.side === 'long' ? 1 : -1, m = mark ?? p.entry;
  const gross = (m - p.entry) * p.qty * dir;
  const net = gross - (p.entry * p.qty + m * p.qty) * FEE;
  return { ...p, mark: m, pnl: net, roe: p.margin ? (net / p.margin) * 100 : 0 };
}


function openLocal(positions, o) {
  const k = key(o.symbol, o.side);
  if (positions[k] && o.add) {   // averaging down: one position, new average entry
    const p = positions[k], q = (o.margin * o.leverage) / o.price;
    p.entry = (p.entry * p.qty + o.price * q) / (p.qty + q); p.qty += q; p.margin += o.margin;
    if (o.slPrice) p.sl = o.slPrice; if (o.liq) p.liq = o.liq;
    return { ...p, fill: o.price, addedQty: q };
  }
  if (positions[k]) throw new Error(`Already have a ${o.side} on ${o.symbol}.`);
  const price = o.price, qty = (o.margin * o.leverage) / price;
  const p = { symbol: o.symbol, side: o.side, qty, entry: price, leverage: o.leverage, margin: o.margin,
    tp: o.tpPrice, sl: o.slPrice, liq: o.liq ?? liquidationPrice(o.side, price, o.leverage), ruleId: o.ruleId || null, openedAt: Date.now(), appStops: true };
  positions[k] = p; return p;
}
function closeLocal(positions, symbol, side, pct, price) {
  const k = key(symbol, side), p = positions[k]; if (!p) throw new Error(`No ${side} position on ${symbol}.`);
  const q = p.qty * Math.min(pct, 100) / 100, dir = p.side === 'long' ? 1 : -1;
  const gross = (price - p.entry) * q * dir, exitFee = price * q * FEE, entryFee = p.entry * q * FEE;
  if (pct >= 100) delete positions[k]; else { p.qty -= q; p.margin *= (1 - pct / 100); }
  return { fill: price, gross, exitFee, net: gross - exitFee - entryFee, qty: q, entry: p.entry, ruleId: p.ruleId };
}

// ---------------- Paper ----------------
export class PaperBroker {
  constructor() { this.name = 'paper'; const s = store.get('paper', null) || { balance: 1000, positions: {} }; this.s = s; }
  save() { store.set('paper', this.s); }
  reset(balance = 1000) { this.s = { balance, positions: {} }; this.save(); }
  async balance() {
    const used = Object.values(this.s.positions).reduce((a, p) => a + p.margin, 0);
    return { total: this.s.balance, available: this.s.balance - used };
  }
  async open(o) {
    const b = await this.balance(); if (o.margin > b.available) throw new Error('Not enough paper balance.');
    const p = openLocal(this.s.positions, o);
    this.s.balance -= o.margin * o.leverage * FEE; this.save();
    return { ...p, fill: p.fill ?? p.entry };
  }
  async moveStop(symbol, side, sl) { const p = this.s.positions[key(symbol, side)]; if (p) { p.sl = sl; this.save(); } }
  async close(symbol, side, pct = 100, price) {
    const r = closeLocal(this.s.positions, symbol, side, pct, price);
    this.s.balance += r.gross - r.exitFee; this.save();
    return r;
  }
  async positions(marks = {}) { return Object.values(this.s.positions).map(p => mkPos(p, marks[p.symbol])); }
}

// ---------------- Binance API (live) ----------------
export class ApiBroker {
  constructor({ apiKey, apiSecret, demo, marginType = 'ISOLATED' }) {
    this.name = demo ? 'api-demo' : 'api'; this.acc = new FuturesAccount({ apiKey, apiSecret, demo });
    this.marginType = marginType; this.meta = store.get('liveMeta', {}); this.dual = null;
  }
  async init() {
    await this.acc.syncTime();
    const pm = await this.acc.positionMode(); this.dual = !!pm.dualSidePosition;
  }
  saveMeta() { store.set('liveMeta', this.meta); }
  async balance() {
    const b = await this.acc.balance(); const u = b.find(x => x.asset === 'USDT') || {};
    return { total: +u.balance || 0, available: +u.availableBalance || 0 };
  }
  async open(o) {
    const info = (await pub.exchangeInfo())[o.symbol]; if (!info) throw new Error(`${o.symbol} is not a tradable USDT perpetual.`);
    if (this.dual == null) await this.init();
    if (!o.add) {   // margin type and leverage can't change while a position is open
      await this.acc.setMarginType(o.symbol, o.marginType || this.marginType);
      await this.acc.setLeverage(o.symbol, o.leverage);
    }
    const price = o.limitPrice || o.price;
    let qty = roundStep((o.margin * o.leverage) / price, o.limitPrice ? info.step : info.mktStep);
    if (qty < info.minQty) throw new Error(`Order too small: ${qty} < min ${info.minQty} ${info.base}. Raise the amount.`);
    if (qty * price < info.minNotional) throw new Error(`Order value ${(qty * price).toFixed(2)} USDT is below Binance's minimum of ${info.minNotional} USDT.`);
    const side = o.side === 'long' ? 'BUY' : 'SELL';
    const p = { symbol: o.symbol, side, quantity: qty, newOrderRespType: 'RESULT', newClientOrderId: 'exelix_' + Date.now() };
    if (this.dual) p.positionSide = o.side === 'long' ? 'LONG' : 'SHORT';
    if (o.limitPrice) Object.assign(p, { type: 'LIMIT', price: roundTick(o.limitPrice, info.tick), timeInForce: 'GTC' });
    else p.type = 'MARKET';
    const res = await this.acc.order(p);
    const fill = +res.avgPrice || price;
    // Exchange-side protective orders so the stop works even if this app is closed.
    if (o.add) await this.acc.cancelAllAlgo(o.symbol);   // the stop moves to the new level after averaging down
    const appStops = await this.placeStops(o.symbol, o.side, o.slPrice, o.tpPrice, info);
    const prev = this.meta[key(o.symbol, o.side)] || {};
    this.meta[key(o.symbol, o.side)] = { ruleId: o.ruleId || prev.ruleId || null, tp: o.tpPrice, sl: o.slPrice, openedAt: prev.openedAt && o.add ? prev.openedAt : Date.now(), appStops };
    this.saveMeta();
    return { symbol: o.symbol, side: o.side, qty: +res.executedQty || qty, entry: fill, fill, leverage: o.leverage, margin: o.margin, appStops, status: res.status };
  }
  async placeStops(symbol, side, sl, tp, info) {
    info ||= (await pub.exchangeInfo())[symbol];
    let appStops = false; const exits = side === 'long' ? 'SELL' : 'BUY';
    for (const [type, trig] of [['STOP_MARKET', sl], ['TAKE_PROFIT_MARKET', tp]]) {
      if (!trig) continue;
      try {
        const a = { symbol, side: exits, type, triggerPrice: roundTick(trig, info.tick), closePosition: 'true', workingType: 'MARK_PRICE' };
        if (this.dual) a.positionSide = side === 'long' ? 'LONG' : 'SHORT';
        await this.acc.algoOrder(a);
      } catch (e) { appStops = true; console.warn('protective order failed', e); }
    }
    return appStops;
  }
  async moveStop(symbol, side, sl) {
    await this.acc.cancelAllAlgo(symbol);
    const appStops = await this.placeStops(symbol, side, sl, null);
    const m = this.meta[key(symbol, side)] ||= {}; m.sl = sl; m.appStops = appStops; this.saveMeta();
  }
  async close(symbol, side, pct = 100) {
    const info = (await pub.exchangeInfo())[symbol];
    if (this.dual == null) await this.init();
    const all = await this.acc.positions(symbol);
    const pos = all.find(x => +x.positionAmt !== 0 && (this.dual ? x.positionSide === (side === 'long' ? 'LONG' : 'SHORT') : (side === 'long' ? +x.positionAmt > 0 : +x.positionAmt < 0)));
    if (!pos) throw new Error(`No open ${side} on ${symbol} at Binance.`);
    const amt = Math.abs(+pos.positionAmt); const qty = pct >= 100 ? amt : roundStep(amt * pct / 100, info.mktStep);
    const p = { symbol, side: side === 'long' ? 'SELL' : 'BUY', type: 'MARKET', quantity: qty, newOrderRespType: 'RESULT' };
    if (this.dual) p.positionSide = side === 'long' ? 'LONG' : 'SHORT'; else p.reduceOnly = 'true';
    const res = await this.acc.order(p);
    const fill = +res.avgPrice || +pos.markPrice; const entry = +pos.entryPrice, dir = side === 'long' ? 1 : -1;
    const net = (fill - entry) * qty * dir - (entry + fill) * qty * FEE;
    const meta = this.meta[key(symbol, side)] || {};
    if (pct >= 100) { await this.acc.cancelAllAlgo(symbol); delete this.meta[key(symbol, side)]; this.saveMeta(); }
    return { fill, net, qty, entry, ruleId: meta.ruleId };
  }
  async positions() {
    const all = await this.acc.positions();
    return all.filter(x => +x.positionAmt !== 0).map(x => {
      const amt = +x.positionAmt, side = x.positionSide === 'LONG' ? 'long' : x.positionSide === 'SHORT' ? 'short' : amt > 0 ? 'long' : 'short';
      const meta = this.meta[key(x.symbol, side)] || {};
      const margin = +x.isolatedMargin || +x.initialMargin || 0, pnl = +x.unRealizedProfit;
      const entry = +x.entryPrice, notional = Math.abs(+x.notional);
      return { symbol: x.symbol, side, qty: Math.abs(amt), entry, mark: +x.markPrice, pnl, margin,
        roe: margin ? (pnl / margin) * 100 : 0, liq: +x.liquidationPrice, leverage: margin ? Math.round(notional / margin) : null,
        tp: meta.tp, sl: meta.sl, ruleId: meta.ruleId, openedAt: meta.openedAt, appStops: !!meta.appStops, external: !meta.openedAt };
    });
  }
}

// ---------------- Screen (taps on Android / clicks on Windows) ----------------
// Executes the user's taught button map. It tracks positions it opened itself; if a read-only API key is set,
// the engine also shows Binance's real positions.
export class ScreenBroker extends PaperBroker {
  constructor(driver) {
    super(); this.name = 'screen'; this.driver = driver;
    this.s = store.get('screenPos', null) || { balance: 0, positions: {} };
  }
  save() { store.set('screenPos', this.s); }
  async balance() { return { total: null, available: null }; }
  async open(o) {
    await this.driver.run(o.side === 'long' ? 'open_long' : 'open_short', o);
    const p = openLocal(this.s.positions, o); this.save();
    return { ...p, fill: p.fill ?? p.entry };
  }
  async close(symbol, side, pct = 100, price) {
    await this.driver.run(pct >= 100 ? 'close_position' : 'close_partial', { symbol, side, pct });
    const r = closeLocal(this.s.positions, symbol, side, pct, price); this.save(); return r;
  }
}
