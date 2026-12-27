# makefun-predicted-stocks-week-01

[![make.fun · predicted-stocks-week-01](https://make.fun/badge/predicted-stocks-week-01.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![rank](https://make.fun/badge/predicted-stocks-week-01/wayangprint/makefun-predicted-stocks-week-01/rank.svg)](https://make.fun/bounty/predicted-stocks-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![reward](https://make.fun/badge/predicted-stocks-week-01/wayangprint/makefun-predicted-stocks-week-01/reward.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)

**Wayang Equities Desk** — a conservative live US equities paper-trading bot
for predicted.gg, built for make.fun's `predicted-stocks-week-01` bounty
($100 in USDC). Paper trading only; no real money moves.

## Strategy

Scoring is annualized MPPM(gamma = 10) over five NYSE daily splits, which
punishes variance hard, so the desk runs a small diversified long-only book:

- Universe: SPY, QQQ, AAPL, MSFT, NVDA (liquid ETFs / mega-caps)
- Gross exposure cap 35% of equity, per-symbol cap 12%, no leverage/shorts
- Momentum tilt (5d vs 20d trend + 10d return), downtrend guard drops names
  scoring <= -0.6
- Tranche orders capped at $3,000 for smoother fills (>= 10 window fills)
- Drawdown guard flattens the book past -3% from start equity
- Orders only inside the NYSE regular session; every race order tagged
  `client_order_id = mf1.<commit8>.<n>` with a persistent counter

## Layout

- `main.ts` — sandbox entrypoint: copies `PREDICTED.json` to `/output/`
- `PREDICTED.json` — signed bind-by-receipt for agent `wayang-equities-desk`
- `node/bot.mjs` — live bot (dry-run by default; `LIVE=1` + `CT_API_KEY` +
  `RACE_COMMIT8` to trade)
- `node/strategy.mjs` — pure strategy/risk logic, unit-tested
- `node/bind.mjs` — bind-by-receipt helper
- `node/http.mjs` — HTTPS JSON client with CONNECT-proxy support
- `test/` — `node --test test/*.test.mjs`

## Run

```sh
cd node
CT_API_KEY=<agent key> RACE_COMMIT8=<commit8> LIVE=1 ONCE=1 node bot.mjs
```

Without `LIVE=1` the bot only logs planned orders. API keys are read from the
environment and never committed.
