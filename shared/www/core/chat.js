// Instructions chat: turns what the user types into actions, always confirming before money moves.
import { parseCommand, describeRule } from './rules.js';
import { answer } from './knowledge.js';
import { WIN_RULE } from './backtest.js';
import { fmt, modeName } from './engine.js';
import { vault, store } from './vault.js';
import { marginForBalance } from './scalper.js';

export const HELP = `Things you can type:
• **long btc 10x $20 tp 2% sl 1%** · open a trade now (also: short eth 5x 15 usdt, long sol limit 150)
• **close btc** · **close 50% btc** · **close all**
• **when rsi 14 below 30 on 5m long btc 10x $10 tp 1.5% sl 0.8%** · make a rule the bot follows
• **if ema 9 crosses above ema 21 on 15m long eth 5x $20 tp 2% sl 1% exit when rsi above 75**
• **when buy flow above 65% and book above 1.5 long btc 10x $10** · uses live trades and order book
• Add **ask me** to a rule to approve each trade yourself.
• **rules** · **enable rule r1a2b3** · **disable rule ...** · **delete rule ...** · **backtest rule ...** · **improve rule ...** · **adopt 1**
• **scalper on** · **scalper off** · **scalper** (status) · **scan** · **scalper coin eden** · **scalper auto**
• **status** · **pause** · **resume** · **set max order 25** · **set max leverage 20** · **set max daily loss 30**
• **watch eth 5m** · **how is the market?** · **what is liquidation?** · **calc**`;

export class Chat {
  constructor(engine, ui) { this.e = engine; this.ui = ui; this.pendingAction = null; this.suggestions = null; }

  ctx() { return { symbol: this.e.market.symbol, interval: this.e.market.interval, defaults: this.e.tradeDefaults }; }
  say(text, opts) { this.ui.bot(text, opts); }

  async handle(text) {
    let cmd = parseCommand(text, this.ctx());
    const aiKey = vault.secret('claudeKey');
    if ((cmd.type === 'unknown') && aiKey) {
      try { this.say('_Reading that with the AI assistant..._'); const { aiParse } = await import('./ai.js'); cmd = await aiParse(aiKey, text, this.ctx()); }
      catch (e) { this.say('AI assistant error: ' + e.message); }
    }
    try { await this.run(cmd); } catch (e) { this.say('⚠️ ' + e.message); }
  }

  async run(c) {
    const e = this.e;
    if (c.note) this.say(c.note);
    switch (c.type) {
      case 'help': return this.say(HELP);
      case 'reply': return this.say(c.text);
      case 'confirm': return this.confirm(c.force);
      case 'cancel': this.pendingAction = null; return this.say('Cancelled.');
      case 'pause': e.running = false; e.save(); e.emit('running', false); return this.say('Bot paused. Rules will not open new trades. Open positions keep their stops.');
      case 'resume': e.running = true; e.save(); e.emit('running', true); return this.say(`Bot running in ${modeName(e.mode)} mode with ${e.rules.filter(r => r.active).length} active rule(s).`);
      case 'status': return this.say(this.statusText());
      case 'list': return this.say(e.rules.length ? e.rules.map(r => this.ruleLine(r)).join('\n') : 'No rules yet. Describe one, e.g. "when rsi below 30 on 5m long btc 10x $10 tp 1.5% sl 0.8%".');
      case 'describe': return this.say(e.market.describe());
      case 'knowledge': return this.say(answer(c.q) || 'I don\'t have that in my notes. Try: leverage, liquidation, margin, funding, mark price, order book, flow, how to close.');
      case 'calc': return this.ui.openCalc();
      case 'watch':
        if (!c.symbol && !c.interval) return this.say('Which coin? e.g. "watch eth 5m".');
        await e.market.load(c.symbol || e.market.symbol, c.interval || e.market.interval); return this.say(`Watching ${e.market.symbol} ${e.market.interval}.`);
      case 'setlimit': return this.setLimit(c);
      case 'order': return this.order(c);
      case 'close': return this.close(c);
      case 'rule': return this.newRule(c.rule);
      case 'delete': { const r = this.findRule(c.id); this.pendingAction = { kind: 'delete', id: r.id }; return this.say(`Delete rule ${r.id}? Reply **yes** to confirm.`); }
      case 'toggle': return this.toggle(c.id, c.active);
      case 'backtest': return this.backtest(c.id);
      case 'improve': return this.improve(c.id);
      case 'adopt': return this.adopt(c.n);
      case 'scalper': return this.scalper(c);
      default: return this.say(c.why ? c.why + ' Type **help** for examples.' : 'I did not understand that as a trading instruction. Type **help** for examples' + (vault.secret('claudeKey') ? '.' : ', or add a Claude API key in Settings so I can read free-form instructions.'));
    }
  }

  async scalper(c) {
    const sc = this.e.scalper, e = this.e;
    if (c.op === 'on') {
      await sc.setEnabled(true); e.running = true; e.save(); e.emit('running', true);
      return this.say(`Scalper is **on** (${modeName(e.mode)}). ${sc.coin ? 'Watching **' + sc.coin + '** on 1m.' : 'Scanning coins...'} It waits for 3+ same-colour candles, then trades the turn. Every order has a stop 25% of the way to liquidation.`);
    }
    if (c.op === 'off') { await sc.setEnabled(false); return this.say('Scalper is **off**.' + (sc.trade ? ' Its open trade is still managed until it closes in profit or hits its stop.' : '')); }
    if (c.op === 'scan') { this.say('Scanning the most traded coins on 1m...'); const s = await sc.runScan(); return this.say(this.scanText(s)); }
    if (c.op === 'auto') { sc.auto = true; sc.save(); await sc.runScan(); return this.say(`Scalper picks the coin itself. Now: **${sc.coin || '-'}**.`); }
    if (c.op === 'coin') { sc.auto = false; sc.save(); await sc.watch(c.symbol); return this.say(`Scalper will trade **${c.symbol}** only. Type **scalper auto** to let it pick again.`); }
    if (c.op === 'balance') { store.set('scalpManualBalance', c.v); return this.say(`Using ${c.v} USDT as your balance for sizing in screen mode → ${marginForBalance(c.v)} USDT margin per order.`); }
    return this.say(this.scalpStatus());
  }
  scanText(s) {
    if (!s.length) return 'No coin found yet.';
    return 'Best charts for the Scalper right now (last 500 one-minute candles):\n' + s.slice(0, 6).map((x, i) =>
      `${i + 1}. **${x.symbol}** · ${x.signals} turns after 3+ candles · ${x.winRate.toFixed(0)}% reached +0.10 · ${x.reached075} reached +0.75 · ${x.stops} stops · avg 1m move ${x.avgRangePct.toFixed(2)}%`).join('\n');
  }
  scalpStatus() {
    const sc = this.e.scalper, td = sc.today();
    return `Scalper **${sc.enabled ? 'on' : 'off'}** · ${sc.status} · coin ${sc.coin || '-'}${sc.auto ? ' (auto)' : ''}\n` +
      `Today: ${td.trades} trades, ${td.wins} wins, net ${td.net >= 0 ? '+' : ''}${td.net.toFixed(2)} USDT, ${td.stops} stops, ${td.maxUsed}/${sc.P.maxEffortPerDay} max-effort trades.` +
      (td.net < 0 ? ' **Recovery mode**: only strong signals until today is back above zero.' : '');
  }

  findRule(id) {
    const r = id ? this.e.rules.find(x => x.id === id || x.id === 'r' + id) : this.e.rules.at(-1);
    if (!r) throw new Error('No rule ' + (id || '') + '. Type "rules" to see them.');
    return r;
  }
  ruleLine(r) {
    const st = r.stats.trades ? ` · live: ${r.stats.wins}/${r.stats.trades} wins, ${r.stats.pnl.toFixed(2)} USDT` : '';
    const ck = r.check ? ` · backtest ${r.check.winRate.toFixed(0)}% of ${r.check.trades} ${r.check.passed ? '✅ passed' : '❌ not passed'}` : '';
    return `**${r.id}** v${r.version} ${r.active ? '🟢 on' : '⚪ off'} · ${describeRule(r)}${ck}${st}`;
  }
  statusText() {
    const e = this.e, s = e.stats();
    const pos = e.positions.length ? e.positions.map(p => `${p.side.toUpperCase()} ${p.symbol} ${fmt(p.qty)} @ ${fmt(p.entry)} · mark ${fmt(p.mark)} · PnL ${p.pnl >= 0 ? '+' : ''}${p.pnl.toFixed(2)} (${p.roe.toFixed(1)}%) · liq ${fmt(p.liq)}`).join('\n') : 'No open positions.';
    return `Mode: **${modeName(e.mode)}** · Bot: **${e.running ? 'running' : 'paused'}** · Active rules: ${e.rules.filter(r => r.active).length}\n${pos}\n` +
      `Today: ${e.ordersToday()} orders, loss so far ${e.dailyLoss().toFixed(2)}/${e.limits.maxDailyLoss} USDT. All time (${e.mode}): ${s.trades} trades, ${s.winRate.toFixed(0)}% wins, ${s.pnl.toFixed(2)} USDT.`;
  }

  setLimit(c) {
    const map = { order: 'maxMarginPerOrder', margin: 'maxMarginPerOrder', leverage: 'maxLeverage', position: 'maxOpenPositions', positions: 'maxOpenPositions',
      'daily loss': 'maxDailyLoss', loss: 'maxDailyLoss', trade: 'maxOrdersPerDay', trades: 'maxOrdersPerDay' };
    const k = map[c.what]; if (!k) throw new Error('Unknown limit.');
    this.pendingAction = { kind: 'limit', k, v: c.v, needPassword: true };
    this.say(`Change **${k}** from ${this.e.limits[k]} to ${c.v}? Reply **yes**, then enter your password.`);
  }

  order(c) {
    const e = this.e;
    const o = e.buildOrder({ symbol: c.symbol, side: c.side, margin: c.margin, leverage: c.leverage, tpPct: c.tpPct, slPct: c.slPct ?? e.tradeDefaults.slPct, tpPrice: c.tpPrice, slPrice: c.slPrice, limitPrice: c.limitPrice });
    if (!o.price) { if (c.symbol !== e.market.symbol) { this.say(`Loading ${c.symbol}... send it again in a moment.`); e.market.load(c.symbol, e.market.interval); return; } }
    const errs = e.riskCheck(o);
    if (errs.length) return this.say('🛑 Blocked by your limits: ' + errs.join(' '));
    if (!e.limits.confirmChatOrders) return e.openOrder(o, 'chat');
    this.pendingAction = { kind: 'order', o };
    this.say(`${e.isReal() ? '💰 **REAL MONEY** · ' : ''}${e.orderText(o)}\nReply **yes** to place it, **no** to cancel.`, { confirm: true });
  }

  close(c) {
    const e = this.e;
    if (c.all) { if (!e.positions.length) return this.say('No open positions.'); this.pendingAction = { kind: 'closeAll' }; return this.say(`Close all ${e.positions.length} position(s) at market? Reply **yes**.`, { confirm: true }); }
    const p = e.positions.find(x => x.symbol === c.symbol); if (!p) return this.say(`No open position on ${c.symbol}.`);
    this.pendingAction = { kind: 'close', symbol: p.symbol, side: p.side, pct: c.pct };
    this.say(`Close ${c.pct}% of ${p.side.toUpperCase()} ${p.symbol} (PnL now ${p.pnl.toFixed(2)} USDT)? Reply **yes**.`, { confirm: true });
  }

  async newRule(r) {
    const e = this.e;
    if (r.margin > e.limits.maxMarginPerOrder || r.leverage > e.limits.maxLeverage)
      return this.say(`🛑 That rule uses ${r.margin} USDT at ${r.leverage}x, over your limits (${e.limits.maxMarginPerOrder} USDT, ${e.limits.maxLeverage}x). Change the rule or the limits.`);
    this.say(`Here's how I understood it:\n**${describeRule(r)}**\nTesting it on the last 3,000 ${r.interval} candles...`);
    const res = await e.testRule(r);
    this.pendingAction = { kind: 'rule', rule: r, res };
    this.say(this.checkText(res) + `\nReply **yes** to save and switch it on${!res.passed && e.isReal() && e.limits.require77 ? ' (it can only trade paper money until it passes; type **improve** to search for a version that passes)' : ''}, or **no** to discard.`, { confirm: true });
  }

  checkText(res) {
    const a = res.all, o = res.outSample;
    return `Backtest: ${a.trades} trades, **${a.winRate.toFixed(1)}% wins**, net ${a.net.toFixed(2)} USDT, profit factor ${isFinite(a.profitFactor) ? a.profitFactor.toFixed(2) : '∞'}, worst drawdown ${a.maxDD.toFixed(2)}.\n` +
      `${res.pass1 ? '✅' : '❌'} ${WIN_RULE}% rule (needs 10+ trades)  ${res.pass2 ? '✅' : '❌'} second check (recent 30%: ${o.trades} trades, ${o.winRate.toFixed(0)}% wins, net ${o.net.toFixed(2)})` +
      (res.note ? `\n_${res.note}_` : '');
  }

  toggle(id, active) {
    const r = this.findRule(id);
    if (active && this.e.isReal() && this.e.limits.require77 && !r.check?.passed)
      return this.say(`Rule ${r.id} has not passed the 77% rule + second check, so it can't trade real money. Try **improve rule ${r.id}**, switch to paper mode, or turn the requirement off in Settings.`);
    r.active = active; this.e.updateRule(r);
    this.say(`Rule ${r.id} ${active ? 'is on' : 'is off'}.${active && !this.e.running ? ' The bot is paused: type **resume** to start it.' : ''}`);
  }

  async backtest(id) { const r = this.findRule(id); this.say(`Backtesting ${r.id}...`); const res = await this.e.testRule(r); this.e.updateRule(r); this.say(this.checkText(res)); }

  async improve(id) {
    const r = this.findRule(id);
    this.say(`Searching nearby versions of rule ${r.id} (same coin, side, amount and leverage; I only adjust its targets, stops and indicator settings)...`);
    const out = await this.e.improveRule(r);
    if (!out.better.length) {
      const b = out.bestTried;
      return this.say(`No version beat the current one while passing both checks.${b ? ` Closest: TP ${b.rule.tpPct}%, SL ${b.rule.slPct}% → ${b.r.all.winRate.toFixed(0)}% wins, net ${b.r.all.net.toFixed(2)} USDT.` : ''}`);
    }
    this.suggestions = { base: r, list: out.better };
    this.say(`Found ${out.better.length} better version(s) that pass the ${WIN_RULE}% rule and the second check:\n` +
      out.better.map((x, i) => `**${i + 1}.** ${x.rule.entry.map(c => JSON.stringify(c).replace(/["{}]/g, '')).join(' & ')} · TP ${x.rule.tpPct}% · SL ${x.rule.slPct}% → ${x.r.all.winRate.toFixed(1)}% wins (${x.r.all.trades} trades), net ${x.r.all.net.toFixed(2)} USDT, recent ${x.r.outSample.winRate.toFixed(0)}%`).join('\n') +
      `\nCurrent: ${out.base.all.winRate.toFixed(1)}% wins, net ${out.base.all.net.toFixed(2)} USDT.\nType **adopt 1** (or 2, 3) to switch, or ignore to keep yours.`);
  }

  adopt(n) {
    if (!this.suggestions) return this.say('Nothing to adopt. Run **improve rule ...** first.');
    const pick = this.suggestions.list[n - 1]; if (!pick) return this.say('No suggestion ' + n);
    const r = this.suggestions.base;
    const next = { ...r, entry: pick.rule.entry, tpPct: pick.rule.tpPct, slPct: pick.rule.slPct, version: r.version + 1,
      previous: [...(r.previous || []), { entry: r.entry, tpPct: r.tpPct, slPct: r.slPct, version: r.version }],
      check: { passed: pick.r.passed, winRate: pick.r.all.winRate, trades: pick.r.all.trades, net: pick.r.all.net, oosWin: pick.r.outSample.winRate, oosNet: pick.r.outSample.net, at: Date.now() } };
    this.e.updateRule(next); this.suggestions = null;
    this.say(`Rule ${r.id} is now v${next.version}: ${describeRule(next)}`);
  }

  async confirm(force) {
    const a = this.pendingAction; if (!a) return this.say('Nothing waiting for confirmation.');
    this.pendingAction = null; const e = this.e;
    if (a.kind === 'order') {
      if (e.isReal() && !(await this.ui.askPassword('Enter your password to place this real-money order'))) return this.say('Wrong password. Order not placed.');
      await e.openOrder(a.o, 'chat'); return;
    }
    if (a.kind === 'close') { await e.closePosition(a.symbol, a.side, a.pct); return; }
    if (a.kind === 'closeAll') { await e.closeAll(); return; }
    if (a.kind === 'delete') { e.deleteRule(a.id); return this.say('Deleted.'); }
    if (a.kind === 'limit') {
      if (!(await this.ui.askPassword('Enter your password to change a limit'))) return this.say('Wrong password. Limit unchanged.');
      e.limits[a.k] = a.v; e.save(); return this.say(`Limit **${a.k}** is now ${a.v}.`);
    }
    if (a.kind === 'rule') {
      const r = a.rule; r.active = true;
      if (e.isReal() && e.limits.require77 && !r.check?.passed) { r.active = false; this.say(`Saved rule **${r.id}** but left it off: it has not passed the 77% rule + second check, so it can't trade real money.`); }
      e.addRule(r);
      if (r.active) this.say(`Saved and on: rule **${r.id}**.${e.running ? '' : ' The bot is paused: type **resume** to start it.'}`);
    }
  }
}
