/**
 * The gesture scripts every scroll trace replays (design/verify 3.3), and the
 * display frames they are delivered on. Plain ESM: the vitest harness, the
 * reference models and `compare.mjs` read the same scripts.
 *
 * A script is a finger's path on the scroll axis in scene units, with each
 * sample's event time `t` (ms, the digitizer's clock) apart from when it
 * reaches the app: a sample arrives at the first display frame at or after
 * `max(t, arrival)`, as browsers deliver coalesced input at frame boundaries.
 * `arrival` holds a sample back (a burst the host delivers late, together).
 *
 * A release (`up` or `cancel`) carries `v`, the finger's true velocity at that
 * moment in units/ms (positive where `pos` grows). Gating scripts hold a
 * constant velocity for at least 100 ms before each release, so the reference
 * needs no velocity estimator and estimator detail cannot decide a pass. The
 * content moves against the finger: offset = start - (pos - pos at down).
 */

/** @typedef {'down' | 'move' | 'up' | 'cancel'} Phase */
/**
 * @typedef {{
 *   t: number,
 *   pos: number,
 *   phase: Phase,
 *   cross?: number,
 *   arrival?: number,
 *   v?: number,
 * }} ScriptSample
 */
/**
 * @typedef {{
 *   id: string,
 *   title: string,
 *   axis: 'x' | 'y',
 *   hz: number,
 *   samples: ScriptSample[],
 *   releaseVelocity?: number,
 *   layout: {
 *     content: number,
 *     viewport: number,
 *     start: number,
 *     snap?: number,
 *     paging?: boolean,
 *   },
 *   gating: boolean,
 * }} GestureScript
 */
/** One display frame in `every` lasts `ms` instead of the period. @typedef {{ every: number, ms: number }} Drops */
/** @typedef {{ hz: number, drops?: Drops | null }} FrameRate */

/** Holding still this long before a release means the finger stopped (AOSP VelocityTracker ASSUME_POINTER_STOPPED_TIME). */
export const MIN_HOLD_MS = 100;

/**
 * Samples of a finger moving at `v` units/ms from `pos` at `t`, every
 * `1000 / hz` ms for `ms` ms (the last sample at `t + ms`).
 * @param {number} t @param {number} pos @param {number} v @param {number} ms @param {number} hz
 * @param {number} [crossRatio] cross-axis movement per unit of main-axis movement
 * @returns {ScriptSample[]}
 */
function moving(t, pos, v, ms, hz, crossRatio) {
  const step = 1000 / hz;
  const n = Math.round(ms / step);
  /** @type {ScriptSample[]} */
  const out = [];
  for (let i = 1; i <= n; i++) {
    const dt = i * step;
    /** @type {ScriptSample} */
    const s = { t: round3(t + dt), pos: round3(pos + v * dt), phase: 'move' };
    if (crossRatio !== undefined)
      s.cross = round3(Math.abs(v * dt) * crossRatio);
    out.push(s);
  }
  return out;
}

/** Times and positions to a thousandth: scripts print and compare cleanly. */
const round3 = (/** @type {number} */ x) => Math.round(x * 1000) / 1000;

/** @param {ScriptSample[]} samples */
const last = (samples) =>
  /** @type {ScriptSample} */ (samples[samples.length - 1]);

/**
 * A flick: down at `t`, constant velocity `v` for `ms`, release at the last
 * sample's place and time with `v`.
 * @param {number} t @param {number} pos @param {number} v @param {number} ms @param {number} hz
 * @param {{ phase?: 'up' | 'cancel', cross?: number }} [o]
 * @returns {ScriptSample[]}
 */
function flick(t, pos, v, ms, hz, o = {}) {
  /** @type {ScriptSample} */
  const down = { t, pos, phase: 'down' };
  if (o.cross !== undefined) down.cross = 0;
  const moves = moving(t, pos, v, ms, hz, o.cross);
  const end = last(moves);
  /** @type {ScriptSample} */
  const up = { t: end.t, pos: end.pos, phase: o.phase ?? 'up', v };
  if (o.cross !== undefined) up.cross = end.cross;
  return [down, ...moves, up];
}

const LIST = { content: 8000, viewport: 800 };

/** @type {readonly GestureScript[]} */
export const SCRIPTS = Object.freeze(
  /** @type {Omit<GestureScript, 'releaseVelocity'>[]} */ ([
    {
      id: 'short-flick',
      title: 'a short flick in the middle of a list',
      axis: 'y',
      hz: 120,
      samples: flick(0, 600, -1.2, 120, 120),
      layout: { ...LIST, start: 1000 },
      gating: true,
    },
    {
      id: 'long-flick',
      title: 'a long, fast flick that drifts sideways (the two-axis script)',
      axis: 'y',
      hz: 120,
      samples: flick(0, 700, -4, 150, 120, { cross: 0.3 }),
      layout: { ...LIST, start: 0 },
      gating: true,
    },
    {
      id: 'flick-hold-release',
      title:
        'a flick, then the finger holds still 100 ms before lifting: no fling',
      axis: 'y',
      hz: 120,
      samples: (() => {
        const s = flick(0, 600, -2, 120, 120);
        const up = last(s);
        // Held still: no move arrives while the finger rests; it lifts 100 ms later.
        return [
          ...s.slice(0, -1),
          { t: up.t + MIN_HOLD_MS, pos: up.pos, phase: 'up', v: 0 },
        ];
      })(),
      layout: { ...LIST, start: 1000 },
      gating: true,
    },
    {
      id: 'slow-drag',
      title: 'a slow drag released under the minimum fling speed',
      axis: 'y',
      hz: 120,
      samples: flick(0, 600, -0.15, 400, 120),
      layout: { ...LIST, start: 1000 },
      gating: true,
    },
    {
      id: 'flick-into-edge',
      title: 'a flick that reaches the end and bounces',
      axis: 'y',
      hz: 120,
      samples: flick(0, 600, -3, 120, 120),
      layout: { ...LIST, start: 6800 },
      gating: true,
    },
    {
      id: 'pull-release',
      title:
        'pull past the top edge (rubber band) and release while moving out',
      axis: 'y',
      hz: 120,
      samples: flick(0, 200, 1, 200, 120),
      layout: { ...LIST, start: 0 },
      gating: true,
    },
    {
      id: 'pull-cancel',
      title:
        'pull past the top edge and the platform cancels the touch while moving out',
      axis: 'y',
      hz: 120,
      samples: flick(0, 200, 1, 200, 120, { phase: 'cancel' }),
      layout: { ...LIST, start: 0 },
      gating: true,
    },
    {
      id: 'catch-150',
      title:
        'a flick caught by a touch 150 ms after release, lifted without moving',
      axis: 'y',
      hz: 120,
      samples: (() => {
        const s = flick(0, 600, -2.5, 120, 120);
        const up = last(s);
        const at = up.t + 150;
        return [
          ...s,
          { t: at, pos: 400, phase: 'down' },
          { t: at + 60, pos: 400, phase: 'up', v: 0 },
        ];
      })(),
      layout: { ...LIST, start: 1000 },
      gating: true,
    },
    {
      id: 'catch-mid-bounce',
      title:
        'a flick into the end, caught while it bounces, lifted without moving',
      axis: 'y',
      hz: 120,
      samples: (() => {
        const s = flick(0, 600, -3, 120, 120);
        const up = last(s);
        const at = up.t + 90;
        return [
          ...s,
          { t: at, pos: 400, phase: 'down' },
          { t: at + 60, pos: 400, phase: 'up', v: 0 },
        ];
      })(),
      layout: { ...LIST, start: 6800 },
      gating: false,
    },
    {
      id: 'snap-flick',
      title: 'a flick on a rail that snaps to 300-unit slots',
      axis: 'x',
      hz: 120,
      samples: flick(0, 900, -1.5, 120, 120),
      layout: { content: 6000, viewport: 1000, start: 900, snap: 300 },
      gating: false,
    },
    {
      id: 'repeated-flicks',
      title:
        'three flicks, each catching the content 200 ms after the last release',
      axis: 'y',
      hz: 120,
      samples: (() => {
        /** @type {ScriptSample[]} */
        const out = [];
        let t = 0;
        for (let i = 0; i < 3; i++) {
          const s = flick(t, 700, -3, 100, 120);
          out.push(...s);
          t = last(s).t + 200;
        }
        return out;
      })(),
      layout: { content: 40000, viewport: 800, start: 0 },
      gating: true,
    },
    {
      id: 'burst-30hz',
      title:
        '30 Hz input, then a coalesced burst that arrives late in one frame, then release',
      axis: 'y',
      hz: 30,
      samples: (() => {
        const v = -2;
        // 30 Hz samples for 100 ms, then four 8 ms samples the host holds back
        // and delivers together with the release, 12 ms after the last one.
        const head = flick(0, 600, v, 100, 30).slice(0, -1);
        const from = last(head);
        const burst = [1, 2, 3, 4].map((i) => ({
          t: round3(from.t + 8 * i),
          pos: round3(from.pos + v * 8 * i),
          phase: /** @type {Phase} */ ('move'),
          arrival: round3(from.t + 8 * 4 + 12),
        }));
        const end = last(burst);
        return [
          ...head,
          ...burst,
          { t: end.t, pos: end.pos, phase: 'up', v, arrival: end.arrival },
        ];
      })(),
      layout: { ...LIST, start: 1000 },
      gating: true,
    },
  ]).map(withRelease),
);

/**
 * A held drag: down at `t`, `v` for `ms`, then the finger rests `MIN_HOLD_MS`
 * and lifts at rest (no fling).
 * @param {number} t @param {number} pos @param {number} v @param {number} ms @param {number} hz
 * @returns {ScriptSample[]}
 */
function heldDrag(t, pos, v, ms, hz) {
  const s = flick(t, pos, v, ms, hz);
  const up = last(s);
  return [
    ...s.slice(0, -1),
    { t: up.t + MIN_HOLD_MS, pos: up.pos, phase: 'up', v: 0 },
  ];
}

const PAGES = { content: 5000, viewport: 1000, start: 1000, paging: true };

/**
 * Scripts on a paging rail (`isPagingEnabled`: pages one viewport long).
 * Apart from SCRIPTS: harness A replays SCRIPTS on a list, and the paging
 * model is provisional (its curve and one-page limit await a trace).
 * @type {readonly GestureScript[]}
 */
export const PAGING_SCRIPTS = Object.freeze(
  /** @type {Omit<GestureScript, 'releaseVelocity'>[]} */ ([
    {
      id: 'page-flick',
      title:
        'a fast flick whose projection passes two pages: it moves one page',
      axis: 'x',
      hz: 120,
      samples: flick(0, 900, -3, 120, 120),
      layout: PAGES,
      gating: false,
    },
    {
      id: 'page-drag',
      title: 'a drag past half a page, held and lifted: the next page',
      axis: 'x',
      hz: 120,
      samples: heldDrag(0, 900, -1, 600, 120),
      layout: PAGES,
      gating: false,
    },
    {
      id: 'page-drag-back',
      title: 'a drag short of half a page, held and lifted: back to its page',
      axis: 'x',
      hz: 120,
      samples: heldDrag(0, 900, -1, 300, 120),
      layout: PAGES,
      gating: false,
    },
  ]).map(withRelease),
);

/** @param {Omit<GestureScript, 'releaseVelocity'>} s @returns {GestureScript} */
function withRelease(s) {
  const release = s.samples.find(
    (x) => x.phase === 'up' || x.phase === 'cancel',
  );
  return Object.freeze({ ...s, releaseVelocity: release?.v });
}

/**
 * The script with this id, from SCRIPTS or PAGING_SCRIPTS.
 * @param {string} id
 * @returns {GestureScript}
 */
export function script(id) {
  const all = [...SCRIPTS, ...PAGING_SCRIPTS];
  const found = all.find((s) => s.id === id);
  if (found === undefined)
    throw new Error(
      `no gesture script "${id}" (${all.map((s) => s.id).join(', ')})`,
    );
  return found;
}

/** The display rates harness A runs every script at: 60, 90 and 120 Hz, and 60 Hz with one 50 ms frame in five. */
export const RATES = Object.freeze([
  { hz: 60, drops: null },
  { hz: 90, drops: null },
  { hz: 120, drops: null },
  { hz: 60, drops: { every: 5, ms: 50 } },
]);

/** `60`, `90`, `120`, or `60d` for 60 Hz with dropped frames: the scope in a burn-down key. @param {FrameRate} rate */
export function rateName(rate) {
  return `${rate.hz}${rate.drops ? 'd' : ''}`;
}

/**
 * Display frame times from 0 to at least `until`: every `1000 / hz` ms, with
 * one frame in `drops.every` lasting `drops.ms`.
 * @param {FrameRate} rate
 * @param {number} until
 * @returns {number[]}
 */
export function frameTimes(rate, until) {
  const period = 1000 / rate.hz;
  /** @type {number[]} */
  const out = [0];
  let t = 0;
  for (let k = 0; t < until; k++) {
    t +=
      rate.drops && k % rate.drops.every === rate.drops.every - 1
        ? rate.drops.ms
        : period;
    out.push(t);
  }
  return out;
}

/**
 * When each sample reaches the app: the first frame at or after
 * `max(t, arrival)`; without frames (a device trace), `max(t, arrival)`.
 * Input keeps its order: a sample never arrives before the one ahead of it.
 * @param {GestureScript} s
 * @param {number[] | null} frames
 * @returns {number[]}
 */
export function arrivals(s, frames) {
  let previous = -Infinity;
  return s.samples.map((x) => {
    const due = Math.max(x.t, x.arrival ?? x.t, previous);
    // A frame within a microsecond counts as on time: frame times are sums of floats.
    const frame = frames === null ? due : frames.find((f) => f >= due - 1e-6);
    if (frame === undefined)
      throw new Error(`script ${s.id}: no frame at or after ${due} ms`);
    previous = frame;
    return frame;
  });
}

/**
 * Every problem with a script: phases in order (a down first, a move only
 * while down, a release ends each touch), times that never go back, a velocity
 * on each release, and for a gating script a constant velocity held at least
 * 100 ms before each release that moves.
 * @param {GestureScript} s
 * @returns {string[]}
 */
export function validateScript(s) {
  /** @type {string[]} */
  const errors = [];
  let down = false;
  let previous = -Infinity;
  s.samples.forEach((x, i) => {
    const at = `${s.id} sample ${i}`;
    if (!(x.t >= previous)) errors.push(`${at}: time goes back`);
    previous = x.t;
    if (x.phase === 'down') {
      if (down) errors.push(`${at}: down while down`);
      down = true;
    } else if (!down) errors.push(`${at}: ${x.phase} while up`);
    if (x.phase === 'up' || x.phase === 'cancel') {
      down = false;
      if (typeof x.v !== 'number')
        errors.push(`${at}: a release carries its true velocity v`);
      else if (s.gating && x.v !== 0) {
        // The finger moved at v for the last MIN_HOLD_MS before release.
        const from = x.t - MIN_HOLD_MS;
        const window = s.samples.filter(
          (y, j) => j <= i && y.t >= from - 1e-6 && y.phase !== 'down',
        );
        const first = s.samples
          .slice(0, i + 1)
          .findLast((y) => y.t <= from + 1e-6);
        if (
          first === undefined ||
          first.phase === 'up' ||
          first.phase === 'cancel'
        )
          errors.push(
            `${at}: no constant velocity for ${MIN_HOLD_MS} ms before release`,
          );
        else
          for (const y of window) {
            const expected = first.pos + x.v * (y.t - first.t);
            if (Math.abs(y.pos - expected) > 0.01)
              errors.push(
                `${at}: the finger is not at constant velocity ${x.v} at ${y.t} ms`,
              );
          }
      }
    }
  });
  if (down) errors.push(`${s.id}: ends with the finger down`);
  return errors;
}
