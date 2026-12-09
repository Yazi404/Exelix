// Core tests (node 22). Stubs localStorage.
globalThis.localStorage = { m: {}, getItem(k) { return this.m[k] ?? null; }, setItem(k, v) { this.m[k] = String(v); }, removeItem(k) { delete this.m[k]; } };
globalThis.btoa ??= s => Buffer.from(s, 'binary').toString('base64');
globalThis.atob ??= s => Buffer.from(s, 'base64').toString('binary');
const W = '../shared/www/core/';
const { calculate, liquidationPrice } = await import(W + 'calc.js');
const { parseCommand, describeRule, evalAll, makeCtx } = await import(W + 'rules.js');
const { backtest, checkRule, improve } = await import(W + 'backtest.js');
const { hmacHex, roundStep, roundTick } = await import(W + 'binance.js');
const { vault } = await import(W + 'vault.js');
const { answer } = await import(W + 'knowledge.js');
const { PaperBroker } = await import(W + 'brokers.js');
const { rsi, ema } = await import(W + 'indicators.js');
let fails = 0, n = 0;
const ok = (c, msg) => { n++; if (!c) { fails++; console.log('FAIL', msg); } };
const near = (a, b, e = 1e-6) => Math.abs(a - b) <= e * Math.max(1, Math.abs(b));

// calc
ok(near(liquidationPrice('long', 100, 10), 90.5), 'liq long');
ok(near(liquidationPrice('short', 100, 10), 109.5), 'liq short');
const c = calculate({ side: 'long', entry: 100, exit: 101, leverage: 10, margin: 10, balance: 1000 });
ok(near(c.qty, 1) && near(c.gross, 1) && near(c.fees, 0.1005) && near(c.roe, 8.995), 'pnl/roe ' + JSON.stringify(c));
ok(c.safeStop > c.liq && c.safeStop < 100, 'safe stop between liq and entry');

// signing (Binance docs example)
const sig = await hmacHex('2b5eb11e18796d12d88f13dc27dbbd02c2cc51ff7059765ed9821957d82bb4d9',
  'symbol=BTCUSDT&side=BUY&type=LIMIT&quantity=1&price=9000&timeInForce=GTC&recvWindow=5000&timestamp=1591702613943');
ok(sig === '3c661234138461fcc7a7d8746c6558c9842d4e10870d2ecbedf7777cad694af9', 'hmac ' + sig);
ok(roundStep(0.123456, 0.001) === 0.123 && roundStep(5.0, 0.1) === 5 && roundTick(100.04, 0.1) === 100, 'rounding');

// parser
const ctx = { symbol: 'BTCUSDT', interval: '5m', defaults: { leverage: 10, margin: 10, tpPct: 1.5, slPct: 0.75 } };
let p = parseCommand('long btc 20x $15 tp 2% sl 1%', ctx);
ok(p.type === 'order' && p.side === 'long' && p.leverage === 20 && p.margin === 15 && p.tpPct === 2 && p.slPct === 1, 'order ' + JSON.stringify(p));
p = parseCommand('short eth 5x 12 usdt tp 20% roe', ctx);
ok(p.type === 'order' && p.symbol === 'ETHUSDT' && p.side === 'short' && p.margin === 12 && p.tpPct === 4, 'short roe ' + JSON.stringify(p));
p = parseCommand('long sol limit 150 3x $10', ctx); ok(p.limitPrice === 150 && p.symbol === 'SOLUSDT' && p.leverage === 3, 'limit ' + JSON.stringify(p));
p = parseCommand('close all', ctx); ok(p.type === 'close' && p.all, 'close all');
p = parseCommand('close 50% eth', ctx); ok(p.type === 'close' && p.pct === 50 && p.symbol === 'ETHUSDT', 'close pct');
p = parseCommand('when rsi 14 below 30 on 5m long btc 10x $10 tp 1.5% sl 0.8%', ctx);
ok(p.type === 'rule' && p.rule.entry[0].k === 'rsi_below' && p.rule.entry[0].v === 30 && p.rule.interval === '5m' && p.rule.slPct === 0.8, 'rule rsi ' + JSON.stringify(p.rule?.entry));
p = parseCommand('if ema 9 crosses above ema 21 on 15m long eth 5x $20 tp 2% sl 1% exit when rsi above 75', ctx);
ok(p.type === 'rule' && p.rule.entry.length === 1 && p.rule.entry[0].k === 'ema_cross_up' && p.rule.exit[0].k === 'rsi_above' && p.rule.interval === '15m', 'rule ema ' + JSON.stringify(p.rule));
p = parseCommand('when buy flow above 65% and order book above 1.5 long btc 10x $10 ask me', ctx);
ok(p.type === 'rule' && p.rule.entry.map(x => x.k).join() === 'flow_buy_above,book_ratio_above' && p.rule.askFirst, 'rule flow ' + JSON.stringify(p.rule?.entry));
p = parseCommand('when price crosses above ema 50 on 1h short btc', ctx); ok(p.rule?.entry[0].k === 'cross_above_ema' && p.rule.interval === '1h', 'cross price');
p = parseCommand('when 3 red candles and price drops 2% short btc 5x', ctx); ok(p.rule?.entry.length === 2, 'candles+drop ' + JSON.stringify(p.rule?.entry));
p = parseCommand('when price above 70000 long', ctx); ok(p.rule?.entry[0].v === 70000, 'price level');
ok(parseCommand('what is liquidation?', ctx).type === 'knowledge', 'knowledge');
ok(parseCommand('how is the market going?', ctx).type === 'describe', 'describe');
ok(parseCommand('set max order 25', ctx).v === 25, 'setlimit');
ok(parseCommand('watch eth 5m', ctx).symbol === 'ETHUSDT', 'watch');
ok(/Liquidation/.test(answer('what is liquidation')) && /Leverage/.test(answer('explain leverage')), 'kb');
ok(/Closing/.test(answer('how to close a position')), 'kb close');

// indicators sanity
const up = Array.from({ length: 40 }, (_, i) => 100 + i); ok(rsi(up, 14).at(-1) === 100, 'rsi up'); ok(near(ema([1,2,3], 3)[2], 2), 'ema seed');

// backtest on synthetic oscillating candles
let price = 100, candles = [];
for (let i = 0; i < 3000; i++) { const o = price; price = 100 + 5 * Math.sin(i / 12) + (Math.sin(i * 1.7) * 0.4); const cl = price;
  candles.push({ t: i * 60000, o, h: Math.max(o, cl) + 0.15, l: Math.min(o, cl) - 0.15, c: cl, v: 10 + (i % 7) }); }
const rule = parseCommand('when rsi below 30 on 1m long btc 10x $10 tp 1% sl 2%', ctx).rule;
const bt = backtest(rule, candles); ok(bt.trades > 10, 'bt trades ' + bt.trades);
const ck = checkRule(rule, candles); console.log('check', ck.all.winRate.toFixed(1), ck.all.trades, ck.passed, ck.outSample.trades);
const imp = improve(rule, candles); console.log('improve better', imp.better.length, imp.better[0]?.rule.tpPct, imp.better[0]?.rule.slPct);
ok(imp.better.every(x => x.r.passed), 'improve only passing');

// vault
await vault.setPassword('correct horse'); await vault.setSecret('apiKey', 'abc'); vault.lock();
ok(!(await vault.unlock('wrong pass')), 'vault wrong'); ok(await vault.unlock('correct horse'), 'vault right'); ok(vault.secret('apiKey') === 'abc', 'vault secret');

// paper broker
const pb = new PaperBroker(); pb.reset(1000);
await pb.open({ symbol: 'BTCUSDT', side: 'long', margin: 10, leverage: 10, price: 100, slPrice: 99, tpPrice: 102 });
const pos = await pb.positions({ BTCUSDT: 101 }); ok(near(pos[0].pnl, 1 - 0.1005), 'paper pnl ' + pos[0].pnl);
const cr = await pb.close('BTCUSDT', 'long', 100, 101); ok(near(cr.net, 0.8995), 'paper close net ' + cr.net);
ok(near((await pb.balance()).total, 1000.8995), 'paper balance');

console.log(`${n - fails}/${n} passed`); process.exit(fails ? 1 : 0);
