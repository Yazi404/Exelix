// Built-in futures knowledge. The chat answers "what is ..." questions from here.
export const KB = [
  { k: ['futures', 'perpetual', 'perp', 'usdt-m', 'usds-m', 'contract'], t: 'Perpetual futures',
    a: 'A perpetual future (perp) is a contract that tracks a coin\'s price with no expiry date. On Binance USDⓈ-M futures you post USDT as margin and profit or lose in USDT. You never own the coin; you only hold a position that gains or loses with the price.' },
  { k: ['long'], t: 'Long', a: 'A long position profits when the price rises. Opened with Buy/Long. PnL = (exit − entry) × quantity.' },
  { k: ['short'], t: 'Short', a: 'A short position profits when the price falls. Opened with Sell/Short. PnL = (entry − exit) × quantity.' },
  { k: ['leverage', 'lev', '10x', '20x'], t: 'Leverage',
    a: 'Leverage multiplies your position size compared to the margin you put up. 10 USDT margin at 10x controls a 100 USDT position. A 1% price move then changes your PnL by about 10% of margin (ROE). Higher leverage brings the liquidation price closer to your entry. Rough rule: at L x, a move of about (100 ÷ L)% against you, less the maintenance margin, liquidates an isolated position.' },
  { k: ['margin', 'isolated', 'cross'], t: 'Margin, isolated and cross',
    a: 'Margin is the USDT locked to hold a position. Isolated margin: only that position\'s margin can be lost; liquidation closes just that position. Cross margin: your whole futures balance backs every position, so one losing trade can draw on all of it. Exelix sets ISOLATED by default for API orders.' },
  { k: ['maintenance', 'mmr'], t: 'Maintenance margin', a: 'The minimum margin a position must keep. If margin left after losses falls to it, the position is liquidated. Exelix\'s calculator uses 0.5% by default; Binance\'s real rate depends on the coin and position size.' },
  { k: ['liquidation', 'liq', 'liquidated'], t: 'Liquidation',
    a: 'Liquidation is when Binance force-closes your position because losses have eaten your margin down to the maintenance level. Isolated long ≈ entry × (1 − 1/leverage + MMR); short ≈ entry × (1 + 1/leverage − MMR). Always keep a stop loss well before it. Exelix refuses stops that sit beyond liquidation.' },
  { k: ['mark price', 'mark', 'last price', 'index'], t: 'Mark price vs last price',
    a: 'Last price is the latest trade. Mark price is a fair price Binance computes from several exchanges (index) plus funding; it is used for liquidations and unrealized PnL so one wild trade cannot liquidate you. Exelix places stops on MARK_PRICE.' },
  { k: ['funding', 'funding rate', 'fee'], t: 'Funding rate',
    a: 'Perpetuals use funding payments, usually every 8 hours, to keep price near spot. If funding is positive, longs pay shorts; if negative, shorts pay longs. It is charged on your position value at funding time.' },
  { k: ['pnl', 'profit', 'loss', 'p&l', 'unrealized', 'realized'], t: 'PnL',
    a: 'Unrealized PnL is what an open position would make if closed now at the mark price. Realized PnL is locked in when you close. Fees (about 0.05% taker, 0.02% maker on Binance by default) come off realized PnL.' },
  { k: ['roe', 'roi', 'return'], t: 'ROE', a: 'ROE = PnL ÷ margin × 100%. With leverage, ROE ≈ price move % × leverage. Example: +1% move at 20x ≈ +20% ROE before fees.' },
  { k: ['market order', 'market'], t: 'Market order', a: 'Fills immediately against the order book at the best available prices. Fast, but you pay the taker fee and can get slippage in thin books.' },
  { k: ['limit order', 'limit'], t: 'Limit order', a: 'Rests in the order book at your price until someone fills it. Pays the lower maker fee but may never fill.' },
  { k: ['stop', 'stop loss', 'sl', 'stop market'], t: 'Stop loss', a: 'A stop loss closes your position when price reaches a level that you set, to cap the loss. Exelix sends it to Binance as a STOP_MARKET order on the mark price with closePosition, so it works even if the app is closed.' },
  { k: ['take profit', 'tp'], t: 'Take profit', a: 'Closes the position at a target price to lock in profit. Exelix uses TAKE_PROFIT_MARKET with closePosition.' },
  { k: ['reduce only', 'reduce-only'], t: 'Reduce-only', a: 'A reduce-only order can only shrink a position, never open or flip one. Exelix closes positions with reduce-only market orders (in one-way mode).' },
  { k: ['hedge', 'one-way', 'position mode', 'dual'], t: 'Position mode', a: 'One-way mode: one net position per coin. Hedge mode: separate long and short positions on the same coin at once. Exelix detects your mode and sends the right order fields.' },
  { k: ['order book', 'book', 'bids', 'asks', 'depth', 'wall'], t: 'Order book',
    a: 'The order book lists resting limit orders: bids (buyers, green) below price and asks (sellers, red) above. Big clusters ("walls") can slow price. Exelix shows the top 20 levels live and the bid/ask value ratio within 0.5% of price; above 1 means more buying interest nearby.' },
  { k: ['trades', 'tape', 'flow', 'taker', 'aggressor', 'cvd', 'delta'], t: 'Trades and flow',
    a: 'The trades list (tape) shows every executed trade. A taker buy (green) hit the ask; a taker sell (red) hit the bid. Exelix sums them into buy % over the last 60 seconds and a running delta (buys − sells). Strong buy flow with price rising confirms the move; buy flow with price not moving can mean a seller absorbing it.' },
  { k: ['candle', 'candlestick', 'chart', 'ohlc'], t: 'Candles', a: 'Each candle shows open, high, low, close for one time period (1m, 5m, 1h...). Green closes above its open, red below. Exelix draws the same candles Binance uses, from Binance\'s own kline stream.' },
  { k: ['ema', 'moving average'], t: 'EMA', a: 'Exponential moving average: a smoothed price line that reacts faster to recent prices. Price above a rising EMA suggests an up-trend. A fast EMA crossing a slow EMA is a common trend signal.' },
  { k: ['rsi'], t: 'RSI', a: 'Relative Strength Index (0-100) measures how strong recent moves are. Below 30 is often called oversold, above 70 overbought. In strong trends it can stay extreme for a long time.' },
  { k: ['slippage', 'spread'], t: 'Spread and slippage', a: 'Spread is the gap between best bid and best ask. Slippage is getting filled worse than the price you saw, from fast markets or thin books.' },
  { k: ['77', 'win rule', 'second check', 'backtest'], t: 'Exelix 77% rule',
    a: 'Before a rule may trade with real money it must (1) win at least 77% of at least 10 backtested trades and (2) pass a second check: on the most recent 30% of the data, which tuning never sees, it must again win 77%+, make a net profit after fees, and have a profit factor of 1.2 or more. You can switch this requirement off in Settings, but it is on by default.' },
  { k: ['place order', 'open order', 'how to buy', 'how to open', 'how do i open', 'how to long', 'how to short'], t: 'Placing a futures order on Binance',
    a: 'App: Futures tab → USDⓈ-M → pick the coin at top-left → tap Cross/Isolated and the leverage button (e.g. 20x) to set them → choose Market or Limit → type the amount (tap the unit to switch between coin, USDT value or cost) → optional TP/SL → tap Buy/Long or Sell/Short → confirm. Website: Derivatives → USDⓈ-M Futures → same order form on the right side.' },
  { k: ['close order', 'close position', 'how to close', 'exit'], t: 'Closing a position on Binance',
    a: 'App: under the order form open the Positions tab → on the position card tap Close (or Market Close) → pick 100% or a part → Confirm. Website: Positions panel at the bottom → Market (or Limit with a price) in the Close column → Confirm. Exelix API mode closes with a reduce-only market order instead.' },
  { k: ['api key', 'api', 'keys'], t: 'Binance API key for Exelix',
    a: 'Binance → Profile → API Management → Create API (System generated). Tick "Enable Futures". Never tick "Enable Withdrawals". Restrict it to your IP address if you can. Paste the key and secret into Exelix Settings; they are stored encrypted with your Exelix password.' },
];

export function answer(q) {
  const t = q.toLowerCase();
  let best = null, score = 0;
  for (const e of KB) {
    let s = 0;
    for (const k of e.k) if (t.includes(k)) s += k.length + 2;
    if (t.includes(e.t.toLowerCase())) s += 10;
    if (s > score) { score = s; best = e; }
  }
  return best ? `**${best.t}**: ${best.a}` : null;
}
