globalThis.localStorage = { m: {}, getItem(k) { return this.m[k] ?? null; }, setItem(k, v) { this.m[k] = String(v); }, removeItem(k) { delete this.m[k]; } };
const { marginForBalance, signal, exitDecision, scoreCoin, netPnl, runAt, Scalper, SCALP_DEFAULTS: P } = await import('../shared/www/core/scalper.js');
const { parseCommand } = await import('../shared/www/core/rules.js');
const { PaperBroker } = await import('../shared/www/core/brokers.js');
let n = 0, f = 0; const ok = (c, m) => { n++; if (!c) { f++; console.log('FAIL', m); } };
ok(marginForBalance(10) === 2 && marginForBalance(14.9) === 2 && marginForBalance(15) === 3 && marginForBalance(25) === 4 && marginForBalance(30) === 5 && marginForBalance(500) === 5 && marginForBalance(5) === 2, 'tiers');
const mk = (cols, base = 1) => { let p = base; return cols.map((c, i) => { const o = p; p = c === 'g' ? p * 1.002 : p * 0.998; return { t: i * 60000, o, h: Math.max(o, p) * 1.0005, l: Math.min(o, p) * 0.9995, c: p, v: 1 }; }); };
let cs = mk('rgrgrgggggggr'.split(''));  // 7 greens, last (forming) red
ok(runAt(cs, cs.length - 2).len === 7, 'run');
ok(signal({ candles: cs, flowPct: 35, bookRatio: 1, recovering: false, maxLeft: 2 })?.type === 'main' && signal({ candles: cs, flowPct: 35, bookRatio: 1, recovering: false, maxLeft: 2 }).side === 'short', 'main short');
ok(signal({ candles: cs, flowPct: 43, bookRatio: 1, recovering: false, maxLeft: 2 })?.type === 'safe', 'safe');
ok(signal({ candles: cs, flowPct: 43, bookRatio: 1, recovering: true, maxLeft: 2 }) === null, 'recovery blocks safe');
ok(signal({ candles: mk('rgrggggggggr'.split('')), flowPct: 30, bookRatio: 0.7, recovering: false, maxLeft: 2 })?.type === 'max', 'max');
ok(signal({ candles: cs, flowPct: 30, bookRatio: 0.7, recovering: false, maxLeft: 0 })?.type === 'main', 'max cap');
ok(signal({ candles: mk('rgrgrgggggggg'.split('')), flowPct: 30, bookRatio: 1, recovering: false, maxLeft: 2 }) === null, 'no flip no trade');
ok(signal({ candles: mk('rgrgrgrgrggr'.split('')), flowPct: 30, bookRatio: 1, recovering: false, maxLeft: 2 }) === null, 'run too short (2 candles)');
ok(signal({ candles: mk('rgrgrgrgrgggr'.split('')), flowPct: 30, bookRatio: 1, recovering: false, maxLeft: 2 })?.side === 'short', 'enters after 3 greens');
// exits
const T = (type) => ({ type, candleT: 0 });
ok(exitDecision(T('main'), 2.1, 20000, 0) === 'main target +2', 'main +2');
ok(exitDecision(T('main'), 1.2, 20000, 0) === null, 'main hold +1.2 early');
ok(exitDecision(T('main'), 1.2, 52000, 0) === 'main target +1', 'main +1 late');
ok(exitDecision(T('main'), 0.8, 52000, 0) === null, 'main no 0.75 in entry candle');
ok(exitDecision(T('main'), 0.8, 61000, 60000) === 'fallback +0.75', 'main 0.75 next candle');
ok(exitDecision(T('main'), 0.2, 125000, 120000) === 'floor +0.10', 'main floor');
ok(exitDecision(T('main'), -0.5, 600000, 600000) === null, 'never close at loss');
ok(exitDecision(T('safe'), 0.76, 1000, 0) === 'safe target +0.75', 'safe');
const mx = T('max'); exitDecision(mx, 3, 1000, 0); ok(exitDecision(mx, 2.0, 2000, 0) === 'max trail' && exitDecision(T('max'), 2.5, 1000, 0) === null, 'max trail');
ok(Math.abs(netPnl('short', 100, 99, 0.4, 0.0005) - (0.4 - 0.0398)) < 1e-9, 'net after fees');
// parser
ok(parseCommand('scalper on', { defaults: {} }).op === 'on' && parseCommand('scalper off', { defaults: {} }).op === 'off' && parseCommand('scan', { defaults: {} }).op === 'scan', 'cmds');
ok(parseCommand('scalper coin eden', { defaults: {} }).symbol === 'EDENUSDT', 'coin cmd');
// score
let cs2 = []; let p = 1; for (let i = 0; i < 500; i++) { const up = Math.floor(i / 7) % 2 === 0; const o = p; p = up ? p * 1.004 : p * 0.996; cs2.push({ t: i * 6e4, o, h: Math.max(o, p) * 1.001, l: Math.min(o, p) * 0.999, c: p, v: 1 }); }
const sc = scoreCoin(cs2, 2); console.log('score', sc); ok(sc.signals > 10, 'score signals');

// Integration: Scalper with a fake engine + paper broker
const pb = new PaperBroker(); pb.reset(20);
const hist = []; const fakeMarket = { symbol: 'EDENUSDT', candles: mk('rgrgrgrgrgrgrgrgrgrgrgrgrgrggggggr'.split(''), 0.1), last: 0.1, flow: () => ({ buyPct: 30 }), imbalance: () => ({ ratio: 1 }) };
fakeMarket.candles.at(-1).t = Date.now() - 10000; fakeMarket.last = fakeMarket.candles.at(-1).c;
const eng = { history: hist, running: true, mode: 'paper', positions: [], broker: pb, logs: [], keepFeeds: new Map(),
  log(k, m) { this.logs.push(k + ': ' + m); }, emit() {}, save() {}, feedFor() { return fakeMarket; },
  async openOrder(o) { const r = await pb.open(o); hist.push({ kind: 'open', t: Date.now(), ruleId: o.ruleId }); this.positions = await pb.positions({ EDENUSDT: fakeMarket.last }); this.lastOrder = o; return { ...r, qty: r.qty }; },
  async closePosition(s, side, pct, why) { const r = await pb.close(s, side, pct, fakeMarket.last); hist.push({ kind: 'close', t: Date.now(), ruleId: 'scalper', net: r.net, why }); this.positions = []; this.lastClose = { r, why }; return r; } };
const s = new Scalper(eng); s.market = fakeMarket; s.enabled = true;
await s.tick();
ok(s.trade && s.trade.side === 'short' && s.trade.type === 'main', 'entered ' + JSON.stringify(s.trade));
ok(eng.lastOrder.margin === 3 && eng.lastOrder.leverage === 20, 'margin tier for 20 balance: ' + eng.lastOrder.margin);
const liq = eng.lastOrder.price * (1 + 1 / 20 - 0.005); ok(Math.abs(eng.lastOrder.slPrice - (eng.lastOrder.price + (liq - eng.lastOrder.price) * 0.25)) < 1e-12, 'stop at 25% to liq');
fakeMarket.last = s.trade.entry * 1.001; await s.tick(); ok(s.trade, 'holds at a loss');
fakeMarket.last = s.trade.entry * (1 - 0.04); s.trade.openedAt = 0; await s.tick();
ok(!s.trade && /target \+2/.test(eng.lastClose.why) && eng.lastClose.r.net >= 2, 'closed at +2: ' + JSON.stringify(eng.lastClose));
console.log(`${n - f}/${n} passed`); process.exit(f ? 1 : 0);
