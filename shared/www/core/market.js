// Live view of one coin: candles, order book, trade flow and mark price.
import { pub, MarketStream } from './binance.js';

export class Market {
  constructor() {
    this.symbol = null; this.interval = '1m';
    this.candles = []; this.book = { bids: [], asks: [] }; this.trades = [];
    this.mark = null; this.last = null; this.funding = null; this.status = 'idle';
    this.listeners = new Set(); this.stream = null;
  }
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(type, data) { for (const fn of this.listeners) { try { fn(type, data); } catch (e) { console.error(e); } } }

  async load(symbol, interval = this.interval) {
    this.stream?.close();
    this.symbol = symbol.toUpperCase(); this.interval = interval;
    this.candles = await pub.klines(this.symbol, interval, 500);
    this.candles[this.candles.length - 1].closed = false;
    this.last = this.candles.at(-1).c;
    try { const p = await pub.premium(this.symbol); this.mark = +p.markPrice; this.funding = +p.lastFundingRate; } catch {}
    this.trades = [];
    this.stream = new MarketStream(this.symbol, interval, {
      kline: k => this._onKline(k),
      depth: d => { this.book = d; this.emit('depth', d); },
      trade: t => this._onTrade(t),
      mark: m => { this.mark = m.mark; this.funding = m.funding; this.emit('mark', m); },
      status: s => { this.status = s; this.emit('status', s); },
    });
    this.stream.open();
    this.emit('load', this.symbol);
  }

  _onKline(k) {
    const last = this.candles.at(-1);
    if (last && last.t === k.t) Object.assign(last, k);
    else { this.candles.push(k); if (this.candles.length > 1000) this.candles.shift(); }
    this.last = k.c;
    this.emit('kline', k);
    if (k.closed) this.emit('candleClosed', k);
  }

  _onTrade(t) {
    this.trades.push(t); this.last = t.p;
    const cutoff = t.t - 5 * 60 * 1000;
    while (this.trades.length && this.trades[0].t < cutoff) this.trades.shift();
    this.emit('trade', t);
  }

  // Taker flow over the last `sec` seconds. buyPct = share of volume from aggressive buyers.
  flow(sec = 60) {
    const now = this.trades.at(-1)?.t || Date.now();
    let buy = 0, sell = 0, n = 0;
    for (let i = this.trades.length - 1; i >= 0; i--) {
      const t = this.trades[i]; if (t.t < now - sec * 1000) break;
      const val = t.p * t.q; if (t.buyerMaker) sell += val; else buy += val; n++;
    }
    const tot = buy + sell;
    return { buy, sell, delta: buy - sell, buyPct: tot ? (buy / tot) * 100 : 50, count: n };
  }

  // Order book pressure: bid value / ask value within `pct`% of mid.
  imbalance(pct = 0.5) {
    const { bids, asks } = this.book; if (!bids.length || !asks.length) return { ratio: 1, bidVal: 0, askVal: 0, spread: 0 };
    const mid = (bids[0][0] + asks[0][0]) / 2, lo = mid * (1 - pct / 100), hi = mid * (1 + pct / 100);
    const bidVal = bids.filter(b => b[0] >= lo).reduce((s, b) => s + b[0] * b[1], 0);
    const askVal = asks.filter(a => a[0] <= hi).reduce((s, a) => s + a[0] * a[1], 0);
    return { ratio: askVal ? bidVal / askVal : 1, bidVal, askVal, spread: asks[0][0] - bids[0][0], mid };
  }

  // Biggest resting orders ("walls") near price.
  walls(n = 2) {
    const top = arr => [...arr].sort((a, b) => b[1] * b[0] - a[1] * a[0]).slice(0, n);
    return { bids: top(this.book.bids), asks: top(this.book.asks) };
  }

  // Plain-language read of what the coin is doing right now.
  describe() {
    const c = this.candles; if (c.length < 30) return 'Not enough data yet.';
    const closes = c.map(x => x.c);
    const ch = n => ((closes.at(-1) / closes.at(-1 - n) - 1) * 100);
    const f = this.flow(60), im = this.imbalance();
    const trend = ch(20) > 0.3 ? 'up-trend' : ch(20) < -0.3 ? 'down-trend' : 'ranging';
    return `${this.symbol} ${this.interval}: ${trend}, ${ch(1).toFixed(2)}% last candle, ${ch(20).toFixed(2)}% over 20 candles. ` +
      `Taker flow 60s: ${f.buyPct.toFixed(0)}% buys. Book bid/ask ratio ±0.5%: ${im.ratio.toFixed(2)}.`;
  }
}
