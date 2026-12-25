/**
 * The damped spring as SwiftUI defines it: the analytic oscillator in every
 * regime (under-, critically and over-damped) with an initial velocity, and
 * SwiftUI's `Spring(duration:bounce:)` / `.spring(response:dampingFraction:)`
 * forms mapped to mass, stiffness and damping. The independent end-to-end
 * reference for a recorded spring; motion's `packages/renderer/tests/
 * spring.test.mjs` checks the renderer's solver formula itself.
 *
 * Units are SwiftUI's: seconds, and units per second for velocity.
 *
 * Sources (primary):
 * - SwiftUI.swiftinterface, iOS 17.0 SDK: the inlinable
 *   `springDampingFraction(bounce:)` (`bounce < 0 ? 1 / (bounce + 1) :
 *   1 - bounce`), `springStiffness(response:)` (`(2 pi / response)^2`),
 *   `springDamping(fraction:stiffness:)` (`2 sqrt(stiffness) fraction`),
 *   `Animation.spring(duration:bounce:)` (response = duration), and the
 *   presets `Spring.smooth/snappy/bouncy(duration: 0.5, extraBounce:)` with
 *   bounces 0, 0.15 and 0.3. Read from a public mirror of the SDK
 *   (github.com/xybp888/iOS-SDKs, iPhoneOS17.0.sdk); Apple's text is cited,
 *   not copied.
 * - Apple's SwiftUI documentation, fetched the way scripts/apple-docs.mjs
 *   fetches pages (developer.apple.com/tutorials/data/documentation/swiftui/
 *   spring.json): `Spring(duration: 0.5, bounce: 0.3)` has mass 1.0,
 *   stiffness 157.9 and damping 17.6; `Spring(mass: 1, stiffness: 100,
 *   damping: 10)` has duration 0.63 and bounce 0.5; `bounce` runs from -1
 *   (overdamped) to 1 (undamped).
 * - WWDC 2023 session 10158 "Animate with springs": duration is the
 *   perceptual period, bounce the overshoot.
 */
import { isGated } from './provenance.mjs';

/** @typedef {import('./provenance.mjs').Provenance} Provenance */
/** @typedef {import('./provenance.mjs').ReferenceModel} ReferenceModel */
/**
 * A spring in one of SwiftUI's forms. Times in seconds.
 * @typedef {{ duration?: number, bounce?: number }
 *   | { response: number, dampingFraction?: number }
 *   | { mass?: number, stiffness: number, damping: number }} SpringForm
 */
/** @typedef {{ mass: number, stiffness: number, damping: number }} SpringPhysics */

const INTERFACE = 'SwiftUI.swiftinterface (iOS 17.0 SDK, arm64-apple-ios)';
const DOCS = 'Apple SwiftUI documentation, Spring';

export const constants = Object.freeze({
  /** `Spring(duration:bounce:)` and the presets: a 0.5 s period. */
  duration: 0.5,
  /** `.spring(response:dampingFraction:)` defaults. */
  response: 0.5,
  dampingFraction: 0.825,
  /** `.interactiveSpring(response:dampingFraction:)` defaults. */
  interactive: Object.freeze({ response: 0.15, dampingFraction: 0.86 }),
  /** The presets in the duration-and-bounce form. */
  presets: Object.freeze({
    smooth: Object.freeze({ duration: 0.5, bounce: 0 }),
    snappy: Object.freeze({ duration: 0.5, bounce: 0.15 }),
    bouncy: Object.freeze({ duration: 0.5, bounce: 0.3 }),
  }),
});

/** @type {Record<string, Provenance>} */
export const components = Object.freeze({
  oscillator: {
    grade: 'primary',
    cite: [
      {
        source: DOCS,
        at: 'Spring (mass, stiffness, damping); value(target:initialVelocity:time:)',
        note: 'a mass on a damped spring, solved in closed form',
      },
      {
        source: 'the damped harmonic oscillator m x" + c x\' + k x = 0',
        note: "under-, critically and over-damped solutions with x(0), x'(0)",
      },
    ],
  },
  'duration-bounce': {
    grade: 'primary',
    cite: [
      {
        source: INTERFACE,
        at: 'springDampingFraction(bounce:), springStiffness(response:), springDamping(fraction:stiffness:), Animation.spring(duration:bounce:blendDuration:)',
        note: 'zeta = 1 - bounce, or 1 / (bounce + 1) below 0; stiffness (2 pi / duration)^2; damping 2 sqrt(stiffness) zeta',
      },
      {
        source: DOCS,
        at: 'Spring overview',
        note: '(0.5, 0.3) -> (1.0, 157.9, 17.6); (1, 100, 10) -> (0.63, 0.5)',
      },
      {
        source: DOCS,
        at: 'Spring.bounce',
        note: 'negative values are overdamped, down to -1.0',
      },
    ],
  },
  'response-damping': {
    grade: 'primary',
    cite: [
      {
        source: INTERFACE,
        at: 'springStiffness(response:), springDamping(fraction:stiffness:)',
        note: 'response is the period, dampingFraction is zeta',
      },
    ],
  },
  presets: {
    grade: 'primary',
    cite: [
      {
        source: INTERFACE,
        at: 'Spring.smooth/snappy/bouncy(duration:extraBounce:)',
        note: 'duration 0.5; bounce 0, 0.15 + extraBounce, 0.3 + extraBounce',
      },
    ],
  },
});

/** @type {ReferenceModel & Record<string, unknown>} */
export const model = Object.freeze({
  id: 'springs',
  title:
    "SwiftUI's springs: the analytic oscillator and the duration/bounce forms",
  provenance: /** @type {Provenance} */ ({
    grade: 'primary',
    cite: [
      {
        source: INTERFACE,
        at: 'springDampingFraction(bounce:)',
        note: 'the duration/bounce mapping and the presets',
      },
      { source: DOCS, at: 'Spring', note: 'worked conversions' },
    ],
  }),
  constants,
  components,
  referenceFor,
});

/**
 * SwiftUI's damping fraction for a bounce (`springDampingFraction(bounce:)`).
 * @param {number} bounce
 */
export function dampingFraction(bounce) {
  return bounce < 0 ? 1 / (bounce + 1) : 1 - bounce;
}

/**
 * The physics of a spring in any SwiftUI form: mass 1, stiffness
 * `(2 pi / period)^2`, damping `2 sqrt(stiffness) zeta`.
 * @param {SpringForm} [form]
 * @returns {SpringPhysics}
 */
export function physics(form = {}) {
  const f = /** @type {Record<string, number | undefined>} */ (form);
  if (typeof f.stiffness === 'number' && typeof f.damping === 'number')
    return { mass: f.mass ?? 1, stiffness: f.stiffness, damping: f.damping };
  const response = typeof f.response === 'number';
  const period = /** @type {number} */ (
    response ? f.response : (f.duration ?? constants.duration)
  );
  const zeta = response
    ? (f.dampingFraction ?? constants.dampingFraction)
    : dampingFraction(f.bounce ?? 0);
  const stiffness = period <= 0 ? Infinity : ((2 * Math.PI) / period) ** 2;
  return { mass: 1, stiffness, damping: 2 * Math.sqrt(stiffness) * zeta };
}

/**
 * SwiftUI's duration and bounce for a physical spring: the inverse of
 * {@link physics}.
 * @param {SpringPhysics} p
 */
export function durationAndBounce(p) {
  const omega = Math.sqrt(p.stiffness / p.mass);
  const zeta = p.damping / (2 * Math.sqrt(p.stiffness * p.mass));
  return {
    duration: (2 * Math.PI) / omega,
    bounce: zeta <= 1 ? 1 - zeta : 1 / zeta - 1,
  };
}

/**
 * The motion from `from` toward `to` with an initial velocity (units/s): the
 * position and velocity `t` seconds in.
 * @param {SpringPhysics} p
 * @param {{ from: number, to: number, velocity?: number }} run
 * @param {number} t seconds
 */
export function oscillate(p, run, t) {
  const omega = Math.sqrt(p.stiffness / p.mass);
  const zeta = p.damping / (2 * Math.sqrt(p.stiffness * p.mass));
  const x0 = run.from - run.to;
  const v0 = run.velocity ?? 0;
  let x;
  let v;
  if (Math.abs(zeta - 1) < 1e-9) {
    const e = Math.exp(-omega * t);
    const b = v0 + omega * x0;
    x = e * (x0 + b * t);
    v = e * (b - omega * (x0 + b * t));
  } else if (zeta < 1) {
    const wd = omega * Math.sqrt(1 - zeta * zeta);
    const e = Math.exp(-zeta * omega * t);
    const b = (v0 + zeta * omega * x0) / wd;
    const cos = Math.cos(wd * t);
    const sin = Math.sin(wd * t);
    x = e * (x0 * cos + b * sin);
    v =
      e *
      ((b * wd - zeta * omega * x0) * cos - (x0 * wd + zeta * omega * b) * sin);
  } else {
    const root = omega * Math.sqrt(zeta * zeta - 1);
    const r1 = -zeta * omega + root;
    const r2 = -zeta * omega - root;
    const c1 = (v0 - r2 * x0) / (r1 - r2);
    const c2 = x0 - c1;
    x = c1 * Math.exp(r1 * t) + c2 * Math.exp(r2 * t);
    v = c1 * r1 * Math.exp(r1 * t) + c2 * r2 * Math.exp(r2 * t);
  }
  return { value: run.to + x, velocity: v };
}

/**
 * The components a form uses.
 * @param {SpringForm} form
 * @param {string} [preset]
 * @returns {string[]}
 */
function used(form, preset) {
  const f = /** @type {Record<string, unknown>} */ (form);
  const ids = ['oscillator'];
  if (typeof f.response === 'number') ids.push('response-damping');
  else if (!(typeof f.stiffness === 'number' && typeof f.damping === 'number'))
    ids.push('duration-bounce');
  if (preset !== undefined) ids.push('presets');
  return ids;
}

/**
 * The reference for a recorded spring run (`compare.mjs --model springs`).
 * `meta.spring` is the run's spring as the scene contract takes it (times in
 * ms: `{ duration, bounce }`, `{ response, dampingFraction }` or physics);
 * `meta.from`, `meta.to` and `meta.velocity` (units/s) the run. Sample times
 * are ms from the anchor, the run's start.
 * @param {import('../traces/format.mjs').Trace} trace
 */
export function referenceFor(trace) {
  const meta = /** @type {Record<string, any>} */ (trace.meta ?? {});
  const spec = /** @type {Record<string, number | undefined>} */ (
    meta.spring ?? {}
  );
  if (typeof meta.from !== 'number' || typeof meta.to !== 'number')
    throw new Error('springs: the trace needs meta.from and meta.to');
  /** @type {SpringForm} */
  const form =
    typeof spec.stiffness === 'number' && typeof spec.damping === 'number'
      ? { mass: spec.mass, stiffness: spec.stiffness, damping: spec.damping }
      : typeof spec.response === 'number'
        ? {
            response: spec.response / 1000,
            dampingFraction: spec.dampingFraction,
          }
        : {
            duration: (spec.duration ?? constants.duration * 1000) / 1000,
            bounce: spec.bounce,
          };
  const p = physics(form);
  const run = { from: meta.from, to: meta.to, velocity: meta.velocity ?? 0 };
  const ids = used(
    form,
    typeof meta.preset === 'string' ? meta.preset : undefined,
  );
  return {
    model: model.id,
    valueAt: (/** @type {number} */ t) =>
      t <= 0 ? run.from : oscillate(p, run, t / 1000).value,
    rest: run.to,
    restAt: NaN,
    components: ids,
    gated: isGated(model, ids),
    events: /** @type {[number, string][]} */ ([[0, 'start']]),
  };
}
