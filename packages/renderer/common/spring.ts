/**
 * The spring of the scene contract: a mass on a damped spring, solved in
 * closed form. Every backend samples this one solver, so a spring moves the
 * same everywhere.
 *
 * It is sampled at the time since the run began, not stepped from frame to
 * frame: a late frame lands on the same curve, and sampling allocates
 * nothing.
 *
 * The motion of a prop from `start` to `target` with starting velocity `v`
 * (units per second) is
 *
 *   value = target + (start - target) * a + v * b
 *
 * where `a` and `b` depend on time only. `sample(ms)` writes them, so one
 * sample serves every prop of an animation.
 */

/**
 * A spring in any of its three forms (contracts.ts `SceneSpring`): physics,
 * SwiftUI's `Spring(duration:bounce:)`, or SwiftUI's
 * `.spring(response:dampingFraction:)`. Times are in ms. `velocity` is the
 * starting speed of a prop at rest, in its units per second.
 */
export type SpringSpec =
  | {
      stiffness?: number;
      damping?: number;
      mass?: number;
      velocity?: number;
    }
  | { duration: number; bounce?: number; velocity?: number }
  | { response: number; dampingFraction?: number; velocity?: number };

/** A spring as physics: what the solver takes. */
export interface SpringPhysics {
  stiffness: number;
  damping: number;
  mass: number;
}

/** `{}` is SwiftUI's `.smooth`: `Spring(duration: 0.5, bounce: 0)`. */
const DEFAULT_DURATION = 500;
/** SwiftUI's default `dampingFraction` for `.spring(response:dampingFraction:)`. */
const DEFAULT_DAMPING_FRACTION = 0.825;

const TWO_PI = 2 * Math.PI;

/** The default spring's physics: `{duration: 500, bounce: 0}`. */
export const DEFAULT_STIFFNESS = (TWO_PI / (DEFAULT_DURATION / 1000)) ** 2;
export const DEFAULT_DAMPING = 2 * (TWO_PI / (DEFAULT_DURATION / 1000));
export const DEFAULT_MASS = 1;

/**
 * The physics of a spring given in any form. With mass 1 and
 * `w = 2 * pi / (duration / 1000)`: stiffness is `w^2` and damping
 * `2 * zeta * w`, where `zeta = 1 - bounce` for a bounce of 0 or more and
 * `1 / (1 + bounce)` below 0. `response` is `duration` and
 * `dampingFraction` is `zeta`. Physics fields that are missing take the
 * default spring's.
 */
export function springPhysics(spec?: SpringSpec | null): SpringPhysics {
  if (spec === undefined || spec === null) {
    return {
      stiffness: DEFAULT_STIFFNESS,
      damping: DEFAULT_DAMPING,
      mass: DEFAULT_MASS,
    };
  }
  const s = spec as {
    stiffness?: number;
    damping?: number;
    mass?: number;
    duration?: number;
    bounce?: number;
    response?: number;
    dampingFraction?: number;
  };
  if (typeof s.duration === 'number' || typeof s.response === 'number') {
    const apple = typeof s.duration === 'number';
    const period = apple ? s.duration! : s.response!;
    const w = TWO_PI / ((period > 0 ? period : DEFAULT_DURATION) / 1000);
    let zeta: number;
    if (apple) {
      // SwiftUI takes a bounce in -1...1; past either end the spring is no
      // spring (no damping at 1, infinite damping at -1).
      let bounce = s.bounce ?? 0;
      if (!(bounce > -0.999)) bounce = -0.999;
      if (bounce > 1) bounce = 1;
      zeta = bounce >= 0 ? 1 - bounce : 1 / (1 + bounce);
    } else {
      const fraction = s.dampingFraction ?? DEFAULT_DAMPING_FRACTION;
      zeta = fraction > 0 ? fraction : 0;
    }
    return { stiffness: w * w, damping: 2 * zeta * w, mass: 1 };
  }
  return {
    stiffness: s.stiffness ?? DEFAULT_STIFFNESS,
    damping: s.damping ?? DEFAULT_DAMPING,
    mass: s.mass ?? DEFAULT_MASS,
  };
}

/**
 * How close to its target a prop counts as there: a spring run ends when
 * every prop it moves stays within this of its target, in the prop's own
 * units. Half a unit of length (a scene unit is a pixel of a 1080-line
 * scene), 1/500 of alpha and of a colour's blend, 1/2000 of scale, rotation
 * (radians), mount and pivot. Any other prop (a shader's radius or width,
 * zIndex) counts as a length.
 */
export function restDelta(prop: string): number {
  if (prop === 'alpha' || prop.indexOf('color') !== -1) return 0.002;
  if (
    prop.startsWith('scale') ||
    prop.startsWith('mount') ||
    prop.startsWith('pivot') ||
    prop === 'rotation'
  )
    return 0.0005;
  return 0.5;
}

/** No spring runs longer than this, in ms: one with no damping never rests. */
const LONGEST = 10000;

export class Spring {
  /** What is left of the starting displacement, as of the last `sample`. */
  a = 1;
  /** Displacement per unit of starting velocity, as of the last `sample`. */
  b = 0;

  /** The undamped angular frequency, in radians per second. */
  private readonly w: number;
  /** The damping ratio: under 1 oscillates, 1 is critical, over 1 creeps. */
  private readonly z: number;
  /** The damped frequency (z < 1) or the half-gap of the two decay rates (z > 1). */
  private readonly wd: number;

  /** The solver of a spring given in any form (`springPhysics`). */
  static from(spec?: SpringSpec | null): Spring {
    const physics = springPhysics(spec);
    return new Spring(physics.stiffness, physics.damping, physics.mass);
  }

  constructor(
    stiffness: number = DEFAULT_STIFFNESS,
    damping: number = DEFAULT_DAMPING,
    mass: number = DEFAULT_MASS,
  ) {
    const k = stiffness > 0 ? stiffness : DEFAULT_STIFFNESS;
    const m = mass > 0 ? mass : DEFAULT_MASS;
    const w = Math.sqrt(k / m);
    let z = (damping > 0 ? damping : 0) / (2 * Math.sqrt(k * m));
    // At critical the two other forms divide by nothing.
    if (z > 0.999999 && z < 1.000001) z = 1;
    this.w = w;
    this.z = z;
    this.wd = w * Math.sqrt(z < 1 ? 1 - z * z : z * z - 1);
  }

  /** Writes `a` and `b` for `ms` after the start. */
  sample(ms: number): void {
    const t = ms / 1000;
    const w = this.w;
    const z = this.z;
    const wd = this.wd;
    if (z === 1) {
      const decay = Math.exp(-w * t);
      this.a = decay * (1 + w * t);
      this.b = decay * t;
    } else if (z < 1) {
      const decay = Math.exp(-z * w * t);
      const sin = Math.sin(wd * t) / wd;
      this.a = decay * (Math.cos(wd * t) + z * w * sin);
      this.b = decay * sin;
    } else {
      // The two decay rates are -(z * w - wd) and -(z * w + wd).
      const slow = Math.exp(-(z * w - wd) * t);
      const fast = Math.exp(-(z * w + wd) * t);
      this.a = ((z * w + wd) * slow - (z * w - wd) * fast) / (2 * wd);
      this.b = (slow - fast) / (2 * wd);
    }
  }

  /**
   * The velocity, in units per second, of a prop that began `displacement`
   * (start minus target) from its target at `velocity`, as of the last
   * `sample`.
   */
  velocityOf(displacement: number, velocity: number): number {
    const w = this.w;
    return (
      -w * w * this.b * displacement +
      (this.a - 2 * this.z * w * this.b) * velocity
    );
  }

  /**
   * The ms after which a prop that began `displacement` (start minus
   * target) from its target at `velocity` stays within `rest` of it: the
   * first time `|displacement * a| + |velocity * b|` is under `rest` for good,
   * by bisection on bounds of `|a|` and `|b|` that only fall. 0 for a prop
   * already at rest; at most 10 s.
   */
  restTime(displacement: number, velocity: number, rest: number): number {
    const d = displacement < 0 ? -displacement : displacement;
    const v = velocity < 0 ? -velocity : velocity;
    if (d < rest && v === 0) return 0;
    if (this.envelope(d, v, LONGEST / 1000) >= rest) return LONGEST;
    let low = 0;
    let high = LONGEST / 1000;
    // 30 halvings of 10 s: under 10 microseconds.
    for (let i = 0; i < 30; i++) {
      const mid = (low + high) / 2;
      if (this.envelope(d, v, mid) < rest) high = mid;
      else low = mid;
    }
    return high * 1000;
  }

  /**
   * A bound, from `t` seconds on, of `d * |a| + v * |b|`: it only falls as
   * `t` grows, and nothing after `t` exceeds it.
   */
  private envelope(d: number, v: number, t: number): number {
    const w = this.w;
    const z = this.z;
    const wd = this.wd;
    let a: number;
    let b: number;
    if (z === 1) {
      // a falls from 1; b = t e^(-w t) peaks at t = 1 / w.
      const decay = Math.exp(-w * t);
      a = decay * (1 + w * t);
      b = t < 1 / w ? 1 / (w * Math.E) : decay * t;
    } else if (z < 1) {
      if (z === 0) return d + v / wd;
      const rate = z * w;
      const decay = Math.exp(-rate * t);
      // |cos + (z w / wd) sin| is at most w / wd, and at most 1 + z w t.
      a = decay * Math.min(w / wd, 1 + rate * t);
      // |sin(wd t) / wd| is at most 1 / wd, and at most t; t e^(-rate t)
      // peaks at t = 1 / rate.
      b = Math.min(decay / wd, t < 1 / rate ? 1 / (rate * Math.E) : decay * t);
    } else {
      // Both fall from their single peak: a from t = 0, b from its maximum.
      const slowRate = z * w - wd;
      const fastRate = z * w + wd;
      const peak = Math.log(fastRate / slowRate) / (fastRate - slowRate);
      const at = t < peak ? peak : t;
      const slow = Math.exp(-slowRate * t);
      const fast = Math.exp(-fastRate * t);
      a = (fastRate * slow - slowRate * fast) / (2 * wd);
      b = (Math.exp(-slowRate * at) - Math.exp(-fastRate * at)) / (2 * wd);
    }
    return d * a + v * b;
  }
}
