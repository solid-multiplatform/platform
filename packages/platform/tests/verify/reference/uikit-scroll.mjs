/**
 * UIScrollView's scroll physics as a reference model: what a finger's script
 * would do to a UIScrollView's content offset over time. Written from the
 * sources cited below, never from packages/platform/src/sdk/scroll.ts, and
 * never tuned to make an implementation pass: comparing an engine with its
 * own constants proves nothing.
 *
 * Units: scene units (points) and milliseconds; velocities in units/ms, as
 * UIKit stores them. Offsets grow toward the content's end.
 *
 * Sources:
 * - The UIKit SDK header UIScrollView.h: `UIScrollViewDecelerationRateNormal`
 *   0.998, `UIScrollViewDecelerationRateFast` 0.99 (primary).
 * - WWDC 2018 session 803, "Designing Fluid Interfaces": the projection
 *   `(v / 1000) * d / (1 - d)` (primary).
 * - The Telegram-iOS UIKit decode, an instruction-level reading of UIKitCore
 *   (iOS 26.2) validated against recorded UIScrollView trajectories:
 *   https://github.com/TelegramMessenger/Telegram-iOS/blob/master/submodules/TelegramUI/Components/CoreList/docs/plans/2026-05-22-uikit-scrollview-physics-analysis.md
 *   (decoded; read with its 2026-08-10 corrections). The repository's scroll
 *   audit (scroll-physics, design/scroll 2.12) confirmed the constants
 *   against it; archive/mobile-demo/README.md cites it too. Its replica
 *   (CoreListDemo/ScrollPhysics) gives what the decode leaves unnumbered:
 *   where a deceleration stops.
 * - AOSP frameworks/native VelocityTracker.cpp `ASSUME_POINTER_STOPPED_TIME`
 *   40 ms and frameworks/base ScrollView.java ACTION_DOWN (primary): a
 *   stopped finger releases at rest; a touch-down stops momentum.
 * - The UIKit documentation, `UIScrollView.isPagingEnabled` (primary): a
 *   paging scroll view "stops on multiples of the scroll view's bounds".
 */
import { gates, isGated } from './provenance.mjs';
import {
  arrivals,
  frameTimes,
  script as scriptById,
} from '../traces/scripts.mjs';

/** @typedef {import('./provenance.mjs').Provenance} Provenance */
/** @typedef {import('./provenance.mjs').ReferenceModel} ReferenceModel */
/** @typedef {import('../traces/scripts.mjs').GestureScript} GestureScript */
/** @typedef {import('../traces/scripts.mjs').Drops} Drops */

const DECODE =
  'Telegram-iOS CoreList docs/plans/2026-05-22-uikit-scrollview-physics-analysis.md (UIKitCore iOS 26.2 decode)';
const HEADER = 'UIKit SDK header UIScrollView.h';
const REPLICA =
  "Telegram-iOS CoreList CoreListDemo/ScrollPhysics, the decode's replica of UIScrollView";
const PAGING_DOC = 'UIKit documentation, UIScrollView';

/**
 * Traces store times to the microsecond (format.mjs makeTrace): a time read
 * back is that of the frame or the arrival it was made from within this, ms.
 */
const TRACE_TIME = 1e-3;

/** Every constant the model uses. */
export const constants = Object.freeze({
  /** `UIScrollViewDecelerationRateNormal`: velocity kept per millisecond. */
  decelerationRate: 0.998,
  /** `UIScrollViewDecelerationRateFast`. */
  fastDecelerationRate: 0.99,
  /** The bounce's contraction of the overshoot per ms (`ln(0.99)` literal). */
  bounceRate: 0.99,
  /** `__UIScrollViewRubberBandCoefficient`, default style. */
  rubberBand: 0.55,
  /** Least raw 2-D release speed that decelerates (`|v|^2 < 0.0625` stops), units/ms. */
  minimumFling: 0.25,
  /** The projection's velocity floor, units/ms; the replica ends a deceleration under it. */
  velocityFloor: 0.01,
  /** A bounce rests within this of its edge (pixel-snapped settle). */
  settle: 0.5,
  /** A finger still for longer than this before lifting releases at rest (AOSP). */
  stoppedAfterMs: 40,
  /** A release at or above this speed counts toward repeated-flick acceleration. */
  fastScrollSpeed: 0.6,
  /**
   * How long a touch inside a scroll view waits before its content sees it
   * (`delaysContentTouches`), in ms: provisional, the length is undocumented.
   */
  pressDelayMs: 150,
});

/** @type {Record<string, Provenance>} */
export const components = Object.freeze({
  drag: {
    grade: 'decoded',
    cite: [
      {
        source: DECODE,
        at: '§3 _updatePanGesture',
        note: 'offset = dragStartOffset - translation, then the rubber band',
      },
    ],
  },
  'rubber-band': {
    grade: 'decoded',
    cite: [
      {
        source: DECODE,
        at: '§1 __UIScrollViewRubberBandOffsetWithoutDecorationForOffset, __UIScrollViewRubberBandCoefficient',
        note: '(1 - 1/(x c/d + 1)) d, c = 0.55, d = the bounds dimension',
      },
      {
        source: "Grant Paul's published rubber-band formula (2013)",
        note: 'the same form, since validated against the disassembly',
      },
    ],
  },
  deceleration: {
    grade: 'decoded',
    cite: [
      {
        source: DECODE,
        at: '§2(A) _getBouncingDecelerationOffset',
        note: 'dx = v rate (1 - rate^dt)/(1 - rate), v *= rate^dt, per ms',
      },
      {
        source: HEADER,
        at: 'UIScrollViewDecelerationRateNormal',
        note: '0.998 (primary raw value; its per-ms meaning is the decode)',
      },
    ],
  },
  handoff: {
    grade: 'decoded',
    cite: [
      {
        source: DECODE,
        at: '§2 decel hand-off, _endPanNormal',
        note: 'the first integration step at release is exactly one display frame (1/maxFPS), taken synchronously',
      },
    ],
  },
  'velocity-floor': {
    grade: 'decoded',
    cite: [
      {
        source: REPLICA,
        at: 'ScrollPhysics/Deceleration.swift settleIfNeeded, velocityFloor = 0.01',
        note: 'in bounds, a deceleration is settled once |v| < 0.01 units/ms; the decode (§2 validation) reports this replica landing flicks within 1 px of a real UIScrollView',
      },
      {
        source: DECODE,
        at: '§2 SETTLE test; §5 _scrollViewWillEndDraggingWithDeceleration:',
        note: 'the decode gives 0.01 as the projection floor and leaves the settle test\'s "velocity negligible" unnumbered: the stop is the replica\'s, validated by landing',
      },
    ],
  },
  'minimum-fling': {
    grade: 'decoded',
    cite: [
      {
        source: DECODE,
        at: '§4 _endPanNormal: threshold tiers',
        note: '|v|^2 < 0.0625 on the raw latest sample: no deceleration',
      },
    ],
  },
  bounce: {
    grade: 'decoded',
    cite: [
      {
        source: DECODE,
        at: '§2(B) _getBouncingDecelerationOffset spring',
        note: 'overshoot *= 0.99^dt with the carried velocity term; settles within 0.5 px',
      },
    ],
  },
  cancel: {
    grade: 'decoded',
    cite: [
      {
        source: DECODE,
        at: '§3 handlePan: Ended/Cancelled -> _endPanNormal:',
        note: 'a cancelled pan is released like an ended one',
      },
    ],
  },
  'stopped-pointer': {
    grade: 'primary',
    cite: [
      {
        source: 'AOSP frameworks/native libs/input/VelocityTracker.cpp',
        at: 'ASSUME_POINTER_STOPPED_TIME = 40ms',
        note: 'a finger still for longer releases at 0; the UIKit rule awaits a trace',
      },
    ],
  },
  catch: {
    grade: 'primary',
    cite: [
      {
        source: 'AOSP frameworks/base core/java/android/widget/ScrollView.java',
        at: 'onTouchEvent ACTION_DOWN',
        note: '"If being flinged and user touches, stop the fling": abortAnimation() ends the scroller and computeScroll() moves the view no more, so the content stays where the last frame drew it',
      },
      {
        source: DECODE,
        at: '§4 _beginTrackingWithEvent:',
        note: 'touch-down begins tracking; the stop itself is not in the decode, the UIKit frame awaits a trace',
      },
    ],
  },
  'catch-out-of-bounds': {
    grade: 'provisional',
    cite: [
      {
        source: DECODE,
        at: '§3 startOffset',
        note: 'the decode takes the drag from the raw offset; whether a caught bounce jumps is undecoded: modelled without a jump, awaiting a trace',
      },
    ],
  },
  'snap-target': {
    grade: 'decoded',
    cite: [
      {
        source: DECODE,
        at: '§5 paging snap',
        note: 'target = round(projected / stride) * stride, clamped to the bounds; projected = (|v| - 0.01)/|ln rate|',
      },
    ],
  },
  'snap-curve': {
    grade: 'provisional',
    cite: [
      {
        source: DECODE,
        at: 'open question: _getPagingDecelerationOffset',
        note: 'how UIKit flies to a changed target is undecoded: an exponential that lands on it, awaiting a trace',
      },
    ],
  },
  'axis-lock': {
    grade: 'primary',
    cite: [
      {
        source:
          'AOSP frameworks/base core/java/android/view/ViewConfiguration.java',
        at: 'TOUCH_SLOP = 8 (RecyclerView.onInterceptTouchEvent: the axis that passes the slop)',
        note: 'a vertical-dominant drag never moves a horizontal rail',
      },
      {
        source: DECODE,
        at: '§7 UIScrollViewPanGestureRecognizer directional lock 20/70 degrees',
        note: 'decoded; agrees for a drag within 20 degrees of an axis',
      },
    ],
  },
  'pan-hysteresis': {
    grade: 'provisional',
    cite: [
      {
        source: DECODE,
        at: 'open question: UIPanGestureRecognizer hysteresis',
        note: 'whether UIScrollView keeps the touched point under the finger once its pan begins, or lags it by the hysteresis as AOSP ScrollView does (it subtracts TOUCH_SLOP), is undecoded: modelled without a lag, awaiting a trace',
      },
    ],
  },
  'press-delay': {
    grade: 'provisional',
    cite: [
      {
        source: 'UIKit documentation, UIScrollView (Overview)',
        at: 'delaysContentTouches',
        note: '"it temporarily intercepts a touch-down event by starting a timer": the behaviour is documented, its length is not; 150 ms awaits a trace',
      },
    ],
  },
  'page-stride': {
    grade: 'primary',
    cite: [
      {
        source: PAGING_DOC,
        at: 'isPagingEnabled',
        note: '"the scroll view stops on multiples of the scroll view\'s bounds when the user scrolls": a page is one viewport long',
      },
    ],
  },
  'page-target': {
    grade: 'primary',
    cite: [
      {
        source: 'WWDC 2018 session 803 "Designing Fluid Interfaces"',
        at: 'project(initialVelocity:decelerationRate:)',
        note: 'a release that ends on one of several targets goes to the target nearest its projection at the normal deceleration rate: the page nearest the projected end',
      },
      {
        source: DECODE,
        at: '§5 paging snap',
        note: 'target = round(projected / stride) * stride, clamped to the bounds',
      },
    ],
  },
  'page-limit': {
    grade: 'provisional',
    cite: [
      {
        source: DECODE,
        at: 'open question: _getPagingDecelerationOffset',
        note: "a release moves at most one page from the page the touch went down on: what iOS users see, neither documented nor in the decode's target, awaiting a trace",
      },
    ],
  },
  'page-curve': {
    grade: 'provisional',
    cite: [
      {
        source: DECODE,
        at: 'open question: _getPagingDecelerationOffset',
        note: 'how UIKit flies to a page is undecoded: the snap curve (an exponential that lands on the page), awaiting a trace',
      },
    ],
  },
  'fast-scroll': {
    grade: 'provisional',
    cite: [
      {
        source: DECODE,
        at: '§4 repeated-flick acceleration (_fastScrollMultiplier)',
        note: 'decoded but not modelled here (scroll-physics-14): a script that reaches it does not gate',
      },
    ],
  },
});

/** @type {ReferenceModel & Record<string, unknown>} */
export const model = Object.freeze({
  id: 'uikit-scroll',
  title: 'UIScrollView (bounces on): drag, rubber band, deceleration, bounce',
  provenance: /** @type {Provenance} */ ({
    grade: 'decoded',
    cite: [
      {
        source: DECODE,
        at: '_getBouncingDecelerationOffset, _endPanNormal:, _updatePanGesture',
        note: 'the integrator, release and drag paths',
      },
      {
        source: HEADER,
        at: 'UIScrollViewDecelerationRateNormal / Fast',
        note: '0.998 / 0.99',
      },
      {
        source: 'WWDC 2018 session 803 "Designing Fluid Interfaces"',
        at: 'project(initialVelocity:decelerationRate:)',
        note: 'the projection',
      },
    ],
  }),
  constants,
  components,
  referenceFor,
});

/**
 * UIScrollView with `bounces = false`: the same deceleration, clamped at the
 * edges instead of bouncing. `_getStandardDecelerationOffset` is undecoded,
 * so this model is provisional: it reports and never fails a test.
 * @type {ReferenceModel & Record<string, unknown>}
 */
export const noBounceModel = Object.freeze({
  id: 'uikit-scroll-nobounce',
  title: 'UIScrollView (bounces off): deceleration clamped at the edges',
  provenance: /** @type {Provenance} */ ({
    grade: 'provisional',
    cite: [
      {
        source: DECODE,
        at: 'open question: _getStandardDecelerationOffset',
        note: 'expected: free deceleration with a hard clamp; awaiting decode or trace',
      },
    ],
  }),
  constants,
  components: Object.freeze({
    ...components,
    clamp: /** @type {Provenance} */ ({
      grade: 'provisional',
      cite: [
        {
          source: DECODE,
          at: '§6 _clampScrollOffsetToBounds:',
          note: 'the drag clamps (decoded); the deceleration clamp is the undecoded _getStandardDecelerationOffset',
        },
      ],
    }),
  }),
  referenceFor: (/** @type {any} */ trace, /** @type {any} */ o) =>
    referenceFor(trace, { ...o, bounces: false }),
});

// ---- The physics ---------------------------------------------------------

/** `rate / (1 - rate)`: how far a unit of velocity carries under the integrator. */
const carry = (/** @type {number} */ rate) => rate / (1 - rate);

/**
 * The integrator's free deceleration over `ms` from velocity `v`: the sum of
 * its steps, `v rate (1 - rate^ms) / (1 - rate)`, the same for any frame
 * split (decode §2(A)). Returns the distance travelled and the velocity left.
 * @param {number} v units/ms
 * @param {number} ms
 * @param {number} [rate]
 */
export function decelerate(v, ms, rate = constants.decelerationRate) {
  const decay = Math.pow(rate, ms);
  return { distance: v * carry(rate) * (1 - decay), velocity: v * decay };
}

/**
 * WWDC 2018's projection: where a release at `velocity` (units per second)
 * comes to rest, `(v / 1000) * rate / (1 - rate)`.
 * @param {number} velocity units/s
 * @param {number} [rate]
 */
export function projection(velocity, rate = constants.decelerationRate) {
  return ((velocity / 1000) * rate) / (1 - rate);
}

/**
 * UIKit's own projection, the target `scrollViewWillEndDragging` reports:
 * `sign(v) (|v| - 0.01) / |ln rate|` (decode §5), 0 under the floor.
 * @param {number} v units/ms
 * @param {number} [rate]
 */
export function projectedDistance(v, rate = constants.decelerationRate) {
  const speed = Math.abs(v) - constants.velocityFloor;
  return speed > 0 ? (Math.sign(v) * speed) / Math.abs(Math.log(rate)) : 0;
}

/**
 * The rubber band: the visible stretch for `x` units dragged past an edge of
 * a viewport `d` long, `(1 - 1 / (x c / d + 1)) d` (decode §1).
 * @param {number} x
 * @param {number} d
 * @param {number} [c]
 */
export function rubberBand(x, d, c = constants.rubberBand) {
  if (Math.abs(d) < 2.2e-16) return x;
  return Math.sign(x) * (1 - 1 / ((Math.abs(x) * c) / d + 1)) * d;
}

/**
 * The inverse of {@link rubberBand}: the dragged distance whose stretch is `f`.
 * @param {number} f
 * @param {number} d
 * @param {number} [c]
 */
export function unrubberBand(f, d, c = constants.rubberBand) {
  const a = Math.min(Math.abs(f), d * (1 - 1e-9));
  return (Math.sign(f) * (d / c) * a) / (d - a);
}

/**
 * The offset the drag shows for a raw `offset` (decode §1's 1-D wrapper).
 * @param {number} offset @param {number} min @param {number} max @param {number} range
 */
export function rubberBandOffset(offset, min, max, range) {
  const top = Math.max(max, min);
  if (offset > top) return top + rubberBand(offset - top, range);
  if (offset < min) return min + rubberBand(offset - min, range);
  return offset;
}

/**
 * The bounce: an overshoot `over` past an edge, moving at `v`, `s` ms later.
 * The decode's step, `over = 0.99^dt over + v rate 0.99^dt (1 - rate^dt) /
 * (1 - rate)` and `v *= rate^dt 0.99^dt`, composes to
 * `0.99^s (over + v rate (1 - rate^s) / (1 - rate))` for any frame split.
 * @param {number} over @param {number} v @param {number} s
 * @param {number} [rate]
 */
export function bounce(over, v, s, rate = constants.decelerationRate) {
  const spring = Math.pow(constants.bounceRate, s);
  return {
    over: spring * (over + v * carry(rate) * (1 - Math.pow(rate, s))),
    velocity: v * Math.pow(rate * constants.bounceRate, s),
  };
}

// ---- A flight: what the content does after a release ---------------------

/**
 * @typedef {{ t0: number, t1: number, at: (t: number) => number }} Phase
 * @typedef {{
 *   phases: Phase[],
 *   rest: number,
 *   restAt: number,
 *   used: Set<string>,
 * }} Flight
 */

/**
 * What the content does from `x` with velocity `v` (units/ms) on the
 * integrator's clock `tau` (0 at the start of the hand-off frame).
 * @param {number} x @param {number} v @param {number} min @param {number} max
 * @param {{ bounces: boolean, rate: number }} o
 * @returns {{ phases: Phase[], rest: number, restAt: number, used: Set<string> }}
 */
function integrate(x, v, min, max, o) {
  const rate = o.rate;
  const lnRate = Math.log(rate);
  const lnBounce = Math.log(constants.bounceRate);
  const floor = constants.velocityFloor;
  /** @type {Phase[]} */
  const phases = [];
  /** @type {Set<string>} */
  const used = new Set();
  let tau = 0;
  const out = (/** @type {number} */ p) => p < min - 1e-9 || p > max + 1e-9;
  for (let leg = 0; leg < 16; leg++) {
    if (!out(x)) {
      if (Math.abs(v) <= floor) return { phases, rest: x, restAt: tau, used };
      used.add('deceleration');
      used.add('velocity-floor');
      const toFloor = Math.log(floor / Math.abs(v)) / lnRate;
      const end = x + decelerate(v, toFloor, rate).distance;
      const x0 = x;
      const v0 = v;
      const t0 = tau;
      const at = (/** @type {number} */ t) =>
        x0 + decelerate(v0, t - t0, rate).distance;
      if (!out(end)) {
        phases.push({ t0, t1: tau + toFloor, at });
        return { phases, rest: end, restAt: tau + toFloor, used };
      }
      // The content reaches an edge first: decelerate to it, then the bounce
      // takes the speed it has there.
      const edge = end < min ? min : max;
      const toEdge = Math.log(1 - (edge - x) / (v * carry(rate))) / lnRate;
      phases.push({ t0, t1: tau + toEdge, at });
      tau += toEdge;
      x = edge;
      v = decelerate(v, toEdge, rate).velocity;
      if (!o.bounces) {
        used.add('clamp');
        return { phases, rest: edge, restAt: tau, used };
      }
      // Moving out at the edge: fall through to the bounce with no overshoot.
    }
    if (!o.bounces) {
      // Without a bounce the content never leaves the bounds.
      used.add('clamp');
      const clamped = Math.min(max, Math.max(min, x));
      return { phases, rest: clamped, restAt: tau, used };
    }
    used.add('bounce');
    const edge = x < min ? min : x > max ? max : v < 0 ? min : max;
    const over = x - edge;
    const v0 = v;
    const t0 = tau;
    const k = v0 * carry(rate);
    const at = (/** @type {number} */ t) =>
      edge + bounce(over, v0, t - t0, rate).over;
    // Moving in fast enough, the bounce carries the content back across its
    // edge: from there it decelerates in bounds (the integrator picks its
    // regime by where the content is).
    const cross = k !== 0 ? 1 + over / k : -1;
    if (
      over !== 0 &&
      Math.sign(k) === -Math.sign(over) &&
      cross > 0 &&
      cross < 1
    ) {
      const s = Math.log(cross) / lnRate;
      phases.push({ t0, t1: tau + s, at });
      tau += s;
      x = edge;
      v = bounce(over, v0, s, rate).velocity;
      continue;
    }
    // Otherwise it peaks (if it still moves out) and returns to rest within
    // the settle distance of the edge.
    const turn = (lnBounce * (over + k)) / (k * (lnBounce + lnRate));
    const peak = k !== 0 && turn > 0 && turn < 1 ? Math.log(turn) / lnRate : 0;
    const left = (/** @type {number} */ s) =>
      Math.abs(bounce(over, v0, s, rate).over);
    let lo = peak;
    let hi = Math.max(peak, 1);
    while (left(hi) > constants.settle) hi *= 2;
    if (left(lo) <= constants.settle) hi = lo;
    while (hi - lo > 1e-6) {
      const mid = (lo + hi) / 2;
      if (left(mid) <= constants.settle) hi = mid;
      else lo = mid;
    }
    phases.push({ t0, t1: tau + hi, at });
    return { phases, rest: edge, restAt: tau + hi, used };
  }
  throw new Error('uikit-scroll: a flight did not come to rest in 16 legs');
}

/**
 * A snap release (provisional curve): toward the slot nearest UIKit's
 * projected target.
 * @param {number} x @param {number} v @param {number} min @param {number} max @param {number} slot
 */
function snapFlight(x, v, min, max, slot) {
  const projected = x + projectedDistance(v);
  const target = Math.min(
    max,
    Math.max(min, Math.round(projected / slot) * slot),
  );
  return glide(x, v, target, new Set(['snap-target', 'snap-curve']));
}

/**
 * A paging release: toward the page nearest the projected end, at most one
 * page from `from`, the page the touch went down on (provisional limit),
 * on the snap curve (provisional).
 * @param {number} x @param {number} v @param {number} min @param {number} max
 * @param {number} stride @param {number} from
 */
function pageFlight(x, v, min, max, stride, from) {
  const used = new Set(['page-stride', 'page-target', 'page-curve']);
  const nearest = Math.round((x + projectedDistance(v)) / stride);
  const page = Math.min(from + 1, Math.max(from - 1, nearest));
  if (page !== nearest) used.add('page-limit');
  return glide(x, v, Math.min(max, Math.max(min, page * stride)), used);
}

/**
 * The flight to a snap target or a page: an exponential that lands on it
 * (provisional); from rest, or a target behind the release, a glide at the
 * fast rate.
 * @param {number} x @param {number} v @param {number} target @param {Set<string>} used
 */
function glide(x, v, target, used) {
  const distance = target - x;
  const flies =
    Math.abs(v) >= constants.minimumFling &&
    Math.sign(distance) === Math.sign(v);
  // Distance left is multiplied by `rate` each ms; with velocity v the rate
  // that lands exactly on the target is d / (d + v) per ms.
  const rate = flies
    ? Math.abs(distance) / (Math.abs(distance) + Math.abs(v))
    : constants.fastDecelerationRate;
  const at = (/** @type {number} */ t) => target - distance * Math.pow(rate, t);
  const restAt =
    Math.abs(distance) <= constants.settle
      ? 0
      : Math.log(constants.settle / Math.abs(distance)) / Math.log(rate);
  return { phases: [{ t0: 0, t1: restAt, at }], rest: target, restAt, used };
}

// ---- A whole script --------------------------------------------------------

/**
 * @typedef {{
 *   model: string,
 *   valueAt: (t: number) => number,
 *   rest: number,
 *   restAt: number,
 *   components: string[],
 *   gated: boolean,
 *   events: [number, string][],
 * }} ScrollReference
 */

/**
 * What a UIScrollView does with `script`: the content offset at any time on
 * the script's clock. `frames` are the display frames the input arrives on
 * (null: each sample arrives at its event time), `hz` the display's maximum
 * rate (the hand-off frame). `arrivals` gives the time each sample reached
 * the app instead (harness B records them), one per sample. `slop` > 0: a
 * touch's drag starts at its first sample farther than that from where it
 * went down, and moves the content from there (the recognizer's
 * hysteresis, as the implementation applied it: an input condition, like
 * the arrivals); a touch that never leaves it is a tap. `paging` (or the
 * script's `layout.paging`): releases go to a page one viewport long.
 * @param {GestureScript} s
 * @param {{
 *   content?: number, viewport?: number, start?: number, snap?: number,
 *   frames?: number[] | null, hz?: number, bounces?: boolean, rate?: number,
 *   arrivals?: number[], slop?: number, paging?: boolean,
 * }} [o]
 * @returns {ScrollReference}
 */
export function simulate(s, o = {}) {
  const content = o.content ?? s.layout.content;
  const viewport = o.viewport ?? s.layout.viewport;
  const start = o.start ?? s.layout.start;
  const slot = o.snap ?? s.layout.snap ?? 0;
  const paging = o.paging ?? s.layout.paging ?? false;
  const bounces = o.bounces ?? true;
  const rate = o.rate ?? constants.decelerationRate;
  const hz = o.hz ?? 60;
  const frame = 1000 / hz;
  const min = 0;
  const max = Math.max(0, content - viewport);
  if (o.arrivals !== undefined && o.arrivals.length !== s.samples.length)
    throw new Error(
      `uikit-scroll: ${o.arrivals.length} arrivals for the ${s.samples.length} samples of ${s.id}`,
    );
  const when = o.arrivals ?? arrivals(s, o.frames ?? null);
  /** @type {Set<string>} */
  const used = new Set();
  /** @type {[number, string][]} */
  const events = [];

  // The timeline, in arrival order: values the drag sets, and flights after
  // releases. The value at t comes from the last segment that began by t.
  /**
   * @typedef {{ t: number, value: number }
   *   | { t: number, flight: ReturnType<typeof integrate>, shift: number }} Segment
   */
  /** @type {Segment[]} */
  const timeline = [{ t: -Infinity, value: start }];
  /** What a frame at `t` draws: all that arrived by it. @param {number} t */
  const segmentAt = (t) => {
    let found = /** @type {Segment} */ (timeline[0]);
    for (const segment of timeline)
      if (segment.t <= t + TRACE_TIME) found = segment;
    return found;
  };
  /** @param {number} t */
  const valueAt = (t) => {
    const segment = segmentAt(t);
    if ('value' in segment) return segment.value;
    const tau = t - segment.shift;
    const phase = segment.flight.phases.find((p) => tau >= p.t0 && tau < p.t1);
    return phase !== undefined ? phase.at(tau) : segment.flight.rest;
  };
  /** A flight is under way at `t`. @param {number} t */
  const movingAt = (t) => {
    const segment = segmentAt(t);
    return 'flight' in segment && t - segment.shift < segment.flight.restAt;
  };
  /**
   * The frame on screen when input arrives at `t`: input is handled before
   * the frame at `t` draws, so the previous frame (one period back when the
   * frames are unknown).
   * @param {number} t
   */
  const shownAt = (t) => {
    if (o.frames == null) return t - frame;
    let shown = -Infinity;
    for (const f of o.frames) {
      if (f >= t - 1e-6) break;
      shown = f;
    }
    return shown;
  };

  const slop = o.slop ?? 0;
  let anchorOffset = start;
  let anchorPos = 0;
  let lastMoveAt = -Infinity;
  let moved = false;
  // The touch's drag has begun (it left the slop); where it went down.
  let dragging = false;
  let downPos = 0;
  let downCross = 0;
  // The page the content showed when the touch went down (paging).
  let downPage = 0;
  // Fast releases caught in flight in a row (decode §4, repeated flicks).
  let streak = 0;
  /** @param {number} pos */
  const dragged = (pos) => {
    const raw = anchorOffset - (pos - anchorPos);
    if (!bounces) {
      used.add('clamp');
      return Math.min(max, Math.max(min, raw));
    }
    const shown = rubberBandOffset(raw, min, max, viewport);
    if (shown !== raw) used.add('rubber-band');
    return shown;
  };

  s.samples.forEach((x, i) => {
    const t = /** @type {number} */ (when[i]);
    if (x.phase === 'down') {
      events.push([t, 'down']);
      // A touch-down stops the content where it is drawn: on the frame the
      // screen shows when the touch arrives. A flight no frame has drawn yet
      // (released and caught between two frames) is stopped where the finger
      // left the content: its first step is the next frame's.
      const shown = shownAt(t);
      const flown = /** @type {Segment} */ (timeline[timeline.length - 1]);
      const undrawn = 'flight' in flown && shown + TRACE_TIME < flown.t;
      const caught = undrawn || movingAt(shown);
      const value = undrawn
        ? /** @type {{ value: number }} */ (timeline[timeline.length - 2]).value
        : valueAt(caught ? shown : t);
      if (caught) {
        const edge = value < min ? min : value > max ? max : undefined;
        used.add(edge === undefined ? 'catch' : 'catch-out-of-bounds');
        // The repeated-flick multiplier grows from the fourth caught flick.
        if (streak >= 3) used.add('fast-scroll');
        // Past an edge, the drag goes on from the raw offset whose rubber
        // band is where the content is (provisional: no jump).
        anchorOffset =
          edge === undefined
            ? value
            : edge + unrubberBand(value - edge, viewport);
      } else {
        streak = 0;
        anchorOffset = value;
      }
      timeline.push({ t, value });
      downPage = Math.round(value / viewport);
      anchorPos = x.pos;
      lastMoveAt = x.t;
      moved = false;
      dragging = slop <= 0;
      downPos = x.pos;
      downCross = x.cross ?? 0;
      return;
    }
    if (x.phase === 'move') {
      if (!dragging) {
        if (Math.hypot(x.pos - downPos, (x.cross ?? 0) - downCross) <= slop)
          return;
        // The drag starts here: the content moves from this sample on.
        dragging = true;
        anchorPos = x.pos;
      }
      used.add('drag');
      timeline.push({ t, value: dragged(x.pos) });
      lastMoveAt = x.t;
      moved = true;
      return;
    }
    // A release: up, or cancel, which UIKit releases the same way (decode §3).
    events.push([t, x.phase === 'cancel' ? 'cancel' : 'release']);
    if (x.phase === 'cancel') used.add('cancel');
    // A touch that never left the slop is a tap: the content stays.
    const tap = !dragging;
    const value = dragged(tap ? anchorPos : x.pos);
    timeline.push({ t, value });
    // The content moves against the finger.
    let v = tap ? 0 : -(x.v ?? 0);
    if (moved && v === 0 && x.t - lastMoveAt > constants.stoppedAfterMs)
      used.add('stopped-pointer');
    if (v !== 0) used.add('minimum-fling');
    if (Math.abs(v) < constants.minimumFling) v = 0;
    streak = Math.abs(v) >= constants.fastScrollSpeed ? streak + 1 : 0;
    const outside = value < min || value > max;
    if (!outside && v === 0 && slot === 0 && !paging) return;
    const flight =
      outside || (slot === 0 && !paging)
        ? integrate(value, v, min, max, { bounces, rate })
        : paging
          ? pageFlight(value, v, min, max, viewport, downPage)
          : snapFlight(value, v, min, max, slot);
    for (const id of flight.used) used.add(id);
    // The hand-off: at release the integrator steps one display frame at once.
    used.add('handoff');
    timeline.push({ t, flight, shift: t - frame });
  });

  const final = /** @type {Segment} */ (timeline[timeline.length - 1]);
  const restAt =
    'flight' in final ? final.shift + final.flight.restAt : final.t;
  const rest = 'flight' in final ? final.flight.rest : final.value;
  const componentIds = [...used].sort();
  const owner = bounces ? model : noBounceModel;
  return {
    model: owner.id,
    valueAt,
    rest,
    restAt,
    components: componentIds,
    // A provisional model never gates, whatever its components.
    gated: gates(owner.provenance.grade) && isGated(owner, componentIds),
    events,
  };
}

/**
 * The reference for an implementation trace of a gesture script
 * (`compare.mjs --model uikit-scroll`): the trace names its `script`; its
 * `meta` gives the display rate (`hz`, `drops`), the harness and the layout,
 * which `layout` overrides. Harness `'A'` arrives input on the frames of
 * `hz` and `drops`. Harness `'B'` (real input, traces/touch.ts) gives the
 * frames the browser drew (the trace's own sample times) and
 * `meta.arrivals`, the time each script sample reached the scene, so the
 * model answers the input the browser delivered, when it delivered it. Its
 * `meta.slop` is the scene recognizer's: each drag starts where the scene's
 * did (`simulate`'s `slop`). `followFromDown` instead takes each drag from
 * where the finger went down, as if UIKit's content kept the touched point
 * under the finger: that judges the hysteresis, which is undecoded, so it
 * reports only (component `pan-hysteresis`). A trace of the cross axis
 * (`meta.track === 'cross'`) is compared with 0: the axis lock.
 * @param {import('../traces/format.mjs').Trace} trace
 * @param {{
 *   layout?: { content?: number, viewport?: number, start?: number },
 *   bounces?: boolean, followFromDown?: boolean,
 * }} [o]
 * @returns {ScrollReference}
 */
export function referenceFor(trace, o = {}) {
  if (typeof trace.script !== 'string')
    throw new Error('uikit-scroll: the trace names no script');
  const s = scriptById(trace.script);
  const meta = /** @type {Record<string, any>} */ (trace.meta ?? {});
  const owner = o.bounces === false ? noBounceModel : model;
  if (meta.track === 'cross') {
    const used = ['axis-lock'];
    return {
      model: owner.id,
      valueAt: () => 0,
      rest: 0,
      restAt: 0,
      components: used,
      gated: gates(owner.provenance.grade) && isGated(owner, used),
      events: [],
    };
  }
  const hz = typeof meta.hz === 'number' ? meta.hz : 60;
  const lastT =
    trace.samples.length > 0
      ? /** @type {[number, number]} */ (
          trace.samples[trace.samples.length - 1]
        )[0]
      : 0;
  const real = meta.harness === 'B';
  const frames =
    meta.harness === 'A'
      ? frameTimes(
          { hz, drops: /** @type {Drops | null} */ (meta.drops ?? null) },
          Math.max(lastT, s.samples[s.samples.length - 1]?.t ?? 0) + 1000,
        )
      : real
        ? trace.samples.map(([t]) => t)
        : null;
  /** @type {number[] | undefined} */
  let arrived;
  if (real) {
    const a = meta.arrivals;
    if (
      !Array.isArray(a) ||
      !a.every((x) => typeof x === 'number' && Number.isFinite(x))
    )
      throw new Error(
        `uikit-scroll: harness B trace ${trace.id} has no meta.arrivals (one time per script sample)`,
      );
    arrived = a;
  }
  const slop = typeof meta.slop === 'number' ? meta.slop : 0;
  const reference = simulate(s, {
    content: o.layout?.content ?? meta.content,
    viewport: o.layout?.viewport ?? meta.viewport,
    start: o.layout?.start ?? meta.start,
    snap: meta.snap,
    frames,
    hz,
    bounces: o.bounces,
    arrivals: arrived,
    slop: o.followFromDown ? 0 : slop,
  });
  if (!o.followFromDown || slop <= 0) return reference;
  const components = [...reference.components, 'pan-hysteresis'].sort();
  return {
    ...reference,
    components,
    gated: gates(owner.provenance.grade) && isGated(owner, components),
  };
}
