// Indicators over candle arrays: [{t,o,h,l,c,v,closed}]
export function ema(values, n) {
  const out = new Array(values.length).fill(NaN);
  if (values.length < n) return out;
  const k = 2 / (n + 1);
  let prev = values.slice(0, n).reduce((a, b) => a + b, 0) / n;
  out[n - 1] = prev;
  for (let i = n; i < values.length; i++) { prev = values[i] * k + prev * (1 - k); out[i] = prev; }
  return out;
}

export function sma(values, n) {
  const out = new Array(values.length).fill(NaN);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= n) sum -= values[i - n];
    if (i >= n - 1) out[i] = sum / n;
  }
  return out;
}

export function rsi(values, n = 14) {
  const out = new Array(values.length).fill(NaN);
  if (values.length <= n) return out;
  let gain = 0, loss = 0;
  for (let i = 1; i <= n; i++) {
    const d = values[i] - values[i - 1];
    if (d >= 0) gain += d; else loss -= d;
  }
  gain /= n; loss /= n;
  out[n] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  for (let i = n + 1; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    gain = (gain * (n - 1) + Math.max(d, 0)) / n;
    loss = (loss * (n - 1) + Math.max(-d, 0)) / n;
    out[i] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  }
  return out;
}

export function atr(candles, n = 14) {
  const tr = candles.map((c, i) => i === 0 ? c.h - c.l :
    Math.max(c.h - c.l, Math.abs(c.h - candles[i - 1].c), Math.abs(c.l - candles[i - 1].c)));
  return ema(tr, n);
}

// Cache indicator series per candle array to avoid recomputing in tight loops.
export function series(candles, cache = new Map()) {
  const closes = candles.map(c => c.c);
  return {
    closes,
    ema(n) { const k = 'ema' + n; if (!cache.has(k)) cache.set(k, ema(closes, n)); return cache.get(k); },
    rsi(n) { const k = 'rsi' + n; if (!cache.has(k)) cache.set(k, rsi(closes, n)); return cache.get(k); },
    volSma(n) { const k = 'vs' + n; if (!cache.has(k)) cache.set(k, sma(candles.map(c => c.v), n)); return cache.get(k); },
  };
}
