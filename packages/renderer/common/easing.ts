/**
 * The easings of the scene contract, for a backend that has no easing engine
 * of its own: the Roku backend's JavaScript clock and the DOM test backend.
 * WebGL and Canvas keep theirs; the conformance suite holds all four to the
 * same curves.
 */

export type Easing = (progress: number) => number;
/** A CSS cubic-bezier's control points. */
export type BezierPoints = readonly [
  x1: number,
  y1: number,
  x2: number,
  y2: number,
];

/** The named curves, as CSS defines them. */
export const easingCurves: Readonly<Record<string, BezierPoints>> = {
  ease: [0.25, 0.1, 0.25, 1],
  'ease-in': [0.42, 0, 1, 1],
  'ease-out': [0, 0, 0.58, 1],
  'ease-in-out': [0.42, 0, 0.58, 1],
  'ease-in-sine': [0.12, 0, 0.39, 0],
  'ease-out-sine': [0.61, 1, 0.88, 1],
  'ease-in-out-sine': [0.37, 0, 0.63, 1],
  'ease-in-cubic': [0.32, 0, 0.67, 0],
  'ease-out-cubic': [0.33, 1, 0.68, 1],
  'ease-in-out-cubic': [0.65, 0, 0.35, 1],
  'ease-in-circ': [0.55, 0, 1, 0.45],
  'ease-out-circ': [0, 0.55, 0.45, 1],
  'ease-in-out-circ': [0.85, 0, 0.15, 1],
  'ease-in-back': [0.36, 0, 0.66, -0.56],
  'ease-out-back': [0.34, 1.56, 0.64, 1],
  'ease-in-out-back': [0.68, -0.6, 0.32, 1.6],
};

const hasOwn = Object.prototype.hasOwnProperty;

/**
 * The control points of a curve name or a `cubic-bezier(x1, y1, x2, y2)`
 * string. Null for anything else: `linear`, a step, an unknown name, or a
 * bezier whose x leaves 0..1 (it is no function of progress).
 */
export function easingCurve(easing: string): BezierPoints | null {
  if (hasOwn.call(easingCurves, easing)) return easingCurves[easing]!;
  const match = /^cubic-bezier\(([^)]+)\)$/.exec(easing.trim());
  if (match === null) return null;
  const points = match[1]!.split(',').map(Number);
  if (points.length !== 4) return null;
  const [x1, y1, x2, y2] = points as [number, number, number, number];
  if (!(x1 >= 0 && x1 <= 1 && x2 >= 0 && x2 <= 1)) return null;
  if (!Number.isFinite(y1) || !Number.isFinite(y2)) return null;
  return [x1, y1, x2, y2];
}

/** The y of a cubic-bezier at x = progress. */
export function bezierEasing(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): Easing {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  return (progress) => {
    if (progress <= 0) return 0;
    if (progress >= 1) return 1;
    // Newton's method on x(t) = progress.
    let t = progress;
    for (let i = 0; i < 8; i++) {
      const dx = ((ax * t + bx) * t + cx) * t - progress;
      if (dx > -1e-6 && dx < 1e-6) return ((ay * t + by) * t + cy) * t;
      const slope = (3 * ax * t + 2 * bx) * t + cx;
      if (slope > -1e-6 && slope < 1e-6) break;
      t -= dx / slope;
    }
    // Where the slope vanishes, bisection: x(t) rises from 0 to 1.
    let low = 0;
    let high = 1;
    t = progress;
    for (let i = 0; i < 24; i++) {
      const dx = ((ax * t + bx) * t + cx) * t - progress;
      if (dx > -1e-6 && dx < 1e-6) break;
      if (dx < 0) low = t;
      else high = t;
      t = (low + high) / 2;
    }
    return ((ay * t + by) * t + cy) * t;
  };
}

const linear: Easing = (progress) => progress;
const steps: Readonly<Record<string, Easing>> = {
  linear,
  'step-start': () => 1,
  'step-end': (progress) => (progress >= 1 ? 1 : 0),
};

/**
 * The function of each curve asked for. An app uses a handful of curves and
 * a transition asks on every start; past the limit the oldest is dropped.
 */
const resolved = new Map<string, Easing>();
const RESOLVED_LIMIT = 32;

/**
 * The function of an easing: a function as it is, a name or a
 * `cubic-bezier()` string by its curve, anything unknown as linear.
 */
export function easingFunction(easing: string | Easing | undefined): Easing {
  if (typeof easing === 'function') return easing;
  if (easing === undefined) return linear;
  if (hasOwn.call(steps, easing)) return steps[easing]!;
  let found = resolved.get(easing);
  if (found === undefined) {
    const curve = easingCurve(easing);
    found = curve === null ? linear : bezierEasing(...curve);
    if (resolved.size >= RESOLVED_LIMIT)
      resolved.delete(resolved.keys().next().value as string);
    resolved.set(easing, found);
  }
  return found;
}
