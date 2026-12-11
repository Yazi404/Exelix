// Screen control: the button map the user teaches, and the tap/click "macros" built from it.
import { store } from './vault.js';

// What each Binance Futures control does. The user teaches where each one is on their own screen.
export const ELEMENTS = [
  { id: 'market_tab', label: 'Market (order type)', desc: 'Switches the order form to a Market order, which fills at once at the best price in the book.' },
  { id: 'limit_tab', label: 'Limit (order type)', desc: 'Switches to a Limit order, which waits in the book at the price you type.' },
  { id: 'price_field', label: 'Price box', desc: 'Price for a Limit order. Not used for Market orders.' },
  { id: 'amount_field', label: 'Amount / Size box', desc: 'How much to trade. Binance lets you show it in the coin, in USDT order value, or in USDT cost (margin). Set the unit in Exelix to match.' },
  { id: 'long_button', label: 'Buy/Long button', desc: 'Opens (or adds to) a LONG: you profit if the price goes up.' },
  { id: 'short_button', label: 'Sell/Short button', desc: 'Opens (or adds to) a SHORT: you profit if the price goes down.' },
  { id: 'confirm_button', label: 'Order confirm button', desc: 'The confirm button in the pop-up Binance shows after Buy/Sell, if order confirmation is switched on.' },
  { id: 'leverage_button', label: 'Leverage button (e.g. "20x")', desc: 'Opens the leverage slider for this coin.' },
  { id: 'leverage_field', label: 'Leverage number box', desc: 'The box inside the leverage pop-up where you can type the leverage.' },
  { id: 'leverage_confirm', label: 'Leverage Confirm', desc: 'Saves the new leverage.' },
  { id: 'positions_tab', label: 'Positions tab', desc: 'Lists your open positions with size, entry price, mark price, liquidation price and PnL.' },
  { id: 'close_button', label: 'Market close button', desc: 'Inside the position card: "Market" or "Close" closes the position at market price.' },
  { id: 'close_confirm', label: 'Close confirm button', desc: 'Confirms the close in the pop-up.' },
  { id: 'percent_100', label: '100% (close all) option', desc: 'In the close pop-up, picks 100% of the position.' },
  { id: 'price_region_tl', label: 'Live price, top-left corner', desc: 'Top-left corner of the big last-price number, used to read the price from the screen.' },
  { id: 'price_region_br', label: 'Live price, bottom-right corner', desc: 'Bottom-right corner of the same number.' },
];

// Default macros. Steps: tap / type / wait / tapText (find a visible label and tap it) / key (Windows).
// "opt": true means skip silently if that button has not been taught.
export const DEFAULT_MACROS = {
  open_long: [
    { do: 'tap', el: 'leverage_button', opt: true }, { do: 'wait', ms: 700, opt: true },
    { do: 'type', el: 'leverage_field', value: '{leverage}', opt: true }, { do: 'tap', el: 'leverage_confirm', opt: true }, { do: 'wait', ms: 700 },
    { do: 'tap', el: 'market_tab' }, { do: 'wait', ms: 300 },
    { do: 'type', el: 'amount_field', value: '{amount}' }, { do: 'wait', ms: 300 },
    { do: 'tap', el: 'long_button' }, { do: 'wait', ms: 900 },
    { do: 'tap', el: 'confirm_button', opt: true },
  ],
  open_short: [
    { do: 'tap', el: 'leverage_button', opt: true }, { do: 'wait', ms: 700, opt: true },
    { do: 'type', el: 'leverage_field', value: '{leverage}', opt: true }, { do: 'tap', el: 'leverage_confirm', opt: true }, { do: 'wait', ms: 700 },
    { do: 'tap', el: 'market_tab' }, { do: 'wait', ms: 300 },
    { do: 'type', el: 'amount_field', value: '{amount}' }, { do: 'wait', ms: 300 },
    { do: 'tap', el: 'short_button' }, { do: 'wait', ms: 900 },
    { do: 'tap', el: 'confirm_button', opt: true },
  ],
  close_position: [
    { do: 'tap', el: 'positions_tab' }, { do: 'wait', ms: 700 },
    { do: 'tap', el: 'close_button' }, { do: 'wait', ms: 800 },
    { do: 'tap', el: 'percent_100', opt: true }, { do: 'wait', ms: 300, opt: true },
    { do: 'tap', el: 'close_confirm', opt: true },
  ],
  close_partial: [
    { do: 'tap', el: 'positions_tab' }, { do: 'wait', ms: 700 },
    { do: 'tap', el: 'close_button' }, { do: 'wait', ms: 800 },
    { do: 'tapText', text: '{pct}%', opt: true }, { do: 'tap', el: 'close_confirm', opt: true },
  ],
};

export const screenMap = {
  profile() { return store.get('screenProfile', 'app'); },           // 'app' (Binance app) or 'web' (website / desktop)
  setProfile(p) { store.set('screenProfile', p); },
  all() { return store.get('buttons.' + this.profile(), {}); },
  get(id) { return this.all()[id]; },
  set(id, v) { const a = this.all(); a[id] = { ...v, at: Date.now() }; store.set('buttons.' + this.profile(), a); },
  clear(id) { const a = this.all(); delete a[id]; store.set('buttons.' + this.profile(), a); },
  macros() { return { ...DEFAULT_MACROS, ...store.get('macros.' + this.profile(), {}) }; },
  setMacro(name, steps) { const m = store.get('macros.' + this.profile(), {}); m[name] = steps; store.set('macros.' + this.profile(), m); },
  amountUnit() { return store.get('screenAmountUnit', 'cost'); },     // cost (margin USDT) | value (position USDT) | coin
  setAmountUnit(u) { store.set('screenAmountUnit', u); },
};

const sleep = ms => new Promise(r => setTimeout(r, ms));

export class ScreenDriver {
  constructor(native, log = () => {}) { this.n = native; this.log = log; this.busy = false; }
  available() { return !!(this.n && this.n.tap); }

  vars(o) {
    const unit = screenMap.amountUnit();
    const price = o.price || 1;
    const amount = unit === 'cost' ? o.margin : unit === 'value' ? o.margin * o.leverage : (o.margin * o.leverage) / price;
    return { amount: unit === 'coin' ? +amount.toPrecision(4) : +amount.toFixed(2), leverage: o.leverage, symbol: o.symbol, pct: o.pct ?? 100 };
  }

  async run(name, o = {}) {
    if (!this.available()) throw new Error('Screen control is not available on this device. Use the Binance API mode or enable the Exelix accessibility service (Android).');
    if (this.busy) throw new Error('Screen control is busy with another action.');
    const steps = screenMap.macros()[name]; if (!steps) throw new Error(`No screen steps for "${name}".`);
    const v = this.vars(o); const fill = s => String(s).replace(/\{(\w+)\}/g, (_, k) => v[k]);
    this.busy = true;
    try {
      if (this.n.ensureBinanceForeground) {
        const ok = await this.n.ensureBinanceForeground();
        if (!ok) throw new Error('Binance is not on screen. Open the Binance Futures page for the coin, then try again.');
      }
      for (const st of steps) {
        const el = st.el ? screenMap.get(st.el) : null;
        if (st.el && !el) { if (st.opt) continue; throw new Error(`Teach me the "${st.el.replace(/_/g, ' ')}" first (Screen tab).`); }
        if (st.do === 'wait') { await sleep(st.ms); continue; }
        if (st.do === 'tap') { this.log(`tap ${st.el}`); await this.tapEl(el); }
        if (st.do === 'type') { this.log(`type ${fill(st.value)} into ${st.el}`); await this.tapEl(el); await sleep(250); await this.n.typeText(fill(st.value)); }
        if (st.do === 'tapText') { const ok = await this.n.tapText?.(fill(st.text)); if (!ok && !st.opt) throw new Error(`Could not find "${fill(st.text)}" on screen.`); }
        if (st.do === 'key') await this.n.key?.(st.key);
        await sleep(120);
      }
    } finally { this.busy = false; }
  }

  async tapEl(el) {
    // Prefer finding the button by its label/id (survives layout changes), fall back to the taught point.
    if ((el.text || el.viewId) && this.n.tapNode) { if (await this.n.tapNode(el.text || '', el.viewId || '')) return; }
    await this.n.tap(el.x, el.y);
  }

  // Reads the live price shown on screen, to cross-check the API price.
  async readPrice(apiPrice) {
    if (!this.n?.readScreen && !this.n?.ocrRegion) return null;
    try {
      let texts = [];
      const tl = screenMap.get('price_region_tl'), br = screenMap.get('price_region_br');
      if (tl && br && this.n.ocrRegion) texts = [await this.n.ocrRegion(tl.x, tl.y, br.x - tl.x, br.y - tl.y)];
      else if (this.n.readScreen && this.n.platform === 'android') texts = (await this.n.readScreen()).map(x => x.text);
      const nums = texts.join(' ').match(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+\.\d+|\d{2,}/g) || [];
      let best = null;
      for (const s of nums) { const v = +s.replace(/,/g, ''); if (!apiPrice || Math.abs(v / apiPrice - 1) < 0.02) { if (!best || Math.abs(v - apiPrice) < Math.abs(best - apiPrice)) best = v; } }
      return best;
    } catch { return null; }
  }
}
