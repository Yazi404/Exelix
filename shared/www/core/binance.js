// Binance USDⓈ-M Futures client: public market data, websocket streams, signed trading calls.
// Market data always comes from production (public, no key). Orders go to production or the demo
// (testnet) REST base, depending on settings.
export const REST_LIVE = 'https://fapi.binance.com';
export const REST_DEMO = 'https://demo-fapi.binance.com';
const WS_PUBLIC = 'wss://fstream.binance.com/public/stream?streams=';  // order book streams
const WS_MARKET = 'wss://fstream.binance.com/market/stream?streams=';  // trades, klines, mark price

// HTTP goes through the native shell when present (avoids browser CORS limits on signed calls).
export async function http(method, url, headers = {}, body = null) {
  const n = globalThis.exelixNative;
  if (n && n.http) {
    const r = await n.http(method, url, headers, body);
    return { status: r.status, text: r.body };
  }
  const r = await fetch(url, { method, headers, body });
  return { status: r.status, text: await r.text() };
}

async function getJSON(url) {
  const r = await http('GET', url);
  const j = JSON.parse(r.text || 'null');
  if (r.status >= 400) throw new Error(j?.msg || `HTTP ${r.status}`);
  return j;
}

export async function hmacHex(secret, msg) {
  const e = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', e.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, e.encode(msg));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('');
}

const kline = k => ({ t: k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], tb: +k[9], closed: true });

export const pub = {
  klines: async (symbol, interval, limit = 500) =>
    (await getJSON(`${REST_LIVE}/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`)).map(kline),
  // Pages backwards to fetch more history for backtests (max 1500 per call).
  async history(symbol, interval, total = 3000) {
    let out = [], end = Date.now();
    while (out.length < total) {
      const n = Math.min(1500, total - out.length);
      const chunk = (await getJSON(`${REST_LIVE}/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=${n}&endTime=${end}`)).map(kline);
      if (!chunk.length) break;
      out = chunk.concat(out);
      end = chunk[0].t - 1;
      if (chunk.length < n) break;
    }
    return out;
  },
  depth: (symbol, limit = 50) => getJSON(`${REST_LIVE}/fapi/v1/depth?symbol=${symbol}&limit=${limit}`),
  premium: symbol => getJSON(`${REST_LIVE}/fapi/v1/premiumIndex?symbol=${symbol}`),
  tickersAll: () => getJSON(`${REST_LIVE}/fapi/v1/ticker/24hr`),
  ticker24: symbol => getJSON(`${REST_LIVE}/fapi/v1/ticker/24hr?symbol=${symbol}`),
  async exchangeInfo() {
    if (pub._info) return pub._info;
    const j = await getJSON(`${REST_LIVE}/fapi/v1/exchangeInfo`);
    const map = {};
    for (const s of j.symbols) {
      if (s.contractType !== 'PERPETUAL' || s.status !== 'TRADING') continue;
      const f = Object.fromEntries(s.filters.map(x => [x.filterType, x]));
      map[s.symbol] = {
        symbol: s.symbol, base: s.baseAsset, quote: s.quoteAsset,
        tick: +f.PRICE_FILTER.tickSize, step: +f.LOT_SIZE.stepSize, minQty: +f.LOT_SIZE.minQty,
        mktStep: +(f.MARKET_LOT_SIZE?.stepSize || f.LOT_SIZE.stepSize),
        mktMaxQty: +(f.MARKET_LOT_SIZE?.maxQty || 1e12),
        minNotional: +(f.MIN_NOTIONAL?.notional || 5),
        pricePrecision: s.pricePrecision, qtyPrecision: s.quantityPrecision,
      };
    }
    return (pub._info = map);
  },
};

export function roundStep(v, step) {
  const dec = Math.max(0, Math.round(-Math.log10(step)));
  return +(Math.floor(v / step + 1e-9) * step).toFixed(dec);
}
export function roundTick(v, tick) {
  const dec = Math.max(0, Math.round(-Math.log10(tick)));
  return +(Math.round(v / tick) * tick).toFixed(dec);
}

// Signed trading client
export class FuturesAccount {
  constructor({ apiKey, apiSecret, demo = false }) {
    this.key = apiKey; this.secret = apiSecret; this.base = demo ? REST_DEMO : REST_LIVE;
    this.timeOffset = 0;
  }
  async syncTime() {
    const j = await getJSON(`${this.base}/fapi/v1/time`);
    this.timeOffset = j.serverTime - Date.now();
  }
  async call(method, path, params = {}) {
    const q = new URLSearchParams({ ...params, recvWindow: 5000, timestamp: Date.now() + this.timeOffset });
    const sig = await hmacHex(this.secret, q.toString());
    const url = `${this.base}${path}?${q.toString()}&signature=${sig}`;
    const r = await http(method, url, { 'X-MBX-APIKEY': this.key });
    let j; try { j = JSON.parse(r.text); } catch { j = { msg: r.text }; }
    if (r.status >= 400 || (j && j.code && j.code < 0)) {
      const err = new Error(`Binance: ${j?.msg || 'HTTP ' + r.status}${j?.code ? ' (' + j.code + ')' : ''}`);
      err.code = j?.code; throw err;
    }
    return j;
  }
  balance() { return this.call('GET', '/fapi/v3/balance'); }
  positions(symbol) { return this.call('GET', '/fapi/v3/positionRisk', symbol ? { symbol } : {}); }
  positionMode() { return this.call('GET', '/fapi/v1/positionSide/dual'); }
  setLeverage(symbol, leverage) { return this.call('POST', '/fapi/v1/leverage', { symbol, leverage }); }
  async setMarginType(symbol, marginType) {
    try { return await this.call('POST', '/fapi/v1/marginType', { symbol, marginType }); }
    catch (e) { if (e.code === -4046) return { ok: 'already' }; throw e; } // "No need to change margin type"
  }
  order(p) { return this.call('POST', '/fapi/v1/order', p); }
  algoOrder(p) { return this.call('POST', '/fapi/v1/algoOrder', { algoType: 'CONDITIONAL', ...p }); }
  cancelAllAlgo(symbol) { return this.call('DELETE', '/fapi/v1/algoOpenOrders', { symbol }).catch(() => null); }
  cancelAll(symbol) { return this.call('DELETE', '/fapi/v1/allOpenOrders', { symbol }).catch(() => null); }
}

// Live market streams for one symbol. Emits: kline, depth, trade, mark.
export class MarketStream {
  constructor(symbol, interval, handlers) {
    this.symbol = symbol.toLowerCase(); this.interval = interval; this.h = handlers; this.sockets = [];
    this.closed = false;
  }
  open() {
    const s = this.symbol;
    this._connect(WS_PUBLIC + `${s}@depth20@100ms`);
    this._connect(WS_MARKET + [`${s}@aggTrade`, `${s}@kline_${this.interval}`, `${s}@markPrice@1s`].join('/'));
  }
  _connect(url) {
    const ws = new WebSocket(url);
    this.sockets.push(ws);
    ws.onmessage = ev => {
      const m = JSON.parse(ev.data); const d = m.data || m;
      switch (d.e) {
        case 'kline': this.h.kline?.({ t: d.k.t, o: +d.k.o, h: +d.k.h, l: +d.k.l, c: +d.k.c, v: +d.k.v, tb: +d.k.V, closed: d.k.x }); break;
        case 'depthUpdate': this.h.depth?.({ bids: d.b.map(x => [+x[0], +x[1]]), asks: d.a.map(x => [+x[0], +x[1]]), t: d.E }); break;
        case 'aggTrade': this.h.trade?.({ p: +d.p, q: +d.q, t: d.T, buyerMaker: d.m }); break;
        case 'markPriceUpdate': this.h.mark?.({ mark: +d.p, index: +d.i, funding: +d.r, nextFunding: d.T }); break;
      }
    };
    ws.onclose = () => {
      this.sockets = this.sockets.filter(x => x !== ws);
      if (!this.closed) { this.h.status?.('reconnecting'); setTimeout(() => !this.closed && this._connect(url), 2000); }
    };
    ws.onopen = () => this.h.status?.('live');
  }
  close() { this.closed = true; this.sockets.forEach(w => w.close()); this.sockets = []; }
}
