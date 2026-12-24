/**
 * A carried leg: an eased run that takes a prop over from a run still under
 * way hands the old run's speed on, so the prop does not stop and start
 * again. Every backend samples the same form (contracts.ts):
 *
 *   value = to + (from - to) * a + v * b
 *   p = elapsed / T,  H(p) = p (1 - p)^2
 *   a = 1 - E(p) + c * H(p),  b = (T / 1000) * H(p)
 *
 * with E the leg's curve and v the carried speed in units per second. The
 * Hermite term H starts at slope 1 and ends, as the curve does, at slope 0.
 * `c` is the part of the curve's start slope the leg can hand over without
 * ever stepping backward; with v = 0 the leg is the curve eased in from zero
 * speed. A speed toward the target is capped at `(c + k) * |from - to| *
 * 1000 / T`, so the leg goes on toward its target without ever turning
 * back short of it or passing it: `k` is the least `E' / -H'` past p = 1/3,
 * where H falls, and never more than the least `(1 - E) / H`. A speed away
 * from the target carries in full and the prop turns round.
 *
 * What a curve needs is worked out once per curve (by its string, or by
 * function identity) and kept; sampling a leg allocates nothing.
 */

import { easingCurve, type Easing } from './easing.js';

export interface CarryCurve {
  /** How much of the start slope a carried leg hands over; 0 or more. */
  readonly c: number;
  /**
   * With `c`, the speed toward its target a leg absorbs: the least
   * `E'(p) / -H'(p)` past p = 1/3 (more would turn the leg back short of its
   * target), and at most the least `(1 - E(p)) / H(p)` (more would pass it).
   */
  readonly k: number;
  /** The curve's slope dE/dp at progress `p`. */
  slope(p: number): number;
}

/** The Hermite term at progress `p`: starts at slope 1, ends flat at 0. */
export function hermite(p: number): number {
  const q = 1 - p;
  return p * q * q;
}

/** dH/dp. */
export function hermiteSlope(p: number): number {
  return (1 - p) * (1 - 3 * p);
}

/**
 * The carried speed a leg starts with: `velocity` (units per second), capped
 * toward the target so the leg never passes it. `from - to` is the leg's
 * displacement, `duration` its length in ms.
 */
export function carriedSpeed(
  velocity: number,
  from: number,
  to: number,
  duration: number,
  curve: CarryCurve,
): number {
  const d = from - to;
  // Toward the target is against the displacement. At the target, any
  // speed would pass it: the cap there is 0.
  if (velocity * d > 0) return velocity;
  const cap = ((curve.c + curve.k) * (d < 0 ? -d : d) * 1000) / duration;
  if (velocity > cap) return cap;
  if (velocity < -cap) return -cap;
  return velocity;
}

/** Evenly spaced samples a curve takes for `c` (in 0..1/3) and for `k` (in 0..1). */
const SAMPLES = 32;

/**
 * Where `c` is looked for: 32 even steps inside (0, 1/3), where H rises, and
 * halvings toward 0, where a curve that leaves 0 with x standing still
 * (ease-out) bends away from its start slope as the square root of p.
 */
const C_POINTS = points(1 / 3, false);
/** Where `k` is looked for: 32 even steps inside (0, 1), and halvings toward 1. */
const K_POINTS = points(1, true);
/**
 * Where the turn-back bound of `k` is looked for: 32 even steps inside
 * (1/3, 1), where H falls, and halvings toward 1.
 */
const TURN_POINTS = points(2 / 3, true, 1 / 3);

function points(range: number, toEnd: boolean, from = 0): number[] {
  const list: number[] = [];
  for (let i = 1; i <= SAMPLES; i++)
    list.push(from + (i * range) / (SAMPLES + 1));
  for (let j = 6; j <= 20; j++) {
    const step = range * 2 ** -j;
    list.push(from + (toEnd ? range - step : step));
  }
  return list.sort((a, b) => a - b);
}

/**
 * The least of `f` over `at` (ascending), refined by a ternary search between
 * the neighbours of the least sample; never above any value it saw.
 */
function least(f: (p: number) => number, at: readonly number[]): number {
  let best = 0;
  let value = Infinity;
  for (let i = 0; i < at.length; i++) {
    const v = f(at[i]!);
    if (v < value) {
      value = v;
      best = i;
    }
  }
  let low = at[best > 0 ? best - 1 : 0]!;
  let high = at[best + 1 < at.length ? best + 1 : best]!;
  for (let i = 0; i < 40 && high - low > 1e-12; i++) {
    const m1 = low + (high - low) / 3;
    const m2 = high - (high - low) / 3;
    const v1 = f(m1);
    const v2 = f(m2);
    if (v1 < value) value = v1;
    if (v2 < value) value = v2;
    if (v1 < v2) high = m2;
    else low = m1;
  }
  return value;
}

function make(
  e: (p: number) => number,
  slope: (p: number) => number,
): CarryCurve {
  let c = Math.min(
    slope(0),
    least((p) => slope(p) / hermiteSlope(p), C_POINTS),
  );
  if (!(c > 0)) c = 0;
  // Toward the target the leg is `1 - E + (c - u) H` of its way, u the
  // carried speed over the leg's average. Past p = 1/3 H falls: a u over
  // c + E' / -H' turns the leg back short of its target (linear, at u = 5,
  // went back 7% of the way; ease-in-cubic, at 6.5, 28%), and a u over
  // c + (1 - E) / H passes it.
  let k = Math.min(
    least((p) => slope(p) / -hermiteSlope(p), TURN_POINTS),
    least((p) => (1 - e(p)) / hermite(p), K_POINTS),
  );
  if (!(k > 0)) k = 0;
  return { c, k, slope };
}

/** A cubic-bezier: `x(t)`, `y(t)` and their derivatives, and t for an x. */
function bezier(x1: number, y1: number, x2: number, y2: number): CarryCurve {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const x = (t: number) => ((ax * t + bx) * t + cx) * t;
  const dx = (t: number) => (3 * ax * t + 2 * bx) * t + cx;
  const y = (t: number) => ((ay * t + by) * t + cy) * t;
  const dy = (t: number) => (3 * ay * t + 2 * by) * t + cy;
  /** The t where x(t) = p: bisection (x rises from 0 to 1), then Newton. */
  const solve = (p: number) => {
    let low = 0;
    let high = 1;
    let t = p;
    for (let i = 0; i < 30; i++) {
      t = (low + high) / 2;
      if (x(t) < p) low = t;
      else high = t;
    }
    for (let i = 0; i < 4; i++) {
      const s = dx(t);
      if (!(s > 1e-9)) break;
      t -= (x(t) - p) / s;
    }
    return t < 0 ? 0 : t > 1 ? 1 : t;
  };
  const e = (p: number) => (p <= 0 ? 0 : p >= 1 ? 1 : y(solve(p)));
  /** A secant around `p`, where the tangent is vertical or undefined. */
  const secant = (p: number) => {
    const h = 1e-3;
    const lo = p - h < 0 ? 0 : p - h;
    const hi = p + h > 1 ? 1 : p + h;
    return (e(hi) - e(lo)) / (hi - lo);
  };
  const slope = (p: number) => {
    const t = p <= 0 ? 0 : p >= 1 ? 1 : solve(p);
    const sx = dx(t);
    if (sx > 1e-9) return dy(t) / sx;
    // x stands still at t (x1 = 0 at the start, x2 = 1 at the end): the
    // ratio of the next derivatives, unless y moves where x does not.
    const sy = dy(t);
    if (sy > 1e-9 || sy < -1e-9) return secant(p);
    const ddx = 6 * ax * t + 2 * bx;
    const ddy = 6 * ay * t + 2 * by;
    return ddx > 1e-9 || ddx < -1e-9 ? ddy / ddx : secant(p);
  };
  return make(e, slope);
}

/** A function easing, by central differences inside 0..1. */
function sampled(e: Easing): CarryCurve {
  const h = 1e-4;
  const at = (p: number) => (p <= 0 ? 0 : p >= 1 ? 1 : e(p));
  const slope = (p: number) => {
    const lo = p - h < 0 ? 0 : p - h;
    const hi = p + h > 1 ? 1 : p + h;
    return (at(hi) - at(lo)) / (hi - lo);
  };
  return make(at, slope);
}

const LINEAR: CarryCurve = make(
  (p) => p,
  () => 1,
);

const byName = new Map<string, CarryCurve | null>();
const NAME_LIMIT = 32;
const byFunction = new WeakMap<Easing, CarryCurve>();

/**
 * What a carried leg needs of `easing` (a contract curve name, a
 * `cubic-bezier()` string or a function); null for a step, which never
 * carries. A name the contract does not know is linear, as it eases.
 */
export function carryCurve(
  easing: string | Easing | undefined,
): CarryCurve | null {
  if (easing === undefined || easing === 'linear') return LINEAR;
  if (typeof easing === 'function') {
    let found = byFunction.get(easing);
    if (found === undefined) {
      found = sampled(easing);
      byFunction.set(easing, found);
    }
    return found;
  }
  if (easing === 'step-start' || easing === 'step-end') return null;
  let found = byName.get(easing);
  if (found === undefined) {
    const points = easingCurve(easing);
    found = points === null ? LINEAR : bezier(...points);
    if (byName.size >= NAME_LIMIT)
      byName.delete(byName.keys().next().value as string);
    byName.set(easing, found);
  }
  return found;
}
