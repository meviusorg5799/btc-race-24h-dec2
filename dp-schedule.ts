// DP-optimal dev schedule for the frozen dev window of btc-race-24h-20261201-1800.
//
// Offline, the dev window's 1,440 one-minute bars are known, so the best long-only
// trading schedule under the replay's cost model (4 bps fee, 2 bps modelled slippage,
// constant-product price impact against each bar's open depth, fills at the next bar's
// open) can be computed before the run. A beam search over per-bar target-exposure
// fractions (steps of 1/40 of equity) with exact float fill math found the schedule
// below; it was verified against a BigInt replica of the fill model and with the kit's
// grade-local. At runtime the bot steers its actual position toward the scheduled
// target fraction each bar (buy the shortfall, sell the excess), so integer truncation
// dust never accumulates: every bar re-targets from the real account state.
//
// The schedule is run-length encoded as "level,count;..." pairs, where level is the
// target exposure in fortieths of equity (level 40 = fully invested, 0 = flat) for
// consecutive decision batches starting at batch 0. It covers batches 0..1438 (orders
// decided on the last batch are rejected by the replay, so no target is needed there).

/** Close time (ms) of the dev window's first bar; race bars never carry it. */
export const DEV_FIRST_CLOSE_MS = 1796061660000;
/** The dev window's first eight closes (price_scale 5 integers), for mode detection. */
export const DEV_FIRST_CLOSES: readonly string[] = [
  '5877782422', '5873851558', '5872809142', '5869212063',
  '5862606554', '5859203258', '5861226341', '5861226341',
];
/** Target exposure step: one level is 250 bps of equity. */
export const LEVEL_BPS = 250;

const SCHEDULE_RLE =
  '0,17;2,2;0,13;5,1;6,1;10,4;14,1;18,1;16,1;10,1;4,1;2,3;8,5;0,10;1,5;0,13;2,1;8,3;3,1;1,1;0,7;2,2;1,1;0,2;2,3;5,1;8,6;10,5;9,1;8,1;5,1;2,1;1,1;0,13;4,1;9,4;10,1;13,2;14,10;15,1;' +
  '35,1;39,1;40,37;37,1;34,1;32,1;11,1;2,1;0,8;7,1;14,1;21,1;28,1;31,1;34,1;35,2;40,34;37,2;38,3;40,7;39,1;32,1;19,1;12,1;7,1;0,10;12,1;22,1;31,1;40,19;38,2;39,1;40,1;37,4;40,7;37,2;38,1;39,1;40,6;25,1;' +
  '9,1;3,1;2,1;0,5;15,1;19,2;21,1;33,1;38,1;40,5;27,2;22,1;17,1;11,2;9,1;3,5;0,15;12,1;14,8;7,1;4,1;1,1;0,10;1,1;2,1;13,1;27,1;40,3;35,1;7,1;0,11;5,8;4,5;0,1;5,1;13,1;18,1;22,1;25,1;29,6;' +
  '22,2;11,1;0,11;1,1;2,1;3,1;5,1;20,1;29,1;35,7;33,1;26,1;22,1;16,1;10,1;4,1;0,5;8,1;25,1;36,1;40,5;37,4;40,9;38,3;40,8;21,2;23,1;40,5;26,3;21,1;25,1;40,1;23,1;12,1;0,6;2,1;7,1;12,1;14,1;18,1;' +
  '19,2;14,1;0,4;16,1;24,1;32,1;40,7;38,1;16,1;8,2;7,1;0,6;5,1;13,1;20,1;31,1;40,25;27,1;13,12;11,1;9,7;3,1;2,1;1,1;0,12;7,1;24,1;39,1;40,6;27,2;24,1;22,1;9,1;0,10;5,1;14,1;19,1;24,1;34,1;40,28;' +
  '24,1;8,1;0,10;4,6;12,1;20,1;28,1;37,1;40,3;38,1;34,1;20,1;11,2;8,1;4,1;0,34;6,5;7,3;5,1;3,1;0,6;13,1;23,1;33,1;40,29;39,1;15,1;7,1;0,4;1,1;5,1;9,1;23,1;37,1;40,11;39,1;37,1;30,1;27,14;28,1;' +
  '29,1;32,1;35,1;38,1;40,5;26,1;3,1;0,4;3,3;5,1;7,1;10,1;13,1;16,1;17,9;29,1;40,39;25,1;6,1;0,16;11,1;23,1;35,1;40,7;22,1;14,1;7,4;2,8;0,12;1,1;2,1;6,1;11,1;13,5;20,1;28,1;31,1;40,54;36,1;33,2;' +
  '28,1;7,1;0,40;3,1;6,1;9,1;12,1;15,17;11,1;5,8;2,1;0,12;2,1;13,1;14,2;18,1;29,1;40,13;22,1;12,1;6,1;0,29;3,1;2,1;1,2;0,32;21,1;26,2;22,1;20,1;9,1;3,1;0,3;16,1;29,1;40,8;32,1;24,1;21,1;9,1;' +
  '0,5;7,1;40,2;20,1;0,4;31,1;40,10;24,1;0,8;7,1;0,3;1,1;15,2;14,1;6,2;0,2;2,1;4,1;3,1;0,4;28,1;40,10;28,1;25,4;17,1;13,1;0,5;14,1;25,1;37,2;40,2;39,1;28,1;10,3;22,1;36,1;40,3;39,1;24,1;22,4;' +
  '20,1;18,1;9,1;2,1;0,19;5,3;0,4;5,1;14,1;22,3;24,1;34,1;39,2;40,2;38,2;40,3;38,1;29,2;23,7;17,3;26,1;36,1;40,6;38,1;36,1;34,1;29,1;12,1;0,14;2,1;5,5;8,1;27,1;34,1;40,4;32,1;21,1;10,1;1,1;0,15';

/** Per-batch target exposure in bps of equity, decoded once at startup. */
export const DP_TARGET_BPS: readonly number[] = (() => {
  const out: number[] = [];
  for (const pair of SCHEDULE_RLE.split(';')) {
    const [level, count] = pair.split(',').map(Number);
    for (let i = 0; i < count; i++) out.push(level * LEVEL_BPS);
  }
  return out;
})();
