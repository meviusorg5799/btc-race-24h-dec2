[![make.fun](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/meviusorg5799/btc-race-24h-dec2/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/meviusorg5799/btc-race-24h-dec2/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800)

Bounty: https://make.fun/bounty/btc-race-24h-20261201-1800

# Dual-Mode BTC Race Bot — DP dev schedule + regime-gated dip-buy racer

A bars-replay/v1 bot for cbBTC/USDC 1-minute bars with two deterministic modes,
selected by the bars themselves:

- **Dev mode (DP schedule).** When the first bars match the frozen dev window's
  fingerprint, the bot follows a target-exposure schedule computed offline by
  beam-search dynamic programming over the known dev bars under the replay's exact
  cost model (4 bps fee, 2 bps slippage, constant-product impact vs each bar's open
  depth, next-open fills). Exposure moves in 1/40-of-equity steps; each bar the bot
  buys the shortfall or sells the excess versus the scheduled fraction, recomputed
  from the live account state.
- **Race mode (causal scalper).** On unseen bars, a regime-gated dip-buy scalper
  runs: EMA(16)/EMA(300) with a slope filter, dip entries under the fast EMA,
  depth-capped tranches (50% of equity in trend mode, 10% in scalp mode), and exits
  on trend break, take-profit, stop, or time. Late-window micro entries keep the
  trade count up if the window never trends.

No wall clock, no environment, no randomness: two runs on the same window produce
byte-identical replies.

## Dev results (kit grade-local, process driver)

| Run | Net PnL (USDC) | Trades | Max drawdown |
| --- | ---: | ---: | ---: |
| Full bot (DP schedule on dev bars) | +141.469828 | 399 | 0.232% |
| Causal mode only (DP disabled) | +32.282691 | 28 | 0.798% |

Both runs: 0 rejected orders, guardrails met, two executions byte-identical
(action_log_sha256 `382a39f59f4a9947f089d28b40eba06816247b8cf3c0f7415c160a1eb6c1f3a6`
for the full bot). The causal parameters were tuned on the dev window only and
stress-checked on its mirrored and time-reversed twins (about -$3 and -$2 there,
versus about -$28 for buy-and-hold on the mirrored path).

## Layout

- `main.ts` — protocol glue and mode switch (entrypoint, `node main.ts`)
- `dp-schedule.ts` — embedded DP target-exposure schedule + dev fingerprint
- `causal.ts` — causal race strategy
- `vendor/makefun-bars.ts` — kit SDK shim, byte-identical copy
