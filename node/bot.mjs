// authored-by: Muse (Muse Spark) for make.fun predicted-stocks-week-01
// Live paper-trading bot for the Wayang Equities Desk on predicted.gg.
// Runs on the entrant's own machine; the make.fun sandbox only copies
// PREDICTED.json (see ../main.ts). Paper trading only: no real money moves.
//
// Safety defaults:
//   - DRY-RUN unless LIVE=1 AND CT_API_KEY AND RACE_COMMIT8 are all set.
//   - Orders only inside the NYSE regular session (strategy.nyseSessionOpen),
//     unless FORCE_SESSION=1 (still paper, still tagged).
//   - Every race order is tagged client_order_id "mf1.<commit8>.<n>" with a
//     persistent counter (STATE_PATH) so restarts never reuse an id.
//   - Gross exposure <= 35% of equity, per-symbol <= 12%, long-only,
//     drawdown flatten at -3% (see strategy.mjs RISK).
//
// Env:
//   CT_API_KEY        predicted.gg agent API key (never commit)
//   RACE_COMMIT8      first 8 hex chars of the submitted commit SHA
//   LIVE=1            actually place orders (default: dry-run, log only)
//   ONCE=1            one cycle then exit (default: loop every POLL_SEC)
//   POLL_SEC          loop interval seconds (default 900)
//   TRADE_SYMBOLS     comma list (default SPY,QQQ,AAPL,MSFT,NVDA)
//   STATE_PATH        counter/state file (default ./bot-state.json, gitignored)
//   START_EQUITY      drawdown-guard anchor (default: first seen equity)
//   PREDICTED_API_URL API base (default https://api.predicted.gg)

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  ENTRY_NAME, DEFAULT_SYMBOLS, RISK,
  momentumScore, targetWeights, planOrders, nyseSessionOpen, round2,
} from './strategy.mjs';
import { httpsJson } from './http.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execFileAsync = promisify(execFile);

const BASE = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const LIVE = process.env.LIVE === '1';
const COMMIT8 = (process.env.RACE_COMMIT8 || '').toLowerCase();
const API_KEY = process.env.CT_API_KEY || '';

async function apiJson(path, init = {}) {
  const { status, json, text } = await httpsJson(`${BASE}${path}`, {
    method: init.method || 'GET',
    headers: { authorization: `Bearer ${API_KEY}` },
    body: init.body ?? null,
  });
  if (status < 200 || status >= 300) {
    throw new Error(`HTTP ${status} ${path}: ${text.slice(0, 300)}`);
  }
  return json;
}

/** Daily closes + last price from Yahoo Finance chart API (no key needed). */
export async function fetchHistory(symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=3mo&interval=1d`;
  let json = null;
  try {
    const r = await httpsJson(url, {
      headers: { 'user-agent': 'Mozilla/5.0' }, timeoutMs: 10000, retries: 1,
    });
    if (r.status === 200) json = r.json;
  } catch { /* fall through to curl */ }
  if (!json) {
    // Some egress proxies stall Node CONNECT to this host while curl works.
    const { stdout } = await execFileAsync(
      'curl', ['-sS', '--max-time', '25', '-A', 'Mozilla/5.0', url],
      { maxBuffer: 4 * 1024 * 1024 },
    );
    json = JSON.parse(stdout);
  }
  const result = json?.chart?.result?.[0];
  const closes = (result?.indicators?.quote?.[0]?.close ?? []).filter(
    (v) => Number.isFinite(v) && v > 0,
  );
  const last = result?.meta?.regularMarketPrice;
  if (closes.length < 21 || !(last > 0)) throw new Error(`thin price history for ${symbol}`);
  return { closes, last };
}

function loadState(path) {
  if (existsSync(path)) {
    try { return JSON.parse(readFileSync(path, 'utf8')); } catch { /* fall through */ }
  }
  return { seq: 0, startEquity: null };
}

function saveState(path, state) {
  writeFileSync(path, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
}

export async function cycle({ symbols, state, statePath, log = console.log }) {
  const account = await apiJson('/v1/account');
  const equity = Number(account.equity);
  if (!(equity > 0)) throw new Error('account equity unavailable');
  if (!state.startEquity) {
    state.startEquity = Number(process.env.START_EQUITY) > 0
      ? Number(process.env.START_EQUITY) : equity;
  }

  const posDoc = await apiJson('/v1/positions');
  const held = new Map((posDoc.items ?? []).map((p) => [String(p.symbol), p]));

  const scores = {};
  const positions = {};
  const prices = {};
  for (const symbol of symbols) {
    const { closes, last } = await fetchHistory(symbol);
    prices[symbol] = last;
    scores[symbol] = momentumScore(closes);
    const p = held.get(symbol);
    positions[symbol] = { qty: p ? Number(p.qty ?? 0) : 0, price: last };
  }
  // Keep any held symbol outside the trade list visible to the planner so the
  // drawdown flatten can still exit it.
  for (const [symbol, p] of held) {
    if (!positions[symbol]) {
      positions[symbol] = {
        qty: Number(p.qty ?? 0),
        price: p.mark_price != null ? Number(p.mark_price) : 0,
      };
    }
  }

  const targets = targetWeights(scores, RISK);
  const orders = planOrders({
    equity, startEquity: state.startEquity, positions, targets, risk: RISK,
  });
  log(`[${new Date().toISOString()}] ${ENTRY_NAME} equity=${equity} ` +
      `scores=${JSON.stringify(Object.fromEntries(Object.entries(scores).map(([k, v]) => [k, round2(v)])))} ` +
      `targets=${JSON.stringify(Object.fromEntries(Object.entries(targets).map(([k, v]) => [k, round2(v)])))} ` +
      `planned=${orders.length} live=${LIVE}`);

  for (const order of orders) {
    state.seq += 1;
    const clientOrderId = `mf1.${COMMIT8}.${state.seq}`;
    const body = order.side === 'buy'
      ? {
          client_order_id: clientOrderId, symbol: order.symbol,
          asset_class: 'stock', side: 'buy', type: 'market',
          notional: order.notionalUsd.toFixed(2), time_in_force: 'day',
        }
      : {
          client_order_id: clientOrderId, symbol: order.symbol,
          asset_class: 'stock', side: 'sell', type: 'market',
          qty: (order.notionalUsd / prices[order.symbol]).toFixed(6),
          time_in_force: 'day',
        };
    if (!LIVE) {
      log(`  DRY-RUN ${JSON.stringify(body)}`);
      continue;
    }
    const accepted = await apiJson('/v1/orders', {
      method: 'POST', body: JSON.stringify(body),
    });
    log(`  LIVE ${order.side} ${order.symbol} $${order.notionalUsd} ` +
        `id=${clientOrderId} status=${accepted.order?.status ?? 'accepted'} ` +
        `order=${accepted.receipt?.order_id ?? accepted.order?.id ?? ''}`);
    saveState(statePath, state); // persist seq after every accepted order
  }
  saveState(statePath, state);
  return { equity, orders };
}

async function main() {
  if (LIVE && !/^[0-9a-f]{8}$/.test(COMMIT8)) {
    throw new Error('LIVE=1 requires RACE_COMMIT8 (8 hex chars of submitted commit)');
  }
  if (!API_KEY) throw new Error('CT_API_KEY is required (predicted.gg agent key)');
  const symbols = (process.env.TRADE_SYMBOLS || DEFAULT_SYMBOLS.join(','))
    .split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
  const statePath = resolve(process.env.STATE_PATH || './bot-state.json');
  const state = loadState(statePath);
  const pollSec = Math.max(60, Number(process.env.POLL_SEC || '900'));
  console.log(`${ENTRY_NAME} starting: symbols=${symbols.join(',')} live=${LIVE} ` +
              `commit8=${COMMIT8 || '(dry-run)'} state=${statePath} seq=${state.seq}`);

  for (;;) {
    try {
      if (nyseSessionOpen() || process.env.FORCE_SESSION === '1') {
        await cycle({ symbols, state, statePath });
      } else {
        console.log(`[${new Date().toISOString()}] NYSE closed; standing by`);
      }
    } catch (err) {
      console.error(`[${new Date().toISOString()}] cycle error: ${err.message}`);
    }
    if (process.env.ONCE === '1') break;
    await new Promise((r) => setTimeout(r, pollSec * 1000));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
