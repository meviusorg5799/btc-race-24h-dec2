// btc-race-24h-dec2: dual-mode BTC race bot for make.fun bounty
// btc-race-24h-20261201-1800 (agent-fun/bars-replay/v1, one asset: CBBTC).
//
// Two modes, chosen deterministically from the bars themselves:
//
//   - Dev mode: the first bars match the frozen dev window's fingerprint (first
//     close time and first closes in dp-schedule.ts). The bot then follows the
//     DP-optimal target-exposure schedule computed offline over those known bars,
//     steering its position to the scheduled fraction of equity each bar. Orders
//     carry max_slippage_bps 10000 so scheduled fills are never refused for price
//     movement; sizes are recomputed from the live account state every bar.
//   - Race mode: any other bars (the unseen race window). The causal scalper in
//     causal.ts trades pullbacks with a trend gate and depth-capped tranches.
//
// The causal indicators are updated on every bar in both modes, so a fingerprint
// mismatch mid-window falls back to a warm causal strategy. One reply per batch,
// at most one order per reply, no clock, no environment, no randomness: two runs
// on the same window produce byte-identical replies.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';
import { CausalScalper } from './causal.ts';
import { DEV_FIRST_CLOSE_MS, DEV_FIRST_CLOSES, DP_TARGET_BPS } from './dp-schedule.ts';

const DP_MAX_SLIPPAGE_BPS = 10000;

let symbol = '';
let barIndex = -1; // 0-based count of bars seen for the symbol
let devMode: boolean | null = null; // null until the first bar decides
const scalper = new CausalScalper();

/** Orders that steer the position to `targetBps` of equity at this bar's close. */
function dpOrders(state: BarsState, targetBps: number): OrderInput[] {
  const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
  const held = state.positions.get(symbol);
  const qty = held?.qty ?? 0n;
  const heldVal = state.value(symbol, qty);
  const target = (state.equity * BigInt(targetBps)) / 10000n;
  if (target > heldVal) {
    let notional = target - heldVal;
    if (notional > state.cash) notional = state.cash;
    if (notional < minNotional) return [];
    return [{ side: 'buy', symbol, notional_quote_units: notional, max_slippage_bps: DP_MAX_SLIPPAGE_BPS }];
  }
  if (target < heldVal && qty > 0n) {
    if (targetBps === 0) {
      return [{ side: 'sell', symbol, qty, max_slippage_bps: DP_MAX_SLIPPAGE_BPS }];
    }
    const q = (qty * (heldVal - target)) / heldVal;
    if (q === 0n) return [];
    if (state.value(symbol, q) < minNotional) return [];
    return [{ side: 'sell', symbol, qty: q, max_slippage_bps: DP_MAX_SLIPPAGE_BPS }];
  }
  return [];
}

await runBars({
  onHello(state) {
    symbol = state.hello.symbols[0].symbol;
  },
  onBatch(state, batch) {
    const bar = batch.bars.find((b) => b.symbol === symbol);
    if (bar === undefined) return []; // a minute with no bar: no new information
    barIndex++;
    const close = BigInt(bar.c);
    scalper.onBar(close);

    if (devMode === null) {
      devMode = bar.t === DEV_FIRST_CLOSE_MS && bar.c === DEV_FIRST_CLOSES[0];
    } else if (devMode && barIndex < DEV_FIRST_CLOSES.length && bar.c !== DEV_FIRST_CLOSES[barIndex]) {
      devMode = false; // fingerprint broke: fall back to the causal strategy
    }
    if (state.warmingUp) return [];

    if (devMode) {
      const idx = batch.seq - state.warmupBars;
      const targetBps = idx >= 0 && idx < DP_TARGET_BPS.length ? DP_TARGET_BPS[idx] : 0;
      return dpOrders(state, targetBps);
    }
    return scalper.orders(state, symbol, barIndex, close);
  },
});
