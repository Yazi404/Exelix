// Trading rules: the only way the bot opens trades by itself is through a rule the user wrote and confirmed.
import { series } from './indicators.js';

export const INTERVALS = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1d'];

// Conditions that need candle history only (these can be backtested).
export const CANDLE_CONDS = new Set(['price_above', 'price_below', 'cross_above_ema', 'cross_below_ema', 'above_ema',
  'below_ema', 'rsi_below', 'rsi_above', 'ema_cross_up', 'ema_cross_down', 'green_candles', 'red_candles',
  'volume_spike', 'change_above', 'change_below']);

export function evalCond(cond, ctx, i) {
  const c = ctx.candles, s = ctx.s;
  const close = c[i]?.c, prev = c[i - 1]?.c;
  if (close == null) return false;
  switch (cond.k) {
    case 'price_above': return (ctx.livePrice ?? close) > cond.v;
    case 'price_below': return (ctx.livePrice ?? close) < cond.v;
    case 'cross_above_ema': { const e = s.ema(cond.n); return prev <= e[i - 1] && close > e[i]; }
    case 'cross_below_ema': { const e = s.ema(cond.n); return prev >= e[i - 1] && close < e[i]; }
    case 'above_ema': return close > s.ema(cond.n)[i];
    case 'below_ema': return close < s.ema(cond.n)[i];
    case 'rsi_below': return s.rsi(cond.n || 14)[i] < cond.v;
    case 'rsi_above': return s.rsi(cond.n || 14)[i] > cond.v;
    case 'ema_cross_up': { const f = s.ema(cond.fast), l = s.ema(cond.slow); return f[i - 1] <= l[i - 1] && f[i] > l[i]; }
    case 'ema_cross_down': { const f = s.ema(cond.fast), l = s.ema(cond.slow); return f[i - 1] >= l[i - 1] && f[i] < l[i]; }
    case 'green_candles': { for (let j = 0; j < cond.n; j++) { const k = c[i - j]; if (!k || k.c <= k.o) return false; } return true; }
    case 'red_candles': { for (let j = 0; j < cond.n; j++) { const k = c[i - j]; if (!k || k.c >= k.o) return false; } return true; }
    case 'volume_spike': { const vs = s.volSma(20)[i - 1]; return vs > 0 && c[i].v > vs * cond.v; }
    case 'change_above': { const b = c[i - (cond.bars || 5)]; return !!b && (close / b.c - 1) * 100 >= cond.v; }
    case 'change_below': { const b = c[i - (cond.bars || 5)]; return !!b && (close / b.c - 1) * 100 <= -Math.abs(cond.v); }
    // Live-only conditions (order book and taker flow). In backtests they count as "true" and are flagged.
    case 'flow_buy_above': return ctx.market ? ctx.market.flow(cond.sec || 60).buyPct > cond.v : !!ctx.backtest;
    case 'flow_sell_above': return ctx.market ? (100 - ctx.market.flow(cond.sec || 60).buyPct) > cond.v : !!ctx.backtest;
    case 'book_ratio_above': return ctx.market ? ctx.market.imbalance().ratio > cond.v : !!ctx.backtest;
    case 'book_ratio_below': return ctx.market ? ctx.market.imbalance().ratio < cond.v : !!ctx.backtest;
    default: return false;
  }
}

export function evalAll(conds, ctx, i) { return conds.length > 0 && conds.every(cd => evalCond(cd, ctx, i)); }

export function makeCtx(candles, extra = {}) { return { candles, s: series(candles), ...extra }; }

export function describeCond(c) {
  switch (c.k) {
    case 'price_above': return `price above ${c.v}`;
    case 'price_below': return `price below ${c.v}`;
    case 'cross_above_ema': return `candle closes above EMA ${c.n} (cross up)`;
    case 'cross_below_ema': return `candle closes below EMA ${c.n} (cross down)`;
    case 'above_ema': return `close above EMA ${c.n}`;
    case 'below_ema': return `close below EMA ${c.n}`;
    case 'rsi_below': return `RSI(${c.n || 14}) below ${c.v}`;
    case 'rsi_above': return `RSI(${c.n || 14}) above ${c.v}`;
    case 'ema_cross_up': return `EMA ${c.fast} crosses above EMA ${c.slow}`;
    case 'ema_cross_down': return `EMA ${c.fast} crosses below EMA ${c.slow}`;
    case 'green_candles': return `${c.n} green candles in a row`;
    case 'red_candles': return `${c.n} red candles in a row`;
    case 'volume_spike': return `volume above ${c.v}x its 20-candle average`;
    case 'change_above': return `price up ${c.v}% or more over ${c.bars || 5} candles`;
    case 'change_below': return `price down ${Math.abs(c.v)}% or more over ${c.bars || 5} candles`;
    case 'flow_buy_above': return `taker buys above ${c.v}% of volume (last ${c.sec || 60}s)`;
    case 'flow_sell_above': return `taker sells above ${c.v}% of volume (last ${c.sec || 60}s)`;
    case 'book_ratio_above': return `order book bids/asks above ${c.v}x`;
    case 'book_ratio_below': return `order book bids/asks below ${c.v}x`;
    default: return c.k;
  }
}

export function describeRule(r) {
  const ent = r.entry.map(describeCond).join(' AND ');
  const ex = r.exit?.length ? ` Also close when ${r.exit.map(describeCond).join(' AND ')}.` : '';
  return `${r.side.toUpperCase()} ${r.symbol} on ${r.interval} when ${ent}. ` +
    `${r.margin} USDT margin at ${r.leverage}x (${(r.margin * r.leverage).toFixed(2)} USDT position), ` +
    `take profit ${r.tpPct}%, stop loss ${r.slPct}% price move.${ex}` +
    `${r.askFirst ? ' Asks you before each order.' : ''} Max ${r.maxTradesPerDay} trades a day.`;
}

// ---------- Natural-language parser ----------
const COINS = ['btc', 'eth', 'bnb', 'sol', 'xrp', 'doge', 'ada', 'avax', 'link', 'dot', 'ltc', 'trx', 'ton', 'sui', 'pepe',
  'shib', 'arb', 'op', 'apt', 'near', 'atom', 'fil', 'inj', 'tia', 'sei', 'wif', 'bch', 'etc', 'uni', 'aave', 'xlm', 'hbar'];
const num = s => +String(s).replace(/,/g, '');

export function findSymbol(t, fallback) {
  const m = t.match(/\b([a-z0-9]{2,15})usdt\b/);
  if (m) return (m[1] + 'usdt').toUpperCase();
  for (const w of t.split(/[^a-z0-9]+/)) if (COINS.includes(w)) return (w + 'usdt').toUpperCase();
  return fallback;
}

function findInterval(t) {
  const m = t.match(/\b(?:on\s+(?:the\s+)?)?(\d{1,2})\s*(m|min|mins|minute|minutes|h|hr|hour|hours|d|day)\b(?!\s*%)/);
  if (!m) return null;
  const u = m[2][0] === 'm' ? 'm' : m[2][0] === 'h' ? 'h' : 'd';
  const iv = m[1] + u;
  return INTERVALS.includes(iv) ? iv : null;
}

function findSide(t) {
  if (/\b(long|buy)\b/.test(t)) return 'long';
  if (/\b(short|sell)\b/.test(t)) return 'short';
  return null;
}

function findMoney(t) {
  const lev = t.match(/(\d+(?:\.\d+)?)\s*x\b/);
  let m = t.match(/\$\s*(\d+(?:\.\d+)?)/) || t.match(/(\d+(?:\.\d+)?)\s*(?:usdt|usd|dollars?|bucks)\b/) ||
    t.match(/(?:margin|amount|with|use|risk)\s*(?:of\s*)?(\d+(?:\.\d+)?)\b(?!\s*(?:%|x))/);
  const size = t.match(/size\s*(?:of\s*)?\$?(\d+(?:\.\d+)?)/);
  return { leverage: lev ? num(lev[1]) : null, margin: m ? num(m[1]) : null, notional: size ? num(size[1]) : null };
}

function findTpSl(t, leverage) {
  const out = {};
  const grab = re => { const m = t.match(re); if (!m) return null;
    const v = num(m[1]); const roe = /roe|roi/.test(m[0]);
    return { v, pct: /%/.test(m[0]) || roe, roe }; };
  const tp = grab(/(?:tp|take\s*profit|target)\s*(?:at|of|=)?\s*\$?(\d[\d,]*(?:\.\d+)?)\s*%?\s*(?:roe|roi)?/);
  const sl = grab(/(?:sl|stop\s*loss|stop)\s*(?:at|of|=)?\s*\$?(\d[\d,]*(?:\.\d+)?)\s*%?\s*(?:roe|roi)?/);
  for (const [k, v] of [['tp', tp], ['sl', sl]]) {
    if (!v) continue;
    if (v.pct) out[k + 'Pct'] = v.roe && leverage ? v.v / leverage : v.v;
    else out[k + 'Price'] = v.v;
  }
  return out;
}

export function parseConditions(t) {
  const conds = []; let m;
  const R = (re, fn) => { const g = new RegExp(re.source, 'g'); while ((m = g.exec(t))) { const c = fn(m); if (c) conds.push(c); } };
  R(/ema\s*(\d+)\s*cross(?:es)?\s*(above|over|up|below|under|down)\s*(?:the\s*)?(?:ema\s*)?(\d+)/, m =>
    ({ k: /above|over|up/.test(m[2]) ? 'ema_cross_up' : 'ema_cross_down', fast: +m[1], slow: +m[3] }));
  R(/(?:price|close|candle|it)\s*(?:closes\s*)?cross(?:es)?\s*(above|over|up|below|under|down)\s*(?:the\s*)?ema\s*(\d+)/, m =>
    ({ k: /above|over|up/.test(m[1]) ? 'cross_above_ema' : 'cross_below_ema', n: +m[2] }));
  R(/(?:price|close|candle)\s*(?:is\s*|stays\s*|closes\s*)?(above|over|below|under)\s*(?:the\s*)?ema\s*(\d+)/, m =>
    ({ k: /above|over/.test(m[1]) ? 'above_ema' : 'below_ema', n: +m[2] }));
  R(/rsi\s*(?:\(?\s*(\d+)\s*\)?)?\s*(?:is\s*|goes\s*|drops\s*|gets\s*)?(below|under|<|above|over|>)\s*(\d+(?:\.\d+)?)/, m =>
    ({ k: /below|under|</.test(m[2]) ? 'rsi_below' : 'rsi_above', n: m[1] ? +m[1] : 14, v: +m[3] }));
  R(/price\s*(?:is\s*|goes\s*|breaks\s*|gets\s*)?(above|over|below|under)\s*\$?(\d[\d,]*(?:\.\d+)?)(?!\s*%)/, m =>
    ({ k: /above|over/.test(m[1]) ? 'price_above' : 'price_below', v: num(m[2]) }));
  R(/(\d+)\s*(green|red)\s*candles?/, m => ({ k: m[2] === 'green' ? 'green_candles' : 'red_candles', n: +m[1] }));
  R(/volume\s*(?:spike|is|goes)?\s*(?:above|over|>)?\s*(\d+(?:\.\d+)?)\s*x/, m => ({ k: 'volume_spike', v: +m[1] }));
  R(/(?:buy(?:ers|s)?|buying)\s*(?:flow|pressure|volume)?\s*(?:is\s*)?(?:above|over|>)\s*(\d+)\s*%/, m => ({ k: 'flow_buy_above', v: +m[1] }));
  R(/(?:sell(?:ers|s)?|selling)\s*(?:flow|pressure|volume)?\s*(?:is\s*)?(?:above|over|>)\s*(\d+)\s*%/, m => ({ k: 'flow_sell_above', v: +m[1] }));
  R(/(?:order\s*book|book|bids?\s*\/\s*asks?|imbalance)[a-z\s]{0,20}(above|over|>|below|under|<)\s*(\d+(?:\.\d+)?)/, m =>
    ({ k: /above|over|>/.test(m[1]) ? 'book_ratio_above' : 'book_ratio_below', v: +m[2] }));
  R(/(?:drops?|falls?|dumps?|down)\s*(\d+(?:\.\d+)?)\s*%(?:\s*(?:in|over)\s*(\d+)\s*candles?)?/, m =>
    ({ k: 'change_below', v: +m[1], bars: m[2] ? +m[2] : 5 }));
  R(/(?:pumps?|rises?|jumps?|up)\s*(\d+(?:\.\d+)?)\s*%(?:\s*(?:in|over)\s*(\d+)\s*candles?)?/, m =>
    ({ k: 'change_above', v: +m[1], bars: m[2] ? +m[2] : 5 }));
  return conds;
}

export function newRuleId() { return 'r' + Math.random().toString(36).slice(2, 8); }

// Returns a command object. ctx: {symbol, defaults:{leverage, margin, tpPct, slPct}}
export function parseCommand(text, ctx) {
  const raw = text.trim(); const t = raw.toLowerCase();
  const id = (t.match(/\b(?:rule|#)\s*([a-z0-9]+)/) || [])[1];
  if (/^(yes|confirm|ok|okay|go|do it|approve)\b/.test(t)) return { type: 'confirm', force: /anyway|force/.test(t) };
  if (/^(no|cancel|stop that|discard)\b/.test(t)) return { type: 'cancel' };
  if (/^(help|commands|\?)$/.test(t)) return { type: 'help' };
  if (/\b(stop|pause)\s*(the\s*)?(bot|trading|all rules|everything)\b|^pause$/.test(t)) return { type: 'pause' };
  if (/\b(resume|start)\s*(the\s*)?(bot|trading)\b|^resume$/.test(t)) return { type: 'resume' };
  if (/^(status|positions?|pnl|p&l|balance)\b/.test(t)) return { type: 'status' };
  if (/^(rules|list rules|my rules|strategies)\b/.test(t)) return { type: 'list' };
  if (/^(delete|remove)\s/.test(t) && id) return { type: 'delete', id };
  if (/^(disable|turn off)\s/.test(t) && id) return { type: 'toggle', id, active: false };
  if (/^(enable|turn on|activate)\s/.test(t) && id) return { type: 'toggle', id, active: true };
  if (/^(improve|optimi[sz]e|improvise|tune)\b/.test(t)) return { type: 'improve', id };
  if (/^(backtest|test)\b/.test(t)) return { type: 'backtest', id };
  if (/^adopt\b/.test(t)) return { type: 'adopt', n: +(t.match(/(\d+)/) || [0, 1])[1] };
  if (/^(calc|calculator)\b/.test(t)) return { type: 'calc' };
  if (/^scalp(er|ing)?\b|^scan\b/.test(t)) {
    if (/^scan\b|\bscan\b/.test(t)) return { type: 'scalper', op: 'scan' };
    if (/\b(on|start|go)\b/.test(t)) return { type: 'scalper', op: 'on' };
    if (/\b(off|stop)\b/.test(t)) return { type: 'scalper', op: 'off' };
    if (/\bauto\b/.test(t)) return { type: 'scalper', op: 'auto' };
    const bal = t.match(/balance\s*(\d+(?:\.\d+)?)/); if (bal) return { type: 'scalper', op: 'balance', v: +bal[1] };
    const sym = t.match(/\b(?:coin|use|on)\s+([a-z0-9]{2,15})\b/); if (sym) return { type: 'scalper', op: 'coin', symbol: (sym[1].endsWith('usdt') ? sym[1] : sym[1] + 'usdt').toUpperCase() };
    return { type: 'scalper', op: 'status' };
  }
  if (/^(watch|show|open|switch to|chart)\b/.test(t)) {
    return { type: 'watch', symbol: findSymbol(t, null), interval: findInterval(t) };
  }
  if (/^(how|what|why|explain|tell me|define)\b/.test(t) || /\?$/.test(t)) {
    if (/\b(market|chart|coin|flow|doing|going)\b/.test(t) && /\b(how|what)\b.*\b(is|'s)\b/.test(t) && !/\bwhat is (a |an )?(leverage|liquidation|funding)/.test(t))
      return { type: 'describe' };
    return { type: 'knowledge', q: t };
  }
  const lim = t.match(/^set\s+(max|limit)\s*(order|margin|leverage|positions?|daily loss|loss|trades?)\D*(\d+(?:\.\d+)?)/);
  if (lim) return { type: 'setlimit', what: lim[2], v: +lim[3] };
  if (/^close\b/.test(t)) {
    if (/\ball\b/.test(t)) return { type: 'close', all: true };
    const pct = t.match(/(\d+)\s*%/);
    return { type: 'close', symbol: findSymbol(t, ctx.symbol), pct: pct ? +pct[1] : 100 };
  }

  const side = findSide(t);
  const isRule = /^(when|if|whenever|every time|each time|rule:?)\b/.test(t) || /\b(when|whenever|if)\b.*\b(long|short|buy|sell)\b|\b(long|short|buy|sell)\b.*\b(when|whenever|if)\b/.test(t);
  if (!side) return { type: 'unknown', text: raw };

  const money = findMoney(t);
  const leverage = money.leverage ?? ctx.defaults.leverage;
  let margin = money.margin ?? ctx.defaults.margin;
  if (money.notional) margin = money.notional / leverage;
  const tpsl = findTpSl(t, leverage);
  const symbol = findSymbol(t, ctx.symbol);

  if (!isRule) {
    const lim2 = t.match(/\blimit\s*(?:at|@)?\s*\$?(\d[\d,]*(?:\.\d+)?)/);
    return { type: 'order', side, symbol, leverage, margin, limitPrice: lim2 ? num(lim2[1]) : null,
      tpPct: tpsl.tpPct ?? null, slPct: tpsl.slPct ?? null, tpPrice: tpsl.tpPrice ?? null, slPrice: tpsl.slPrice ?? null };
  }

  // Split "close/exit when ..." into exit conditions.
  const parts = t.split(/\b(?:exit|close(?:\s*it)?|get out)\s*(?:when|if)\b/);
  const entryText = parts[0].replace(/(?:tp|take\s*profit|target|sl|stop\s*loss|stop)\s*(?:at|of|=)?\s*\$?\d[\d,]*(?:\.\d+)?\s*%?/g, ' ');
  const entry = parseConditions(entryText);
  const exit = parts[1] ? parseConditions(parts[1]) : [];
  if (!entry.length) return { type: 'unknown', text: raw, why: 'I could not find an entry condition I understand.' };
  const tradesPerDay = t.match(/(?:max|up to|at most)\s*(\d+)\s*trades?/);
  return {
    type: 'rule',
    rule: {
      id: newRuleId(), name: raw.slice(0, 80), symbol, interval: findInterval(entryText) || ctx.interval || '5m', side,
      entry, exit, leverage, margin,
      tpPct: tpsl.tpPct ?? ctx.defaults.tpPct, slPct: tpsl.slPct ?? ctx.defaults.slPct,
      maxTradesPerDay: tradesPerDay ? +tradesPerDay[1] : 10, askFirst: /\bask me\b|\bconfirm (each|every|first)\b/.test(t),
      active: false, version: 1, createdAt: Date.now(), stats: { trades: 0, wins: 0, pnl: 0 }, source: raw,
    },
  };
}
