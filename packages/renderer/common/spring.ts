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

export interface SpringSettings {
  /** Force per unit of displacement. Higher is faster. Default 170. */
  stiffness: number;
  /** Force per unit of velocity. Lower bounces more. Default 26. */
  damping: number;
  /** Default 1. */
  mass: number;
  /** The starting velocity, in the prop's units per second. Default 0. */
  velocity: number;
}

/** The defaults: critically damped in practice, so nothing overshoots. */
export const SPRING_STIFFNESS = 170;
export const SPRING_DAMPING = 26;
export const SPRING_MASS = 1;

/**
 * A spring is at rest when what is left of `a`, and of `b` against the
 * spring's own time scale, is under this share of where it began.
 */
const REST = 0.0005;
/** No spring runs longer than this, in ms: one with no damping never rests. */
const LONGEST = 10000;

/** The t from which `e^(-rate * t) * (1 + slope * t)` stays under REST. */
function restAfter(rate: number, slope: number): number {
  // A fixed point, reached from below; the last step is taken with a margin.
  let t = -Math.log(REST) / rate;
  for (let i = 0; i < 12; i++) t = Math.log((1 + slope * t) / REST) / rate;
  return Math.log((1 + slope * t) / (REST * 0.99)) / rate;
}

export class Spring {
  /** ms until the spring is at rest. */
  readonly duration: number;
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

  constructor(
    stiffness: number = SPRING_STIFFNESS,
    damping: number = SPRING_DAMPING,
    mass: number = SPRING_MASS,
  ) {
    const k = stiffness > 0 ? stiffness : SPRING_STIFFNESS;
    const m = mass > 0 ? mass : SPRING_MASS;
    const w = Math.sqrt(k / m);
    let z = (damping > 0 ? damping : 0) / (2 * Math.sqrt(k * m));
    // At critical the two other forms divide by nothing.
    if (z > 0.999999 && z < 1.000001) z = 1;
    this.w = w;
    this.z = z;
    this.wd = w * Math.sqrt(z < 1 ? 1 - z * z : z * z - 1);

    // The time after which `|a| + w * |b|` stays under REST. Each form has
    // an envelope `e^(-rate * t) * (1 + slope * t)`, and away from critical
    // a tighter one without the slope; the sooner of the two is used.
    let seconds: number;
    if (z === 1) {
      seconds = restAfter(w, 2 * w);
    } else if (z < 1) {
      seconds =
        z === 0
          ? Infinity
          : Math.min(
              restAfter(z * w, 2 * w),
              Math.log(2 / (REST * Math.sqrt(1 - z * z))) / (z * w),
            );
    } else {
      const slow = z * w - this.wd;
      seconds = Math.min(
        restAfter(slow, 2 * z * w),
        Math.log((z * w + w) / (this.wd * REST)) / slow,
      );
    }
    const ms = seconds * 1000;
    this.duration = ms < LONGEST ? ms : LONGEST;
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
}
