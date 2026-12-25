/**
 * A navigation stack's push, pop and interactive edge swipe back
 * (UINavigationController) as a reference model: where the top screen and
 * the one under it are during a transition, and whether a released edge
 * swipe pops. Written from the sources below, never from the implementation.
 *
 * Units: points and milliseconds; `x` is a screen's horizontal offset from
 * its resting place in a left-to-right layout (the top screen enters from
 * the right, so it sits at `width` before a push and after a pop).
 * Velocities are in units/ms, positive to the right.
 *
 * Sources:
 * - UIKit documentation, `UINavigationController` and
 *   `interactivePopGestureRecognizer` (primary): a swipe from the leading
 *   edge pops the topmost view controller.
 * - WWDC 2018 session 803 "Designing Fluid Interfaces": a gesture follows
 *   the finger 1:1, and its release is judged by where it projects.
 *   Applied to the edge swipe (the commit at half the width) it is
 *   unconfirmed (provisional).
 * - The transition's geometry (the screen under it moving a third of its
 *   width) and curve are undocumented: provisional, awaiting a trace.
 */
import { isGated } from './provenance.mjs';
import { oscillate, physics } from './springs.mjs';
import { projection } from './uikit-scroll.mjs';

/** @typedef {import('./provenance.mjs').Provenance} Provenance */
/** @typedef {import('./provenance.mjs').ReferenceModel} ReferenceModel */

const DOC = 'UIKit documentation, UINavigationController';
const WWDC = 'WWDC 2018 session 803 "Designing Fluid Interfaces"';

export const constants = Object.freeze({
  /** How far the screen under the top one moves, as a fraction of the width (provisional). */
  parallax: 0.3,
  /** A released edge swipe pops when its projected progress passes this (provisional). */
  commitProgress: 0.5,
  /** The projection's rate (`UIScrollViewDecelerationRateNormal`). */
  decelerationRate: 0.998,
  /** The transition's curve, provisional: SwiftUI's `.smooth` (seconds). */
  curve: Object.freeze({ duration: 0.5, bounce: 0 }),
});

/** @type {Record<string, Provenance>} */
export const components = Object.freeze({
  'edge-pop': {
    grade: 'primary',
    cite: [
      {
        source: DOC,
        at: 'interactivePopGestureRecognizer',
        note: '"pop the topmost view controller off the navigation stack when a person swipes horizontally from the leading edge of the screen"',
      },
    ],
  },
  'push-geometry': {
    grade: 'provisional',
    cite: [
      {
        source: DOC,
        at: 'pushViewController(_:animated:)',
        note: 'the pushed screen slides in from the trailing edge while the one under it moves 0.3 of the width the other way: undocumented, awaiting a trace',
      },
    ],
  },
  'transition-curve': {
    grade: 'provisional',
    cite: [
      {
        source: 'springs.mjs, SwiftUI Spring.smooth',
        at: 'Spring.smooth(duration: 0.5, extraBounce: 0)',
        note: "UIKit's push and pop curve is undocumented: a critically damped 0.5 s spring, awaiting a trace",
      },
    ],
  },
  'edge-follow': {
    grade: 'provisional',
    cite: [
      {
        source: WWDC,
        note: 'direct manipulation: the top screen follows the finger 1:1 from the leading edge, clamped to [0, width]; awaiting a trace',
      },
    ],
  },
  'edge-commit': {
    grade: 'provisional',
    cite: [
      {
        source: WWDC,
        at: 'project(initialVelocity:decelerationRate:)',
        note: "a release pops when its projection at UIScrollView's normal rate passes half the width, else it returns: awaiting a trace",
      },
    ],
  },
});

/** @type {ReferenceModel & Record<string, unknown>} */
export const model = Object.freeze({
  id: 'navigation',
  title: 'Navigation stack: push, pop and the edge swipe back',
  provenance: /** @type {Provenance} */ ({
    grade: 'provisional',
    cite: [
      {
        source: DOC,
        at: 'interactivePopGestureRecognizer',
        note: 'that an edge swipe pops is primary; the geometry, curve and commit await a trace',
      },
    ],
  }),
  constants,
  components,
  referenceFor,
});

/**
 * Where the two screens are at `progress` (0 before, 1 after) of a push of a
 * screen `width` wide; a pop runs it backwards (`progress` 1 to 0).
 * @param {number} progress @param {number} width
 */
export function pushFrame(progress, width) {
  return {
    top: (1 - progress) * width,
    under: -constants.parallax * progress * width,
  };
}

/**
 * A transition's progress `ms` in, from `from` to `to` (0 or 1), carrying
 * `velocity` in progress per ms (the curve, provisional).
 * @param {number} from @param {number} to @param {number} ms @param {number} [velocity]
 */
export function progressAt(from, to, ms, velocity = 0) {
  if (ms <= 0) return from;
  return oscillate(
    physics(constants.curve),
    { from, to, velocity: velocity * 1000 },
    ms / 1000,
  ).value;
}

/**
 * Whether an edge swipe released with the top screen at `x` (its offset from
 * rest), moving at `velocity` (units/ms), pops.
 * @param {{ x: number, velocity: number, width: number }} o
 * @returns {{ pops: boolean, projected: number, target: number }}
 */
export function edgeRelease(o) {
  const x = Math.min(o.width, Math.max(0, o.x));
  const projected =
    x + projection(o.velocity * 1000, constants.decelerationRate);
  const pops = projected / o.width > constants.commitProgress;
  return { pops, projected, target: pops ? o.width : 0 };
}

/**
 * The reference for a recorded transition, the top screen's `x` over time
 * from its start (anchor `start`). `meta.transition` is `'push'`, `'pop'` or
 * `'edge-release'`; `meta.width` the screen's width; for an edge release
 * `meta.x` and `meta.velocity` (units/ms) at the release. `meta.layer`
 * `'under'` follows the screen under the top one instead. Provisional: it
 * reports.
 * @param {import('../traces/format.mjs').Trace} trace
 */
export function referenceFor(trace) {
  const meta = /** @type {Record<string, any>} */ (trace.meta ?? {});
  const width = meta.width;
  if (typeof width !== 'number' || !(width > 0))
    throw new Error('navigation: the trace needs meta.width');
  const under = meta.layer === 'under';
  /** @type {Set<string>} */
  const used = new Set(['push-geometry', 'transition-curve']);
  /** @type {(t: number) => number} */
  let progress;
  let rest;
  if (meta.transition === 'push' || meta.transition === 'pop') {
    const [from, to] = meta.transition === 'push' ? [0, 1] : [1, 0];
    progress = (t) => progressAt(from, to, t);
    rest = to;
  } else if (meta.transition === 'edge-release') {
    if (typeof meta.x !== 'number' || typeof meta.velocity !== 'number')
      throw new Error(
        'navigation: an edge release needs meta.x and meta.velocity',
      );
    for (const id of ['edge-pop', 'edge-follow', 'edge-commit']) used.add(id);
    const release = edgeRelease({ x: meta.x, velocity: meta.velocity, width });
    // The top screen at x is the push's progress 1 - x / width.
    const from = 1 - Math.min(width, Math.max(0, meta.x)) / width;
    const to = release.pops ? 0 : 1;
    progress = (t) => progressAt(from, to, t, -meta.velocity / width);
    rest = to;
  } else
    throw new Error(
      `navigation: meta.transition ${JSON.stringify(meta.transition)} is not push, pop or edge-release`,
    );
  const layer = (/** @type {number} */ p) =>
    under ? pushFrame(p, width).under : pushFrame(p, width).top;
  const components = [...used].sort();
  return {
    model: model.id,
    valueAt: (/** @type {number} */ t) => layer(progress(t)),
    rest: layer(rest),
    restAt: NaN,
    components,
    gated: isGated(model, components),
    events: /** @type {[number, string][]} */ ([[0, 'start']]),
  };
}
