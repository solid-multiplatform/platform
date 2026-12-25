/**
 * How close an implementation trace must stay to its reference (design/verify
 * 3.5). The comparator evaluates the reference at the trace's own sample
 * times, so a dropped frame never counts against the implementation.
 *
 * | comparison          | RMS                   | rest       | settle     |
 * | ------------------- | --------------------- | ---------- | ---------- |
 * | scroll (harness A)  | <= 1 unit             | +-1 unit   | +-1 frame  |
 * | scroll (harness B)  | <= 3 units            | +-2 units  | +-2 frames |
 * | springs             | <= 0.5% of the travel | -          | +-1 frame  |
 *
 * Settle time is the first sample after which every sample stays within
 * `epsilon` of the trace's last value; the two settle times are compared in
 * sample intervals ("frames") on the trace's own grid.
 */

/**
 * @typedef {{
 *   rms: number,
 *   maxAbs?: number,
 *   rest: number,
 *   settleFrames: number,
 *   epsilon: number,
 *   relative?: boolean,
 * }} Tolerance
 * `relative`: `rms`, `maxAbs` and `rest` are fractions of the travel, from
 * where the reference is at the anchor to its rest.
 */

/** @type {Readonly<Record<'scroll-a' | 'scroll-b' | 'spring', Readonly<Tolerance>>>} */
export const TOLERANCES = Object.freeze({
  /** Harness A: the engine on a fake clock, input on frame boundaries. */
  'scroll-a': Object.freeze({ rms: 1, rest: 1, settleFrames: 1, epsilon: 0.5 }),
  /** Harness B: real touch through Chromium (u05). */
  'scroll-b': Object.freeze({ rms: 3, rest: 2, settleFrames: 2, epsilon: 0.5 }),
  /** A spring run recorded per frame against the analytic oscillator. */
  spring: Object.freeze({
    rms: 0.005,
    rest: 0.005,
    settleFrames: 1,
    epsilon: 0.5,
    relative: true,
  }),
});

/**
 * The tolerance for a trace compared with a model: springs by the travel,
 * scroll by the harness that recorded it (`meta.harness`, A by default).
 * @param {string} modelId
 * @param {{ meta?: Record<string, unknown> }} trace
 * @returns {Readonly<Tolerance>}
 */
export function toleranceFor(modelId, trace) {
  if (modelId === 'springs') return TOLERANCES.spring;
  const harness = trace.meta?.harness;
  return harness === 'B' || harness === 'device'
    ? TOLERANCES['scroll-b']
    : TOLERANCES['scroll-a'];
}
