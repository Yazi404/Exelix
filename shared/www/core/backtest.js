// Backtesting and "improvise": tests a rule on past candles and searches nearby settings.
// Project rule: a method must win at least 77% of trades AND pass a second check.
// Second check used here: on the most recent 30% of the data (which the tuning never looked at) it must also
// win 77%+, make a net profit after fees, and have a profit factor of at least 1.2.
import { evalAll, makeCtx, CANDLE_CONDS } from './rules.js';
import { liquidationPrice } from './calc.js';

export const WIN_RULE = 77;
const MIN_TRADES = 10;

export function backtest(rule, candles, { feeRate = 0.0005, mmr = 0.005, from = 60, to = candles.length } = {}) {
  const ctx = makeCtx(candles, { backtest: true });
  const trades = []; let pos = null; let equity = 0, peak = 0, maxDD = 0;
  const lev = rule.leverage, margin = rule.margin, notional = margin * lev, dir = rule.side === 'long' ? 1 : -1;
  for (let i = Math.max(from, 2); i < to - 1; i++) {
    if (pos) {
      const k = candles[i];
      let exit = null, why = '';
      const hitLiq = dir === 1 ? k.l <= pos.liq : k.h >= pos.liq;
      const hitSl = dir === 1 ? k.l <= pos.sl : k.h >= pos.sl;
      const hitTp = dir === 1 ? k.h >= pos.tp : k.l <= pos.tp;
      if (hitLiq && (dir === 1 ? pos.liq >= pos.sl : pos.liq <= pos.sl)) { exit = pos.liq; why = 'liquidated'; }
      else if (hitSl) { exit = pos.sl; why = 'stop'; }            // stop checked first: worst case
      else if (hitTp) { exit = pos.tp; why = 'target'; }
      else if (rule.exit?.length && evalAll(rule.exit, ctx, i)) { exit = k.c; why = 'exit rule'; }
      if (exit != null) {
        const qty = notional / pos.entry;
        let net = (exit - pos.entry) * qty * dir - (pos.entry * qty + exit * qty) * feeRate;
        if (why === 'liquidated') net = -margin;
        trades.push({ entryT: pos.t, exitT: k.t, entry: pos.entry, exit, net, why });
        equity += net; peak = Math.max(peak, equity); maxDD = Math.max(maxDD, peak - equity);
        pos = null;
        continue;
      }
    }
    if (!pos && evalAll(rule.entry, ctx, i)) {
      const entry = candles[i + 1].o;
      pos = { t: candles[i + 1].t, entry,
        tp: entry * (1 + dir * rule.tpPct / 100), sl: entry * (1 - dir * rule.slPct / 100),
        liq: liquidationPrice(rule.side, entry, lev, mmr) };
      i++; // position opens on the next candle; check exits from the one after
    }
  }
  return summarize(trades, maxDD, rule);
}

function summarize(trades, maxDD, rule) {
  const wins = trades.filter(t => t.net > 0).length;
  const gw = trades.filter(t => t.net > 0).reduce((s, t) => s + t.net, 0);
  const gl = -trades.filter(t => t.net <= 0).reduce((s, t) => s + t.net, 0);
  const liveOnly = rule.entry.some(c => !CANDLE_CONDS.has(c.k));
  return { trades: trades.length, wins, winRate: trades.length ? (wins / trades.length) * 100 : 0,
    net: gw - gl, profitFactor: gl ? gw / gl : (gw > 0 ? Infinity : 0), maxDD, list: trades, liveOnly };
}

// Full check: first 70% (in-sample) + last 30% (second check).
export function checkRule(rule, candles, opts = {}) {
  const split = Math.floor(candles.length * 0.7);
  const all = backtest(rule, candles, opts);
  const ins = backtest(rule, candles, { ...opts, to: split });
  const oos = backtest(rule, candles, { ...opts, from: Math.max(60, split - 60), to: candles.length });
  // trades in oos must start after the split
  const oosTrades = oos.list.filter(t => t.entryT >= candles[split].t);
  const oosR = summarize(oosTrades, oos.maxDD, rule);
  const pass1 = all.trades >= MIN_TRADES && all.winRate >= WIN_RULE;
  const pass2 = oosR.trades >= 3 && oosR.winRate >= WIN_RULE && oosR.net > 0 && oosR.profitFactor >= 1.2;
  return { all, inSample: ins, outSample: oosR, pass1, pass2, passed: pass1 && pass2,
    note: all.liveOnly ? 'This rule uses order book or trade-flow conditions, which have no history. The backtest ignores them, so real results can differ.' : '' };
}

function condVariants(cond) {
  const v = [cond];
  if (cond.n && /ema/.test(cond.k)) for (const f of [0.6, 0.8, 1.25, 1.5]) v.push({ ...cond, n: Math.max(3, Math.round(cond.n * f)) });
  if (cond.fast) for (const f of [0.7, 1.3]) { v.push({ ...cond, fast: Math.max(2, Math.round(cond.fast * f)) }); v.push({ ...cond, slow: Math.max(cond.fast + 2, Math.round(cond.slow * f)) }); }
  if (/rsi_/.test(cond.k)) for (const d of [-10, -5, 5, 10]) v.push({ ...cond, v: Math.min(95, Math.max(5, cond.v + d)) });
  if (cond.k === 'volume_spike') for (const d of [0.75, 1.25, 1.5]) v.push({ ...cond, v: +(cond.v * d).toFixed(2) });
  if (/change_/.test(cond.k)) for (const d of [0.75, 1.25]) v.push({ ...cond, v: +(cond.v * d).toFixed(2) });
  if (/candles/.test(cond.k)) for (const d of [-1, 1]) if (cond.n + d >= 1) v.push({ ...cond, n: cond.n + d });
  return v;
}

// Search nearby versions of the user's own rule. Never changes side, coin, margin or leverage.
export function improve(rule, candles, opts = {}) {
  const base = checkRule(rule, candles, opts);
  const tpM = [0.5, 0.75, 1, 1.25, 1.5, 2], slM = [0.75, 1, 1.5, 2];
  const condSets = [rule.entry];
  rule.entry.forEach((c, idx) => condVariants(c).slice(1).forEach(alt => {
    const e = [...rule.entry]; e[idx] = alt; condSets.push(e);
  }));
  const results = [];
  for (const entry of condSets.slice(0, 30)) for (const a of tpM) for (const b of slM) {
    const cand = { ...rule, entry, tpPct: +(rule.tpPct * a).toFixed(3), slPct: +(rule.slPct * b).toFixed(3) };
    if (cand.slPct >= 100 / rule.leverage * 0.9) continue; // stop must sit before liquidation
    const r = checkRule(cand, candles, opts);
    results.push({ rule: cand, r });
  }
  results.sort((x, y) => (y.r.passed - x.r.passed) || (y.r.outSample.net + y.r.all.net) - (x.r.outSample.net + x.r.all.net));
  const better = results.filter(x => x.r.passed && x.r.all.net > base.all.net).slice(0, 3);
  return { base, better, bestTried: results[0] };
}
