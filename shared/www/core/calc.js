// Leverage calculator: same logic as the Exelix leverage calculator (USDT-M linear futures).
// Defaults: maintenance margin 0.5%, fee 0.05% per side, max loss 2% of balance,
// stop at 50% of the way to liquidation; the safe stop is whichever is closer to entry.

export const CALC_DEFAULTS = { mmr: 0.005, feeRate: 0.0005, maxLossPct: 0.02, liqFraction: 0.5 };

export function liquidationPrice(side, entry, leverage, mmr = CALC_DEFAULTS.mmr) {
  // Isolated margin, linear contract: loss of initial margin minus maintenance margin.
  if (side === 'long') return entry * (1 - 1 / leverage + mmr);
  return entry * (1 + 1 / leverage - mmr);
}

// Cross margin: the whole wallet balance backs the position. Liquidation is where the loss eats the balance
// down to the maintenance margin (single position, fees ignored).
export function crossLiquidationPrice(side, entry, qty, balance, mmr = CALC_DEFAULTS.mmr) {
  const room = (balance - mmr * entry * qty) / qty;
  return side === 'long' ? Math.max(0, entry - room) : entry + room;
}

export function positionFromMargin(entry, margin, leverage) {
  const notional = margin * leverage;
  return { notional, qty: notional / entry };
}

export function pnl(side, entry, exit, qty, feeRate = CALC_DEFAULTS.feeRate) {
  const dir = side === 'long' ? 1 : -1;
  const gross = (exit - entry) * qty * dir;
  const fees = (entry * qty + exit * qty) * feeRate;
  return { gross, fees, net: gross - fees };
}

export function roe(netPnl, margin) {
  return margin > 0 ? (netPnl / margin) * 100 : 0;
}

export function safeStop({ side, entry, leverage, margin, balance, mmr = CALC_DEFAULTS.mmr,
  feeRate = CALC_DEFAULTS.feeRate, maxLossPct = CALC_DEFAULTS.maxLossPct, liqFraction = CALC_DEFAULTS.liqFraction }) {
  const { qty } = positionFromMargin(entry, margin, leverage);
  const liq = liquidationPrice(side, entry, leverage, mmr);
  const dir = side === 'long' ? 1 : -1;
  // Stop that loses at most maxLossPct of balance (fees included, approx.)
  const maxLoss = balance * maxLossPct;
  const entryFee = entry * qty * feeRate;
  const priceMove = Math.max(0, (maxLoss - entryFee * 2) / qty);
  const lossCapStop = entry - dir * priceMove;
  const liqStop = entry + (liq - entry) * liqFraction;
  const closer = Math.abs(lossCapStop - entry) <= Math.abs(liqStop - entry) ? 'loss cap' : 'liquidation buffer';
  const stop = closer === 'loss cap' ? lossCapStop : liqStop;
  return { stop, lossCapStop, liqStop, liq, reason: closer };
}

export function calculate(inp) {
  const { side, entry, exit, leverage, margin, balance } = inp;
  const mmr = inp.mmr ?? CALC_DEFAULTS.mmr;
  const feeRate = inp.feeRate ?? CALC_DEFAULTS.feeRate;
  const { notional, qty } = positionFromMargin(entry, margin, leverage);
  const p = pnl(side, entry, exit, qty, feeRate);
  const liq = liquidationPrice(side, entry, leverage, mmr);
  const stop = safeStop({ ...inp, mmr, feeRate });
  return { notional, qty, ...p, roe: roe(p.net, margin), liq, safeStop: stop.stop, stopReason: stop.reason,
    maintenanceMargin: notional * mmr, entryFee: entry * qty * feeRate,
    lossAtStop: pnl(side, entry, stop.stop, qty, feeRate).net, balance };
}
