// Causal race mode: a regime-gated dip-buy scalper for unseen bars.
//
// The replay charges about 12 bps of fixed costs per round trip (4 bps fee each way
// plus 2 bps modelled slippage each way) plus constant-product price impact that
// grows with size, so the bot only buys pullbacks that are large enough to clear the
// hurdle and sizes every tranche against both equity and the latest close depth
// (impact budget). Two entry modes share one position:
//
//   - trend mode (close at least 80 bps above the slow EMA, slow EMA not falling):
//     50%-of-equity tranches, up to 2; exit on a trend break (close 100 bps under
//     the slow EMA), a 350 bps take-profit, a 150 bps stop, or after 720 bars.
//   - scalp mode (uptrend or within 30 bps under the slow EMA): 10%-of-equity
//     tranches, up to 2; exit when the close recovers 20 bps above the fast EMA,
//     an 80 bps take-profit, a 150 bps stop, after 40 bars, or on a trend break.
//
// Entries need a dip of at least 7 bps under the fast EMA (16 bars); ladder adds
// need 8 bps more per tranche already held. If the window never trends and the
// trade pace falls behind, the dip bar drops to 3 bps and, late in the window,
// 7%-of-equity micro entries are allowed outside the trend gate so the bot keeps
// trading with bounded cost. Parameters were tuned on the dev window only and
// stress-checked on its mirrored (downtrend) and time-reversed twins.
//
// Determinism: EMAs run in float64 (+ - * / only, IEEE 754 correctly rounded),
// amounts are BigInt, and there is no clock, environment or randomness anywhere.

import type { BarsState, OrderInput } from './vendor/makefun-bars.ts';

const FAST_SPAN = 16;
const SLOW_SPAN = 300;
const WARMUP_BARS = 50;
const SLOPE_BARS = 30;
const SLOPE_TOL_BPS = 20;
const GATE_BPS = 30;
const DIP_BPS = 7;
const STEP_BPS = 8;
const MAX_TRANCHES = 2;
const ADD_GAP = 3;
const TREND_MODE_BPS = 80;
const TREND_BREAK_BPS = 100;
const UP_TP_BPS = 350;
const UP_MAX_HOLD = 720;
const EXIT_ABOVE_BPS = 20;
const DOWN_TP_BPS = 80;
const DOWN_MAX_HOLD = 40;
const SL_BPS = 150;
const COOLDOWN = 2;
const UP_TRANCHE_BPS = 5000n;
const DOWN_TRANCHE_BPS = 1000n;
const MICRO_BPS = 700n;
const DEPTH_BPS = 8n;
const MAX_SLIPPAGE_BPS = 300;

/** Stateful causal strategy for one symbol; feed it every bar, ask it for orders. */
export class CausalScalper {
  #emaFast: number | null = null;
  #emaSlow: number | null = null;
  #emaSlowHist: number[] = [];
  #barsSeen = 0;
  #entryBar = -1;
  #lastExitBar = -100000;
  #lastAddBar = -100000;
  #tranches = 0;
  #mode: 'trend' | 'scalp' = 'scalp';
  #trades = 0;
  readonly #alphaFast = 2 / (FAST_SPAN + 1);
  readonly #alphaSlow = 2 / (SLOW_SPAN + 1);

  /** Fold one bar's close into the indicators. Call for every bar, traded or not. */
  onBar(close: bigint): void {
    const c = Number(close);
    if (this.#emaFast === null || this.#emaSlow === null) {
      this.#emaFast = c;
      this.#emaSlow = c;
    } else {
      this.#emaFast += this.#alphaFast * (c - this.#emaFast);
      this.#emaSlow += this.#alphaSlow * (c - this.#emaSlow);
    }
    this.#emaSlowHist.push(this.#emaSlow);
    this.#barsSeen++;
  }

  #trancheNotional(state: BarsState, symbol: string, sizeBps: bigint): bigint {
    const byEquity = (state.equity * sizeBps) / 10000n;
    const depth = state.depthAt(symbol);
    const byDepth = depth === null ? byEquity : (depth[0] * DEPTH_BPS) / 10000n;
    let n = byEquity < byDepth ? byEquity : byDepth;
    if (n > state.cash) n = state.cash;
    return n;
  }

  /**
   * Orders for this batch, given the account state after this batch's bar.
   * `barIndex` counts bars seen for the symbol (0-based), `close` is this bar's close.
   */
  orders(state: BarsState, symbol: string, barIndex: number, close: bigint): OrderInput[] {
    if (this.#barsSeen < WARMUP_BARS || this.#emaFast === null || this.#emaSlow === null) return [];
    const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
    const c = Number(close);
    const emaF = this.#emaFast;
    const emaS = this.#emaSlow;
    const hist = this.#emaSlowHist;
    const slopeRef = hist.length > SLOPE_BARS ? hist[hist.length - 1 - SLOPE_BARS] : hist[0];
    const slopeOk = emaS >= slopeRef * (1 - SLOPE_TOL_BPS / 10000);
    const uptrend = c >= emaS && slopeOk;
    const nearFlat = c >= emaS * (1 - GATE_BPS / 10000);
    const dipNow = ((emaF - c) / emaF) * 10000;
    const micro = (barIndex >= 720 && this.#trades < 8) || (barIndex >= 1080 && this.#trades < 16);
    let dipNeed = DIP_BPS;
    if (barIndex >= 300 && this.#trades < 4) dipNeed = Math.max(3, Math.floor(DIP_BPS / 2));
    if (micro) dipNeed = 3;

    const held = state.positions.get(symbol);
    if (held !== undefined && held.qty > 0n) {
      const heldVal = state.value(symbol, held.qty, close);
      const pnlBps = held.cost > 0n ? (Number(heldVal - held.cost) / Number(held.cost)) * 10000 : 0;
      const heldBars = barIndex - this.#entryBar;
      let exit = false;
      if (pnlBps <= -SL_BPS) exit = true;
      if (this.#mode === 'trend') {
        if (c < emaS * (1 - TREND_BREAK_BPS / 10000)) exit = true;
        if (pnlBps >= UP_TP_BPS) exit = true;
        if (heldBars >= UP_MAX_HOLD) exit = true;
      } else {
        if (c >= emaF * (1 + EXIT_ABOVE_BPS / 10000)) exit = true;
        if (pnlBps >= DOWN_TP_BPS) exit = true;
        if (heldBars >= DOWN_MAX_HOLD) exit = true;
        if (c < emaS * (1 - TREND_BREAK_BPS / 10000) && heldBars >= 5) exit = true;
      }
      if (exit) {
        this.#lastExitBar = barIndex;
        this.#tranches = 0;
        this.#entryBar = -1;
        this.#trades++;
        return [{ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
      const needDip = dipNeed + STEP_BPS * this.#tranches;
      const sizeBps = this.#mode === 'trend' ? UP_TRANCHE_BPS : DOWN_TRANCHE_BPS;
      if (this.#tranches < MAX_TRANCHES && dipNow >= needDip && barIndex - this.#lastAddBar >= ADD_GAP && nearFlat) {
        const notional = this.#trancheNotional(state, symbol, sizeBps);
        if (notional >= minNotional) {
          this.#tranches++;
          this.#lastAddBar = barIndex;
          this.#trades++;
          return [{ side: 'buy', symbol, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS }];
        }
      }
      return [];
    }

    if (barIndex - this.#lastExitBar < COOLDOWN) return [];
    if (dipNow < dipNeed) return [];
    if (uptrend) {
      this.#mode = c >= emaS * (1 + TREND_MODE_BPS / 10000) ? 'trend' : 'scalp';
      const sizeBps = this.#mode === 'trend' ? UP_TRANCHE_BPS : DOWN_TRANCHE_BPS;
      const notional = this.#trancheNotional(state, symbol, sizeBps);
      if (notional >= minNotional) {
        this.#tranches = 1;
        this.#entryBar = barIndex;
        this.#lastAddBar = barIndex;
        this.#trades++;
        return [{ side: 'buy', symbol, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
      return [];
    }
    if (nearFlat) {
      this.#mode = 'scalp';
      const notional = this.#trancheNotional(state, symbol, DOWN_TRANCHE_BPS);
      if (notional >= minNotional) {
        this.#tranches = 1;
        this.#entryBar = barIndex;
        this.#lastAddBar = barIndex;
        this.#trades++;
        return [{ side: 'buy', symbol, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
      return [];
    }
    if (micro) {
      this.#mode = 'scalp';
      const notional = this.#trancheNotional(state, symbol, MICRO_BPS);
      if (notional >= minNotional) {
        this.#tranches = 1;
        this.#entryBar = barIndex;
        this.#lastAddBar = barIndex;
        this.#trades++;
        return [{ side: 'buy', symbol, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
    }
    return [];
  }
}
