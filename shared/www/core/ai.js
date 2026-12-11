// Optional: Claude turns free-form instructions into the same structured commands the built-in parser makes.
// Claude never trades directly. Its output still needs your "yes" and passes every limit check.
import Anthropic from '../vendor/anthropic.js';
import { newRuleId } from './rules.js';

const COND_KINDS = ['price_above', 'price_below', 'cross_above_ema', 'cross_below_ema', 'above_ema', 'below_ema', 'rsi_below',
  'rsi_above', 'ema_cross_up', 'ema_cross_down', 'green_candles', 'red_candles', 'volume_spike', 'change_above', 'change_below',
  'flow_buy_above', 'flow_sell_above', 'book_ratio_above', 'book_ratio_below'];

const cond = { type: 'object', additionalProperties: false, required: ['k'],
  properties: { k: { type: 'string', enum: COND_KINDS }, n: { type: 'number' }, v: { type: 'number' }, fast: { type: 'number' }, slow: { type: 'number' }, bars: { type: 'number' } } };

const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['type', 'reply'],
  properties: {
    type: { type: 'string', enum: ['order', 'close', 'rule', 'knowledge', 'none'] },
    reply: { type: 'string', description: 'One or two sentences to show the user.' },
    side: { type: 'string', enum: ['long', 'short'] },
    symbol: { type: 'string' }, interval: { type: 'string' },
    leverage: { type: 'number' }, margin: { type: 'number' },
    tpPct: { type: 'number' }, slPct: { type: 'number' }, limitPrice: { type: 'number' },
    closeAll: { type: 'boolean' }, closePct: { type: 'number' },
    entry: { type: 'array', items: cond }, exit: { type: 'array', items: cond },
    maxTradesPerDay: { type: 'number' }, askFirst: { type: 'boolean' },
  },
};

const SYSTEM = `You convert a crypto futures trader's instruction into one structured command for the Exelix trading app (Binance USDT-M perpetuals).
- "order": open a position now. "close": close a position (closeAll for all). "rule": a standing rule that trades automatically when its entry conditions are all true on a closed candle. "knowledge": a question; answer it in reply. "none": anything else.
- Only use the condition kinds in the schema. If the instruction needs a condition the schema cannot express, use type "none" and say in reply which part cannot be automated yet.
- margin is USDT of margin (cost), not position value. tpPct and slPct are price-move percentages (if the user gives ROE %, divide by leverage).
- Leave out numbers the user did not give; the app fills its defaults. Never invent a trading idea the user did not state.
- symbol like BTCUSDT. interval one of 1m 3m 5m 15m 30m 1h 2h 4h 6h 8h 12h 1d.`;

export async function aiParse(apiKey, text, ctx) {
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
  const res = await client.beta.messages.create({
    model: 'claude-opus-5-5', max_tokens: 4000,
    betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
    output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
    system: SYSTEM,
    messages: [{ role: 'user', content: `Current chart: ${ctx.symbol} ${ctx.interval}. Defaults: ${JSON.stringify(ctx.defaults)}.\nInstruction: ${text}` }],
  });
  if (res.stop_reason === 'refusal') return { type: 'unknown', text, why: 'The assistant declined this request.' };
  const block = res.content.find(b => b.type === 'text'); if (!block) return { type: 'unknown', text };
  const j = JSON.parse(block.text);
  const d = ctx.defaults;
  if (j.type === 'order') return { type: 'order', side: j.side, symbol: j.symbol || ctx.symbol, leverage: j.leverage || d.leverage,
    margin: j.margin || d.margin, tpPct: j.tpPct ?? null, slPct: j.slPct ?? null, limitPrice: j.limitPrice ?? null, note: j.reply };
  if (j.type === 'close') return j.closeAll ? { type: 'close', all: true } : { type: 'close', symbol: j.symbol || ctx.symbol, pct: j.closePct || 100 };
  if (j.type === 'rule' && j.entry?.length && j.side) return { type: 'rule', note: j.reply, rule: {
    id: newRuleId(), name: text.slice(0, 80), symbol: j.symbol || ctx.symbol, interval: j.interval || ctx.interval || '5m', side: j.side,
    entry: j.entry, exit: j.exit || [], leverage: j.leverage || d.leverage, margin: j.margin || d.margin,
    tpPct: j.tpPct ?? d.tpPct, slPct: j.slPct ?? d.slPct, maxTradesPerDay: j.maxTradesPerDay || 10, askFirst: !!j.askFirst,
    active: false, version: 1, createdAt: Date.now(), stats: { trades: 0, wins: 0, pnl: 0 }, source: text } };
  return { type: 'reply', text: j.reply };
}
