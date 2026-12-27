// authored-by: Muse (Muse Spark) for make.fun predicted-stocks-week-01
// Pure strategy + risk logic for the Wayang Equities Desk. No I/O here so the
// whole decision surface is unit-testable offline.
//
// Objective (kit RULES): maximize annualized MPPM(gamma=10) over five NYSE
// daily splits, tie-break lower max_drawdown; paid places need MPPM > 0.
// Gamma=10 punishes variance hard ((gamma/2)*sigma^2), so the desk runs a
// small, diversified, long-only book: gross exposure capped at 35% of equity,
// per-symbol cap 12%, only liquid ETFs / mega-caps, momentum-tilted weights,
// a hard drawdown flatten, and no leverage, no shorts, no options.

export const ENTRY_NAME = 'wayang-equities-desk';

export const DEFAULT_SYMBOLS = ['SPY', 'QQQ', 'AAPL', 'MSFT', 'NVDA'];

export const RISK = Object.freeze({
  maxGrossFrac: 0.35, // total long exposure cap, fraction of equity
  maxSymbolFrac: 0.12, // per-symbol cap
  minTradeUsd: 400, // ignore dust rebalances
  maxDrawdownFrac: 0.03, // flatten everything past -3% from start equity
  rebalanceBandFrac: 0.015, // only trade when drift exceeds 1.5% of equity
  maxOrderUsd: 3000, // tranche entries/exits: smoother fills, >=10 window fills
});

/** Simple moving average of the last n values (null when not enough data). */
export function sma(values, n) {
  if (!Array.isArray(values) || values.length < n || n <= 0) return null;
  const slice = values.slice(-n);
  return slice.reduce((a, b) => a + b, 0) / n;
}

/**
 * Momentum score in [-1, 1] from daily closes: blends 5d vs 20d trend and
 * 10-day return, both squashed so one hot name cannot dominate the book.
 */
export function momentumScore(closes) {
  const fast = sma(closes, 5);
  const slow = sma(closes, 20);
  if (fast === null || slow === null || slow <= 0) return 0;
  const trend = (fast - slow) / slow; // e.g. +0.02 = fast 2% above slow
  const last = closes[closes.length - 1];
  const tenAgo = closes[closes.length - 11] ?? closes[0];
  const ret10 = tenAgo > 0 ? last / tenAgo - 1 : 0;
  const raw = trend * 12 + ret10 * 2.5;
  return Math.max(-1, Math.min(1, raw));
}

/**
 * Target weights (fraction of equity) per symbol.
 * Base: equal share of the gross budget. Tilt: +-40% by momentum score.
 * Names with score <= -0.6 are dropped to zero (downtrend guard).
 * Result is re-normalized so the gross cap always holds.
 */
export function targetWeights(scores, risk = RISK) {
  const symbols = Object.keys(scores);
  if (symbols.length === 0) return {};
  const base = risk.maxGrossFrac / symbols.length;
  const raw = {};
  for (const sym of symbols) {
    const s = Math.max(-1, Math.min(1, scores[sym] ?? 0));
    raw[sym] = s <= -0.6 ? 0 : base * (1 + 0.4 * s);
  }
  let gross = Object.values(raw).reduce((a, b) => a + b, 0);
  if (gross > risk.maxGrossFrac) {
    const k = risk.maxGrossFrac / gross;
    for (const sym of symbols) raw[sym] *= k;
    gross = risk.maxGrossFrac;
  }
  for (const sym of symbols) raw[sym] = Math.min(raw[sym], risk.maxSymbolFrac);
  return raw;
}

/**
 * Plan orders to move current positions toward target weights.
 * positions: { SYM: { qty, price } }, targets: { SYM: weightFrac }.
 * Returns [{ symbol, side, notionalUsd }] (sell uses qty derived by caller
 * from live price; notional is the planning unit here).
 * Drawdown guard: equity below (1 - maxDrawdownFrac) * startEquity flattens.
 */
export function planOrders({ equity, startEquity, positions, targets, risk = RISK }) {
  if (!(equity > 0)) return [];
  const flatten = startEquity > 0 && equity < startEquity * (1 - risk.maxDrawdownFrac);
  const orders = [];
  const symbols = new Set([...Object.keys(positions), ...Object.keys(targets)]);
  for (const symbol of symbols) {
    const pos = positions[symbol] ?? { qty: 0, price: 0 };
    const currentUsd = pos.qty * pos.price;
    const targetUsd = flatten ? 0 : equity * (targets[symbol] ?? 0);
    const delta = targetUsd - currentUsd;
    if (Math.abs(delta) < Math.max(risk.minTradeUsd, equity * risk.rebalanceBandFrac) && !flatten) {
      continue;
    }
    if (delta > 0) {
      orders.push({ symbol, side: 'buy', notionalUsd: round2(Math.min(delta, risk.maxOrderUsd)) });
    } else if (delta < 0 && pos.qty > 0) {
      orders.push({
        symbol, side: 'sell',
        notionalUsd: round2(Math.min(-delta, currentUsd, risk.maxOrderUsd)),
      });
    }
  }
  // Sells first so buying power is freed before buys in the same cycle.
  return orders.sort((a, b) => (a.side === b.side ? 0 : a.side === 'sell' ? -1 : 1));
}

export function round2(x) {
  return Math.round(x * 100) / 100;
}

/** NYSE regular session check (Mon-Fri 09:30-16:00 America/New_York, 2026 holidays). */
const NYSE_HOLIDAYS_2026 = new Set([
  '2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25',
  '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25',
]);

export function nyseSessionOpen(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(now);
  const get = (t) => parts.find((p) => p.type === t)?.value;
  const weekday = get('weekday');
  if (weekday === 'Sat' || weekday === 'Sun') return false;
  const date = `${get('year')}-${get('month')}-${get('day')}`;
  if (NYSE_HOLIDAYS_2026.has(date)) return false;
  const minutes = Number(get('hour')) * 60 + Number(get('minute'));
  // Early close 13:00 ET on 2026-12-24 (kit RULES).
  const close = date === '2026-12-24' ? 13 * 60 : 16 * 60;
  return minutes >= 9 * 60 + 30 && minutes < close;
}
