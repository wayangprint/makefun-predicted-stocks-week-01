// authored-by: Muse (Muse Spark) for make.fun predicted-stocks-week-01
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RISK, sma, momentumScore, targetWeights, planOrders, nyseSessionOpen,
} from '../node/strategy.mjs';
import { computeBindNonce, toLowerBase32 } from '../node/bind.mjs';

test('sma', () => {
  assert.equal(sma([1, 2, 3, 4], 2), 3.5);
  assert.equal(sma([1], 5), null);
});

test('momentumScore: uptrend positive, downtrend negative, bounded', () => {
  const up = Array.from({ length: 30 }, (_, i) => 100 + i);
  const down = Array.from({ length: 30 }, (_, i) => 130 - i);
  assert.ok(momentumScore(up) > 0);
  assert.ok(momentumScore(down) < 0);
  assert.ok(Math.abs(momentumScore(up)) <= 1);
  assert.equal(momentumScore([1, 2, 3]), 0);
});

test('targetWeights respects gross and per-symbol caps', () => {
  const w = targetWeights({ SPY: 1, QQQ: 1, AAPL: 0.5, MSFT: 0, NVDA: -0.9 });
  const gross = Object.values(w).reduce((a, b) => a + b, 0);
  assert.ok(gross <= RISK.maxGrossFrac + 1e-9, `gross ${gross}`);
  for (const v of Object.values(w)) assert.ok(v <= RISK.maxSymbolFrac + 1e-9);
  assert.equal(w.NVDA, 0); // downtrend guard
  assert.ok(w.SPY > w.MSFT); // momentum tilt
});

test('planOrders buys toward target, sells first, ignores dust', () => {
  const orders = planOrders({
    equity: 100000, startEquity: 100000,
    positions: { SPY: { qty: 100, price: 700 }, QQQ: { qty: 0, price: 600 } },
    targets: { SPY: 0.07, QQQ: 0.07 },
  });
  // SPY held $70k vs target $7k -> sell; QQQ $0 vs $7k -> buy. Sell first.
  assert.equal(orders[0].side, 'sell');
  assert.equal(orders[0].symbol, 'SPY');
  assert.equal(orders[1].side, 'buy');
  assert.equal(orders[1].notionalUsd, 3000); // tranche cap
  const dust = planOrders({
    equity: 100000, startEquity: 100000,
    positions: { SPY: { qty: 10, price: 700 } },
    targets: { SPY: 0.071 },
  });
  assert.equal(dust.length, 0);
});

test('planOrders drawdown guard flattens', () => {
  const orders = planOrders({
    equity: 96000, startEquity: 100000,
    positions: { SPY: { qty: 10, price: 700 } },
    targets: { SPY: 0.07 },
  });
  assert.equal(orders.length, 1);
  assert.equal(orders[0].side, 'sell');
  assert.equal(orders[0].notionalUsd, 3000); // tranche cap
});

test('nyseSessionOpen: weekend closed, weekday session open, holiday closed', () => {
  // 2026-12-27 is a Sunday; 2026-12-28 Monday 15:00 UTC = 10:00 ET.
  assert.equal(nyseSessionOpen(new Date('2026-12-27T15:00:00Z')), false);
  assert.equal(nyseSessionOpen(new Date('2026-12-28T15:00:00Z')), true);
  assert.equal(nyseSessionOpen(new Date('2026-12-28T13:00:00Z')), false); // 08:00 ET
  assert.equal(nyseSessionOpen(new Date('2026-12-25T15:00:00Z')), false); // Christmas
  assert.equal(nyseSessionOpen(new Date('2026-12-24T19:00:00Z')), false); // early close 13:00 ET
});

test('bind nonce format and determinism', () => {
  const n = computeBindNonce('predicted-stocks-week-01', 'acct-1', 'agt_x');
  assert.match(n, /^mf1:[a-z2-7]{40}$/);
  assert.equal(n, computeBindNonce('predicted-stocks-week-01', 'acct-1', 'agt_x'));
  assert.notEqual(n, computeBindNonce('predicted-stocks-week-01', 'acct-2', 'agt_x'));
  assert.equal(toLowerBase32(Buffer.from([0xff])), '74');
});
