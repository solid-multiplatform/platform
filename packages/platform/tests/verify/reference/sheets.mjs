/**
 * A sheet's detents (UISheetPresentationController, SwiftUI
 * `presentationDetents`) as a reference model: the heights a sheet rests at,
 * which one a drag released at some speed goes to, and how it gets there.
 * Written from the sources below, never from the implementation.
 *
 * Units: points and milliseconds. A sheet's height grows up from the bottom
 * of its container; velocities are in units/ms, positive upward.
 *
 * Sources:
 * - Apple Human Interface Guidelines, Sheets (primary): "large is the height
 *   of a fully expanded sheet and medium is about half of the fully expanded
 *   height"; "Support swiping to dismiss a sheet".
 * - UIKit documentation, `UISheetPresentationController.Detent.medium()`
 *   (primary): "approximately half the height of the screen".
 * - WWDC 2018 session 803 "Designing Fluid Interfaces": a release that ends
 *   on one of several targets goes to the one nearest its projection. That a
 *   sheet chooses its detent so is unconfirmed (provisional).
 * - springs.mjs: SwiftUI's `.smooth` spring stands in for the sheet's
 *   undocumented settle curve (provisional).
 */
import { isGated } from './provenance.mjs';
import { oscillate, physics } from './springs.mjs';
import { projection } from './uikit-scroll.mjs';

/** @typedef {import('./provenance.mjs').Provenance} Provenance */
/** @typedef {import('./provenance.mjs').ReferenceModel} ReferenceModel */
/** @typedef {'dismissed' | 'medium' | 'large'} Detent */

const HIG = 'Apple Human Interface Guidelines, Sheets';

export const constants = Object.freeze({
  /** The medium detent's height as a fraction of the large one. */
  mediumFraction: 0.5,
  /** The projection's rate (`UIScrollViewDecelerationRateNormal`), provisional here. */
  decelerationRate: 0.998,
  /** The settle spring, provisional: SwiftUI's `.smooth` (seconds). */
  settle: Object.freeze({ duration: 0.5, bounce: 0 }),
});

/** @type {Record<string, Provenance>} */
export const components = Object.freeze({
  'large-detent': {
    grade: 'primary',
    cite: [
      {
        source: HIG,
        at: 'Platform considerations: iOS, iPadOS (detents)',
        note: '"large is the height of a fully expanded sheet"',
      },
    ],
  },
  'medium-detent': {
    grade: 'primary',
    cite: [
      {
        source: HIG,
        at: 'Platform considerations: iOS, iPadOS (detents)',
        note: '"medium is about half of the fully expanded height"',
      },
      {
        source: 'UIKit documentation, UISheetPresentationController.Detent',
        at: 'medium()',
        note: '"approximately half the height of the screen, and is inactive in compact height"',
      },
    ],
  },
  'detent-choice': {
    grade: 'provisional',
    cite: [
      {
        source: 'WWDC 2018 session 803 "Designing Fluid Interfaces"',
        at: 'project(initialVelocity:decelerationRate:)',
        note: "the release goes to the detent nearest its projection at UIScrollView's normal rate: the talk's rule for a gesture with several targets, unconfirmed for sheets, awaiting a trace",
      },
    ],
  },
  dismiss: {
    grade: 'provisional',
    cite: [
      {
        source: HIG,
        at: 'Platform considerations: iOS, iPadOS ("Support swiping to dismiss a sheet")',
        note: "a swipe down dismisses (primary); that dismissal is a candidate only for a release moving down or at rest is the model's rule, awaiting a trace",
      },
    ],
  },
  'settle-curve': {
    grade: 'provisional',
    cite: [
      {
        source: 'springs.mjs, SwiftUI Spring.smooth',
        at: 'Spring.smooth(duration: 0.5, extraBounce: 0)',
        note: "the sheet's curve to its detent is undocumented: a critically damped 0.5 s spring carrying the release velocity, awaiting a trace",
      },
    ],
  },
});

/** @type {ReferenceModel & Record<string, unknown>} */
export const model = Object.freeze({
  id: 'sheets',
  title: 'Sheet detents: medium and large heights, the release, the settle',
  provenance: /** @type {Provenance} */ ({
    grade: 'provisional',
    cite: [
      {
        source: HIG,
        at: 'Platform considerations: iOS, iPadOS (detents)',
        note: 'the detents are primary; the release and the settle await a trace',
      },
    ],
  }),
  constants,
  components,
  referenceFor,
});

/**
 * The heights the sheet rests at, for a fully expanded height `large`.
 * @param {number} large
 * @returns {Record<Detent, number>}
 */
export function detentHeights(large) {
  return { dismissed: 0, medium: large * constants.mediumFraction, large };
}

/**
 * Where a drag released at `height`, moving at `velocity` (units/ms, up
 * positive), goes: the allowed detent nearest the projected height. The
 * dismissed position is a candidate only for a release moving down or at
 * rest, and only when the sheet is `dismissible`.
 * @param {{
 *   height: number, velocity: number, large: number,
 *   detents?: readonly ('medium' | 'large')[], dismissible?: boolean,
 * }} o
 * @returns {{ detent: Detent, target: number, projected: number, components: string[] }}
 */
export function chooseDetent(o) {
  const heights = detentHeights(o.large);
  const allowed = o.detents ?? ['medium', 'large'];
  /** @type {Detent[]} */
  const candidates = [...allowed];
  const used = new Set(['large-detent', 'detent-choice']);
  if (allowed.includes('medium')) used.add('medium-detent');
  if ((o.dismissible ?? true) && o.velocity <= 0) {
    candidates.push('dismissed');
    used.add('dismiss');
  }
  const projected =
    o.height + projection(o.velocity * 1000, constants.decelerationRate);
  let detent = /** @type {Detent} */ (candidates[0]);
  for (const c of candidates)
    if (
      Math.abs(heights[c] - projected) < Math.abs(heights[detent] - projected)
    )
      detent = c;
  return {
    detent,
    target: heights[detent],
    projected,
    components: [...used].sort(),
  };
}

/**
 * The sheet's height `ms` after a release at `from`, moving at `velocity`
 * (units/ms), on its way to `to` (the settle spring, provisional).
 * @param {number} from @param {number} to @param {number} velocity @param {number} ms
 */
export function settle(from, to, velocity, ms) {
  if (ms <= 0) return from;
  return oscillate(
    physics(constants.settle),
    { from, to, velocity: velocity * 1000 },
    ms / 1000,
  ).value;
}

/**
 * The reference for a recorded sheet release: `meta.large` (the fully
 * expanded height), `meta.height` and `meta.velocity` (units/ms, up
 * positive) at the release, and optionally `meta.detents` and
 * `meta.dismissible`. Sample times are ms from the release (anchor
 * `start`); values are the sheet's height. Provisional: it reports.
 * @param {import('../traces/format.mjs').Trace} trace
 */
export function referenceFor(trace) {
  const meta = /** @type {Record<string, any>} */ (trace.meta ?? {});
  for (const field of ['large', 'height', 'velocity'])
    if (typeof meta[field] !== 'number')
      throw new Error(`sheets: the trace needs meta.${field}`);
  const choice = chooseDetent({
    height: meta.height,
    velocity: meta.velocity,
    large: meta.large,
    detents: meta.detents,
    dismissible: meta.dismissible,
  });
  const components = [...choice.components, 'settle-curve'].sort();
  return {
    model: model.id,
    valueAt: (/** @type {number} */ t) =>
      settle(meta.height, choice.target, meta.velocity, t),
    rest: choice.target,
    restAt: NaN,
    components,
    gated: isGated(model, components),
    events: /** @type {[number, string][]} */ ([[0, 'start']]),
  };
}
