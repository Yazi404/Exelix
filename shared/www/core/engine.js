// The trading engine: runs the user's rules, enforces limits, places/closes orders, tracks PnL.
import { Market } from './market.js';
import { PaperBroker, ApiBroker, ScreenBroker } from './brokers.js';
import { evalAll, makeCtx, describeRule } from './rules.js';
import { checkRule, improve } from './backtest.js';
import { pub } from './binance.js';
import { store, vault } from './vault.js';
import { ScreenDriver } from './screen.js';
import { Scalper } from './scalper.js';

export const DEFAULT_LIMITS = {
  maxMarginPerOrder: 20,      // USDT of margin (cost) per order
  maxPositionValue: 400,      // USDT position value (margin x leverage) per order
  maxLeverage: 20,
  maxOpenPositions: 2,
  maxDailyLoss: 30,           // USDT; bot pauses itself for the day when reached
  maxOrdersPerDay: 20,
  requireStop: true,          // every order gets a stop loss
  require77: true,            // rules must pass the 77% rule + second check before trading real money
  confirmChatOrders: true,    // orders typed in chat wait for "yes"
  allowedSymbols: [],         // empty = any
};
export const DEFAULT_TRADE = { leverage: 10, margin: 10, tpPct: 1.5, slPct: 0.75 };

const today = () => new Date().toISOString().slice(0, 10);

export class Engine {
  constructor(native) {
    this.native = native || null;
    this.market = new Market();
    this.feeds = new Map();         // symbol|interval -> Market for rules on other coins
    this.rules = store.get('rules', []);
    this.limits = { ...DEFAULT_LIMITS, ...store.get('limits', {}) };
    this.tradeDefaults = { ...DEFAULT_TRADE, ...store.get('tradeDefaults', {}) };
    this.mode = store.get('mode', 'paper');   // api | api-demo | screen | paper
    this.running = store.get('running', false);
    this.history = store.get('history', []);
    this.positions = [];
    this.listeners = new Set();
    this.driver = new ScreenDriver(native, m => this.log('screen', m));
    this.lastSignal = {}; this.pending = new Set(); this.marks = {};
    this.broker = new PaperBroker();
    this.keepFeeds = new Map();   // feeds other parts (the Scalper) need, key -> Market
    this.scalper = new Scalper(this);
  }

  on(fn) { this.listeners.add(fn); }
  emit(t, d) { for (const f of this.listeners) try { f(t, d); } catch (e) { console.error(e); } }
  log(kind, msg) { this.emit('log', { kind, msg, t: Date.now() }); }

  save() {
    store.set('rules', this.rules); store.set('limits', this.limits); store.set('mode', this.mode);
    store.set('running', this.running); store.set('history', this.history.slice(-1000)); store.set('tradeDefaults', this.tradeDefaults);
  }

  async setMode(mode) {
    if (mode === 'api' || mode === 'api-demo') {
      const k = vault.secret(mode === 'api' ? 'apiKey' : 'demoKey'), s = vault.secret(mode === 'api' ? 'apiSecret' : 'demoSecret');
      if (!k || !s) throw new Error('Add your Binance API key and secret in Settings first.');
      const b = new ApiBroker({ apiKey: k, apiSecret: s, demo: mode === 'api-demo' });
      await b.init(); this.broker = b;
    } else if (mode === 'screen') {
      if (!this.driver.available()) throw new Error('Screen control is not available here. On Android, turn on the Exelix accessibility service; on Windows, use the desktop app.');
      this.broker = new ScreenBroker(this.driver);
    } else this.broker = new PaperBroker();
    this.mode = mode; this.save(); this.emit('mode', mode);
    await this.refreshPositions();
  }
  isReal() { return this.mode === 'api' || this.mode === 'screen'; }

  async start(symbol = 'BTCUSDT', interval = '1m') {
    try { await this.setMode(this.mode); } catch (e) { this.log('warn', e.message + ' Using paper mode.'); await this.setMode('paper'); }
    await this.market.load(symbol, interval);
    this.market.on((t) => { if (t === 'trade' || t === 'mark' || t === 'kline') this.onTick(); });
    this.syncFeeds();
    setInterval(() => this.refreshPositions().catch(e => this.log('warn', e.message)), this.mode.startsWith('api') ? 3000 : 1000);
    setInterval(() => this.evaluate(), 1000);
    await this.scalper.start();
  }

  // ---- data feeds for every active rule's coin/interval ----
  feedFor(symbol, interval) {
    if (this.market.symbol === symbol && this.market.interval === interval) return this.market;
    return this.feeds.get(symbol + '|' + interval) || this.keepFeeds.get(symbol + '|' + interval) || null;
  }
  syncFeeds() {
    const need = new Set(this.rules.filter(r => r.active).map(r => r.symbol + '|' + r.interval));
    for (const [k, m] of this.feeds) if (!need.has(k)) { m.stream?.close(); this.feeds.delete(k); }
    for (const k of need) {
      const [s, iv] = k.split('|');
      if (this.feedFor(s, iv) || this.feeds.has(k)) continue;
      const m = new Market(); this.feeds.set(k, m); m.load(s, iv).catch(e => this.log('warn', `Feed ${k}: ${e.message}`));
    }
  }
  priceOf(symbol) {
    if (this.market.symbol === symbol) return this.market.last;
    for (const m of [...this.feeds.values(), ...this.keepFeeds.values()]) if (m.symbol === symbol) return m.last;
    return this.marks[symbol] ?? null;
  }

  // ---- positions & PnL ----
  async refreshPositions() {
    const marks = {}; if (this.market.symbol) marks[this.market.symbol] = this.market.mark || this.market.last;
    for (const m of [...this.feeds.values(), ...this.keepFeeds.values()]) marks[m.symbol] = m.mark || m.last;
    this.marks = { ...this.marks, ...marks };
    this.positions = await this.broker.positions(this.marks);
    this.emit('positions', this.positions);
  }

  async onTick() {
    // App-side stops: paper/screen always, API only if Binance refused the protective orders.
    for (const p of this.positions) {
      if (!p.appStops) continue;
      const px = this.priceOf(p.symbol); if (!px) continue;
      const dir = p.side === 'long' ? 1 : -1;
      if (p.sl && (px - p.sl) * dir <= 0) await this.closePosition(p.symbol, p.side, 100, 'stop loss');
      else if (p.tp && (px - p.tp) * dir >= 0) await this.closePosition(p.symbol, p.side, 100, 'take profit');
    }
  }

  // ---- the rule loop ----
  async evaluate() {
    if (!this.running) return;
    if (this.dailyLoss() >= this.limits.maxDailyLoss) {
      this.running = false; this.save(); this.emit('running', false);
      this.log('warn', `Daily loss limit (${this.limits.maxDailyLoss} USDT) reached. Bot paused until you resume it.`); return;
    }
    for (const r of this.rules.filter(x => x.active)) {
      const m = this.feedFor(r.symbol, r.interval); if (!m || m.candles.length < 60) continue;
      const pos = this.positions.find(p => p.symbol === r.symbol && p.side === r.side);
      const closedIdx = m.candles.length - 2; // last fully closed candle
      const ctx = makeCtx(m.candles, { market: m, livePrice: m.last });
      if (pos && pos.ruleId === r.id && r.exit?.length && evalAll(r.exit, ctx, closedIdx)) {
        await this.closePosition(r.symbol, r.side, 100, `exit rule ${r.id}`); continue;
      }
      if (pos || this.pending.has(r.id)) continue;
      const sigKey = r.id + ':' + m.candles[closedIdx].t;
      if (this.lastSignal[r.id] === sigKey) continue;
      if (this.tradesToday(r.id) >= r.maxTradesPerDay) continue;
      if (!evalAll(r.entry, ctx, closedIdx)) continue;
      this.lastSignal[r.id] = sigKey;
      const order = this.buildOrder({ symbol: r.symbol, side: r.side, margin: r.margin, leverage: r.leverage, tpPct: r.tpPct, slPct: r.slPct, ruleId: r.id });
      if (r.askFirst) { this.emit('ask', { order, rule: r, text: `Rule ${r.id} wants to ${r.side} ${r.symbol}. ${this.orderText(order)}` }); continue; }
      this.pending.add(r.id);
      this.openOrder(order, `rule ${r.id}`).catch(e => this.log('error', `Rule ${r.id}: ${e.message}`)).finally(() => this.pending.delete(r.id));
    }
  }

  buildOrder(o) {
    const price = o.limitPrice || this.priceOf(o.symbol);
    const dir = o.side === 'long' ? 1 : -1;
    const tpPrice = o.tpPrice || (o.tpPct ? price * (1 + dir * o.tpPct / 100) : null);
    let slPrice = o.slPrice || (o.slPct ? price * (1 - dir * o.slPct / 100) : null);
    if (!slPrice && this.limits.requireStop) slPrice = price * (1 - dir * this.tradeDefaults.slPct / 100);
    return { ...o, price, tpPrice, slPrice };
  }
  orderText(o) {
    return `${o.side.toUpperCase()} ${o.symbol} · ${o.margin} USDT margin × ${o.leverage}x = ${(o.margin * o.leverage).toFixed(2)} USDT · ` +
      `entry ≈ ${fmt(o.limitPrice || o.price)}${o.tpPrice ? ' · TP ' + fmt(o.tpPrice) : ''}${o.slPrice ? ' · SL ' + fmt(o.slPrice) : ''} · via ${modeName(this.mode)}`;
  }

  // Every order passes here. Nothing can bypass these limits.
  riskCheck(o) {
    const L = this.limits, errs = [];
    if (!o.price) errs.push('No live price for ' + o.symbol + ' yet.');
    if (o.margin > L.maxMarginPerOrder) errs.push(`Margin ${o.margin} USDT is over your per-order limit of ${L.maxMarginPerOrder} USDT.`);
    if (o.margin * o.leverage > L.maxPositionValue) errs.push(`Position value ${(o.margin * o.leverage).toFixed(2)} USDT is over your limit of ${L.maxPositionValue} USDT.`);
    if (o.leverage > L.maxLeverage) errs.push(`Leverage ${o.leverage}x is over your limit of ${L.maxLeverage}x.`);
    if (o.margin <= 0 || o.leverage < 1) errs.push('Amount and leverage must be positive.');
    if (!o.add && this.positions.length >= L.maxOpenPositions) errs.push(`You already have ${this.positions.length} open positions (limit ${L.maxOpenPositions}).`);
    if (this.ordersToday() >= L.maxOrdersPerDay) errs.push(`Daily order limit (${L.maxOrdersPerDay}) reached.`);
    if (this.dailyLoss() >= L.maxDailyLoss) errs.push(`Daily loss limit (${L.maxDailyLoss} USDT) reached.`);
    if (L.allowedSymbols.length && !L.allowedSymbols.includes(o.symbol)) errs.push(`${o.symbol} is not in your allowed coins.`);
    if (L.requireStop && !o.slPrice) errs.push('A stop loss is required.');
    if (o.slPrice) {
      const liq = o.liq ?? (o.side === 'long' ? o.price * (1 - 1 / o.leverage + 0.005) : o.price * (1 + 1 / o.leverage - 0.005));
      if (o.side === 'long' ? o.slPrice <= liq : o.slPrice >= liq) errs.push(`Stop ${fmt(o.slPrice)} is past the liquidation price ≈ ${fmt(liq)}. Use a closer stop or lower leverage.`);
      if (o.side === 'long' ? o.slPrice >= o.price : o.slPrice <= o.price) errs.push('Stop loss is on the wrong side of the entry price.');
    }
    if (o.ruleId && this.isReal() && L.require77) {
      const r = this.rules.find(x => x.id === o.ruleId);
      if (r && !r.check?.passed) errs.push(`Rule ${r.id} has not passed the 77% rule + second check, so it cannot trade real money.`);
    }
    return errs;
  }

  async openOrder(o, why = 'chat') {
    if (this.isReal() && !vault.isUnlocked()) throw new Error('App is locked.');
    const errs = this.riskCheck(o);
    if (errs.length) { this.log('blocked', errs.join(' ')); throw new Error(errs.join(' ')); }
    this.log('order', `${o.add ? 'Adding to' : 'Opening'} ${this.orderText(o)} (${why})`);
    const res = await this.broker.open(o);
    this.history.push({ kind: 'open', add: !!o.add, mode: this.mode, symbol: o.symbol, side: o.side, entry: res.fill, margin: o.margin, leverage: o.leverage, ruleId: o.ruleId || null, t: Date.now() });
    this.save();
    if (res.appStops && this.mode.startsWith('api')) this.log('warn', 'Binance did not accept the protective TP/SL orders. Exelix will watch the price and close the position itself, but only while the app is running.');
    this.log('filled', `${o.side.toUpperCase()} ${o.symbol} filled at ${fmt(res.fill)}`);
    await this.refreshPositions(); this.emit('trade', res);
    return res;
  }

  async closePosition(symbol, side, pct = 100, why = 'chat') {
    const pos = this.positions.find(p => p.symbol === symbol && (!side || p.side === side));
    if (!pos) throw new Error(`No open position on ${symbol}.`);
    if (this._closing?.has(symbol + pos.side)) return;
    (this._closing ||= new Set()).add(symbol + pos.side);
    try {
      const res = await this.broker.close(symbol, pos.side, pct, this.priceOf(symbol));
      const rec = { kind: 'close', mode: this.mode, symbol, side: pos.side, entry: res.entry ?? pos.entry, exit: res.fill, net: res.net, pct, ruleId: res.ruleId ?? pos.ruleId, why, t: Date.now() };
      this.history.push(rec);
      const r = this.rules.find(x => x.id === rec.ruleId);
      if (r && pct >= 100) { r.stats.trades++; if (rec.net > 0) r.stats.wins++; r.stats.pnl += rec.net; }
      this.save();
      this.log('closed', `Closed ${pct}% ${pos.side} ${symbol} at ${fmt(res.fill)} · PnL ${rec.net >= 0 ? '+' : ''}${rec.net.toFixed(2)} USDT (${why})`);
      await this.refreshPositions(); this.emit('trade', rec);
      if (r && r.stats.trades > 0 && r.stats.trades % 5 === 0) this.emit('suggestImprove', r);
      return rec;
    } finally { this._closing.delete(symbol + pos.side); }
  }
  async closeAll(why = 'chat') { for (const p of [...this.positions]) await this.closePosition(p.symbol, p.side, 100, why); }

  // ---- stats ----
  todays() { const d = today(); return this.history.filter(h => new Date(h.t).toISOString().slice(0, 10) === d && h.mode === this.mode); }
  dailyLoss() { const pnl = this.todays().filter(h => h.kind === 'close').reduce((s, h) => s + h.net, 0); return Math.max(0, -pnl); }
  ordersToday() { return this.todays().filter(h => h.kind === 'open').length; }
  tradesToday(ruleId) { return this.todays().filter(h => h.kind === 'open' && h.ruleId === ruleId).length; }
  stats(mode = this.mode) {
    const c = this.history.filter(h => h.kind === 'close' && h.mode === mode);
    const wins = c.filter(h => h.net > 0).length;
    return { trades: c.length, wins, winRate: c.length ? wins / c.length * 100 : 0, pnl: c.reduce((s, h) => s + h.net, 0) };
  }

  // ---- rules ----
  async testRule(rule) {
    const candles = await pub.history(rule.symbol, rule.interval, 3000);
    const res = checkRule(rule, candles);
    rule.check = { passed: res.passed, winRate: res.all.winRate, trades: res.all.trades, net: res.all.net, oosWin: res.outSample.winRate, oosNet: res.outSample.net, at: Date.now(), candles: candles.length };
    return res;
  }
  async improveRule(rule) {
    const candles = await pub.history(rule.symbol, rule.interval, 3000);
    return improve(rule, candles);
  }
  addRule(r) { this.rules.push(r); this.save(); this.syncFeeds(); this.emit('rules', this.rules); }
  updateRule(r) { const i = this.rules.findIndex(x => x.id === r.id); if (i >= 0) this.rules[i] = r; this.save(); this.syncFeeds(); this.emit('rules', this.rules); }
  deleteRule(id) { this.rules = this.rules.filter(r => r.id !== id); this.save(); this.syncFeeds(); this.emit('rules', this.rules); }
  describe(r) { return describeRule(r); }
}

export const fmt = v => v == null || isNaN(v) ? '-' : (Math.abs(v) >= 1000 ? v.toLocaleString('en-US', { maximumFractionDigits: 2 }) : Math.abs(v) >= 1 ? v.toFixed(4).replace(/0+$/, '').replace(/\.$/, '') : v.toPrecision(5));
export const modeName = m => ({ api: 'Binance API (real money)', 'api-demo': 'Binance demo (test money)', screen: 'screen taps/clicks (real money)', paper: 'paper (fake money)' })[m] || m;
