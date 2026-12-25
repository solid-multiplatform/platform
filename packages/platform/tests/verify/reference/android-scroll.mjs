/**
 * Android's scroll physics as a reference model, transcribed from AOSP:
 * OverScroller's SplineOverScroller (the fling spline, spring-back and the
 * ballistic edge), EdgeEffect's stretch, and the ViewConfiguration and
 * VelocityTracker constants. Java `float` arithmetic is kept with
 * `Math.fround` wherever the source computes in float, so the spline tables
 * and distances equal the platform's to the last bit that matters.
 *
 * Units: px (dp at density 1) and ms; velocities in px/s, as AOSP takes them.
 * In this wave the model has goldens only (tests/verify/reference.test.ts):
 * its subject is the scroll track's Android profile (scroll-physics-07).
 *
 * Sources (primary), android.googlesource.com platform/frameworks:
 * - base core/java/android/widget/OverScroller.java (SplineOverScroller)
 * - base core/java/android/widget/EdgeEffect.java
 * - base core/java/android/view/ViewConfiguration.java
 * - native libs/input/VelocityTracker.cpp
 */

/** @typedef {import('./provenance.mjs').Provenance} Provenance */
/** @typedef {import('./provenance.mjs').ReferenceModel} ReferenceModel */

const f = Math.fround;
const AOSP = 'AOSP frameworks/base core/java/android/widget/OverScroller.java';
const EDGE = 'AOSP frameworks/base core/java/android/widget/EdgeEffect.java';
const CONFIG =
  'AOSP frameworks/base core/java/android/view/ViewConfiguration.java';

export const constants = Object.freeze({
  /** `(float) (Math.log(0.78) / Math.log(0.9))` */
  DECELERATION_RATE: f(Math.log(0.78) / Math.log(0.9)),
  INFLEXION: f(0.35),
  START_TENSION: f(0.5),
  END_TENSION: f(1.0),
  P1: f(f(0.5) * f(0.35)),
  P2: f(1 - f(f(1.0) * f(1 - f(0.35)))),
  NB_SAMPLES: 100,
  /** The deceleration of spring-back and the ballistic edge, px/s^2. */
  GRAVITY: f(2000),
  /** SensorManager.GRAVITY_EARTH */
  GRAVITY_EARTH: f(9.80665),
  /** ViewConfiguration.SCROLL_FRICTION */
  SCROLL_FRICTION: f(0.015),
  /** ViewConfiguration, dp/s and dp. */
  MINIMUM_FLING_VELOCITY: 50,
  MAXIMUM_FLING_VELOCITY: 8000,
  TOUCH_SLOP: 8,
  OVERFLING_DISTANCE: 6,
  /** VelocityTracker.cpp, ms. */
  ASSUME_POINTER_STOPPED_TIME: 40,
  /** EdgeEffect's stretch. */
  NATURAL_FREQUENCY: 24.657,
  DAMPING_RATIO: 0.98,
  ON_ABSORB_VELOCITY_ADJUSTMENT: f(13),
  LINEAR_STRETCH_INTENSITY: f(0.016),
  EXP_STRETCH_INTENSITY: f(0.016),
  SCROLL_DIST_AFFECTED_BY_EXP_STRETCH: f(0.33),
  VELOCITY_THRESHOLD: 0.01,
  VALUE_THRESHOLD: 0.001,
  LINEAR_VELOCITY_TAKE_OVER: f(200),
  LINEAR_DISTANCE_TAKE_OVER: 8.0,
});

/** @type {Record<string, Provenance>} */
export const components = Object.freeze({
  spline: {
    grade: 'primary',
    cite: [
      {
        source: AOSP,
        at: 'SplineOverScroller static block, getSplineDeceleration/FlingDistance/FlingDuration, update() SPLINE',
      },
    ],
  },
  springback: {
    grade: 'primary',
    cite: [
      {
        source: AOSP,
        at: 'SplineOverScroller.startSpringback, update() CUBIC',
      },
    ],
  },
  edge: {
    grade: 'primary',
    cite: [
      {
        source: AOSP,
        at: 'SplineOverScroller.startAfterEdge, fitOnBounceCurve, onEdgeReached, update() BALLISTIC',
      },
    ],
  },
  stretch: {
    grade: 'primary',
    cite: [
      { source: EDGE, at: 'onPull, onAbsorb, updateSpring, dampStretchVector' },
    ],
  },
  'fling-limits': {
    grade: 'primary',
    cite: [
      {
        source: CONFIG,
        at: 'MINIMUM_FLING_VELOCITY 50, MAXIMUM_FLING_VELOCITY 8000, TOUCH_SLOP 8, SCROLL_FRICTION 0.015f',
      },
    ],
  },
  'stopped-pointer': {
    grade: 'primary',
    cite: [
      {
        source: 'AOSP frameworks/native libs/input/VelocityTracker.cpp',
        at: 'ASSUME_POINTER_STOPPED_TIME = 40ms',
      },
    ],
  },
});

/** @type {ReferenceModel} */
export const model = Object.freeze({
  id: 'android-scroll',
  title: 'Android OverScroller, EdgeEffect stretch and ViewConfiguration',
  provenance: /** @type {Provenance} */ ({
    grade: 'primary',
    cite: [
      { source: AOSP, at: 'SplineOverScroller' },
      { source: EDGE, at: 'TYPE_STRETCH' },
      { source: CONFIG, at: 'fling velocities, touch slop, scroll friction' },
    ],
  }),
  constants,
  components,
});

// ---- The spline tables, built exactly as the static block does -----------

/** @type {Float32Array} */
export const SPLINE_POSITION = new Float32Array(constants.NB_SAMPLES + 1);
/** @type {Float32Array} */
export const SPLINE_TIME = new Float32Array(constants.NB_SAMPLES + 1);
{
  const { NB_SAMPLES, P1, P2, START_TENSION } = constants;
  let xMin = f(0);
  let yMin = f(0);
  for (let i = 0; i < NB_SAMPLES; i++) {
    const alpha = f(i / NB_SAMPLES);
    let xMax = f(1);
    let x;
    let coef;
    for (;;) {
      x = f(xMin + f(f(xMax - xMin) / 2));
      coef = f(f(f(3 * x) * f(1 - x)));
      const tx = f(f(coef * f(f(f(1 - x) * P1) + f(x * P2))) + f(f(x * x) * x));
      if (Math.abs(f(tx - alpha)) < 1e-5) break;
      if (tx > alpha) xMax = x;
      else xMin = x;
    }
    SPLINE_POSITION[i] = f(
      f(coef * f(f(f(1 - x) * START_TENSION) + x)) + f(f(x * x) * x),
    );
    let yMax = f(1);
    let y;
    for (;;) {
      y = f(yMin + f(f(yMax - yMin) / 2));
      coef = f(f(f(3 * y) * f(1 - y)));
      const dy = f(
        f(coef * f(f(f(1 - y) * START_TENSION) + y)) + f(f(y * y) * y),
      );
      if (Math.abs(f(dy - alpha)) < 1e-5) break;
      if (dy > alpha) yMax = y;
      else yMin = y;
    }
    SPLINE_TIME[i] = f(
      f(coef * f(f(f(1 - y) * P1) + f(y * P2))) + f(f(y * y) * y),
    );
  }
  SPLINE_POSITION[NB_SAMPLES] = SPLINE_TIME[NB_SAMPLES] = 1;
}

// ---- Fling -----------------------------------------------------------------

/**
 * `mPhysicalCoeff`: `GRAVITY_EARTH * 39.37f * (density * 160f) * 0.84f`, in float.
 * @param {number} [density]
 */
export function physicalCoeff(density = 1) {
  const ppi = f(f(density) * 160);
  return f(f(f(constants.GRAVITY_EARTH * f(39.37)) * ppi) * f(0.84));
}

/**
 * `getSplineDeceleration(velocity)`: `ln(INFLEXION |v| / (friction coeff))`.
 * @param {number} velocity px/s (an int in AOSP)
 * @param {number} [density]
 */
export function splineDeceleration(velocity, density = 1) {
  const v = Math.trunc(Math.abs(velocity));
  return Math.log(
    f(
      f(constants.INFLEXION * v) /
        f(constants.SCROLL_FRICTION * physicalCoeff(density)),
    ),
  );
}

/**
 * `getSplineFlingDistance(velocity)`, px.
 * @param {number} velocity @param {number} [density]
 */
export function splineFlingDistance(velocity, density = 1) {
  const l = splineDeceleration(velocity, density);
  const decelMinusOne = constants.DECELERATION_RATE - 1.0;
  return (
    f(constants.SCROLL_FRICTION * physicalCoeff(density)) *
    Math.exp((constants.DECELERATION_RATE / decelMinusOne) * l)
  );
}

/**
 * The fling's duration in ms before `getSplineFlingDuration` truncates it to an int.
 * @param {number} velocity @param {number} [density]
 */
export function splineFlingDurationMs(velocity, density = 1) {
  const l = splineDeceleration(velocity, density);
  return 1000.0 * Math.exp(l / (constants.DECELERATION_RATE - 1.0));
}

/** `getSplineFlingDuration(velocity)`: ms, an int. @param {number} velocity @param {number} [density] */
export function getSplineFlingDuration(velocity, density = 1) {
  return Math.trunc(splineFlingDurationMs(velocity, density));
}

/**
 * @typedef {{
 *   state: 'spline' | 'cubic' | 'ballistic',
 *   start: number, final: number, velocity: number,
 *   duration: number, splineDuration: number, splineDistance: number,
 *   deceleration: number, over: number, startTime: number,
 * }} Scroller
 */

/**
 * `fling(start, velocity, min, max, over)` from inside the bounds: the spline
 * to `start + distance`, its duration shortened by the spline's time table
 * when the end is clamped (`adjustDuration`).
 * @param {number} start @param {number} velocity px/s
 * @param {number} min @param {number} max @param {number} [over]
 * @param {number} [density]
 * @returns {Scroller}
 */
export function fling(start, velocity, min, max, over = 0, density = 1) {
  const v = Math.trunc(velocity);
  let duration = 0;
  let total = 0;
  if (v !== 0) {
    duration = getSplineFlingDuration(v, density);
    total = splineFlingDistance(v, density);
  }
  const splineDistance = Math.trunc(total * Math.sign(v));
  let final = start + splineDistance;
  const adjust = (/** @type {number} */ newFinal) => {
    const x = f(Math.abs(f((newFinal - start) / (final - start))));
    const index = Math.trunc(f(constants.NB_SAMPLES * x));
    if (index < constants.NB_SAMPLES) {
      const xInf = f(index / constants.NB_SAMPLES);
      const xSup = f((index + 1) / constants.NB_SAMPLES);
      const tInf = /** @type {number} */ (SPLINE_TIME[index]);
      const tSup = /** @type {number} */ (SPLINE_TIME[index + 1]);
      const timeCoef = f(
        tInf + f(f(f(x - xInf) / f(xSup - xInf)) * f(tSup - tInf)),
      );
      duration = Math.trunc(f(duration * timeCoef));
    }
  };
  if (final < min) {
    adjust(min);
    final = min;
  }
  if (final > max) {
    adjust(max);
    final = max;
  }
  return {
    state: 'spline',
    start,
    final,
    velocity: v,
    duration,
    splineDuration: getSplineFlingDuration(v, density),
    splineDistance,
    deceleration: 0,
    over,
    startTime: 0,
  };
}

/**
 * `springBack(start, min, max)` from outside the bounds: a cubic ease back to
 * the nearer bound under the GRAVITY deceleration.
 * @param {number} start @param {number} min @param {number} max
 * @returns {Scroller | null} null when start is in bounds (nothing to do)
 */
export function springback(start, min, max) {
  if (start >= min && start <= max) return null;
  const end = start < min ? min : max;
  const delta = start - end;
  const deceleration = delta > 0 ? -constants.GRAVITY : constants.GRAVITY;
  return {
    state: 'cubic',
    start,
    final: end,
    velocity: -delta,
    duration: Math.trunc(1000.0 * Math.sqrt((-2.0 * delta) / deceleration)),
    splineDuration: 0,
    splineDistance: 0,
    deceleration,
    over: Math.abs(delta),
    startTime: 0,
  };
}

/**
 * A fling that starts past an edge moving outward (`startAfterEdge` with
 * `keepIncreasing`): `fitOnBounceCurve` puts it on the ballistic curve of a
 * bounce that left the edge, then `onEdgeReached` runs it out to its apex
 * (at most `over` px past the edge). After it, a spring-back returns.
 * @param {number} start @param {number} velocity px/s @param {number} min @param {number} max @param {number} over
 * @returns {Scroller}
 */
export function edgeBounce(start, velocity, min, max, over) {
  const edge = start > max ? max : min;
  const v = Math.trunc(velocity);
  // getDeceleration(velocity == 0 ? start - end : velocity)
  const sign = v === 0 ? start - edge : v;
  let deceleration = sign > 0 ? -constants.GRAVITY : constants.GRAVITY;
  // fitOnBounceCurve(start, end, velocity)
  const durationToApex = f(-v / deceleration);
  const distanceToApex = f(f(f(f(v) * v) / 2) / Math.abs(deceleration));
  const distanceToEdge = f(Math.abs(edge - start));
  const totalDuration = f(
    Math.sqrt(
      (2.0 * f(distanceToApex + distanceToEdge)) / Math.abs(deceleration),
    ),
  );
  const startTime = -Math.trunc(f(1000 * f(totalDuration - durationToApex)));
  const bounceVelocity = Math.trunc(f(-deceleration * totalDuration));
  // onEdgeReached()
  const velocitySquared = f(f(bounceVelocity) * bounceVelocity);
  let distance = f(velocitySquared / f(2 * Math.abs(deceleration)));
  const s = Math.sign(bounceVelocity);
  if (distance > over) {
    deceleration = f(f(-s * velocitySquared) / f(2 * over));
    distance = over;
  }
  return {
    state: 'ballistic',
    start: edge,
    final: edge + Math.trunc(bounceVelocity > 0 ? distance : -distance),
    velocity: bounceVelocity,
    duration: -Math.trunc(f(f(1000 * bounceVelocity) / deceleration)),
    splineDuration: 0,
    splineDistance: 0,
    deceleration,
    over: Math.trunc(distance),
    startTime,
  };
}

/**
 * `update()`: the position `ms` after the scroller's start time (an integer
 * number of ms, as `AnimationUtils.currentAnimationTimeMillis` gives), or
 * null once its duration has passed (the caller then reads `final` or goes
 * on to the next leg, as `continueWhenFinished` does).
 * @param {Scroller} s
 * @param {number} ms
 * @returns {number | null}
 */
export function positionAt(s, ms) {
  const currentTime = Math.trunc(ms) - s.startTime;
  if (currentTime === 0) return s.start;
  if (currentTime > s.duration) return null;
  let distance = 0;
  if (s.state === 'spline') {
    const t = f(currentTime / s.splineDuration);
    const index = Math.trunc(f(constants.NB_SAMPLES * t));
    let distanceCoef = f(1);
    if (index < constants.NB_SAMPLES) {
      const tInf = f(index / constants.NB_SAMPLES);
      const tSup = f((index + 1) / constants.NB_SAMPLES);
      const dInf = /** @type {number} */ (SPLINE_POSITION[index]);
      const dSup = /** @type {number} */ (SPLINE_POSITION[index + 1]);
      const velocityCoef = f(f(dSup - dInf) / f(tSup - tInf));
      distanceCoef = f(dInf + f(f(t - tInf) * velocityCoef));
    }
    distance = f(distanceCoef * s.splineDistance);
  } else if (s.state === 'ballistic') {
    const t = f(currentTime / 1000);
    distance = f(f(s.velocity * t) + f(f(f(s.deceleration * t) * t) / 2));
  } else {
    const t = f(currentTime / s.duration);
    const t2 = f(t * t);
    const sign = Math.sign(s.velocity);
    distance = f(f(sign * s.over) * f(f(3 * t2) - f(f(2 * t) * t2)));
  }
  return s.start + Math.round(distance);
}

// ---- EdgeEffect stretch ------------------------------------------------------

/**
 * `dampStretchVector(normalizedVec)`: the stretch intensity for a pull of
 * `normalizedVec` (-1..1 of the view's size).
 * @param {number} normalizedVec
 */
export function dampStretchVector(normalizedVec) {
  const sign = normalizedVec > 0 ? 1 : -1;
  const overscroll = f(Math.abs(normalizedVec));
  const linearIntensity = f(constants.LINEAR_STRETCH_INTENSITY * overscroll);
  const scalar = Math.E / constants.SCROLL_DIST_AFFECTED_BY_EXP_STRETCH;
  const expIntensity =
    constants.EXP_STRETCH_INTENSITY * (1 - Math.exp(-overscroll * scalar));
  return sign * f(linearIntensity + expIntensity);
}

/**
 * `onAbsorb(velocity)` with the stretch: the spring's starting velocity.
 * @param {number} velocity px/s (an int)
 */
export function absorbVelocity(velocity) {
  return f(Math.trunc(velocity) * constants.ON_ABSORB_VELOCITY_ADJUSTMENT);
}

/**
 * One `updateSpring()` of the stretch: from `distance` (a fraction of
 * `height`) moving at `velocity` (px/s), `deltaMs` later. Returns the new
 * distance and velocity, with the linear take-over near the end and the
 * equilibrium snap.
 * @param {number} distance @param {number} velocity @param {number} height @param {number} deltaMs
 */
export function stretchStep(distance, velocity, height, deltaMs) {
  const deltaT = f(deltaMs / 1000);
  if (deltaT < f(0.001)) return { distance, velocity };
  const c = constants;
  if (
    Math.abs(velocity) <= c.LINEAR_VELOCITY_TAKE_OVER &&
    Math.abs(f(distance * height)) < c.LINEAR_DISTANCE_TAKE_OVER &&
    Math.sign(velocity) === -Math.sign(distance)
  ) {
    const v = f(Math.sign(velocity) * c.LINEAR_VELOCITY_TAKE_OVER);
    const target = f(distance + f(f(v * deltaT) / height));
    return Math.sign(target) !== Math.sign(distance)
      ? { distance: 0, velocity: 0 }
      : { distance: target, velocity: v };
  }
  const dampedFreq =
    c.NATURAL_FREQUENCY * Math.sqrt(1 - c.DAMPING_RATIO * c.DAMPING_RATIO);
  const cosCoeff = f(distance * height);
  const sinCoeff =
    (1 / dampedFreq) *
    (c.DAMPING_RATIO * c.NATURAL_FREQUENCY * distance * height + velocity);
  const decay = Math.pow(
    Math.E,
    -c.DAMPING_RATIO * c.NATURAL_FREQUENCY * deltaT,
  );
  const d =
    decay *
    (cosCoeff * Math.cos(dampedFreq * deltaT) +
      sinCoeff * Math.sin(dampedFreq * deltaT));
  const v =
    d * -c.NATURAL_FREQUENCY * c.DAMPING_RATIO +
    decay *
      (-dampedFreq * cosCoeff * Math.sin(dampedFreq * deltaT) +
        dampedFreq * sinCoeff * Math.cos(dampedFreq * deltaT));
  let next = f(f(d) / height);
  let nextVelocity = f(v);
  if (next > 1) {
    next = 1;
    nextVelocity = 0;
  }
  // isAtEquilibrium()
  const displacement = f(next * height);
  if (
    displacement < 0 ||
    (Math.abs(nextVelocity) < c.VELOCITY_THRESHOLD &&
      displacement < c.VALUE_THRESHOLD)
  )
    return { distance: 0, velocity: 0 };
  return { distance: next, velocity: nextVelocity };
}
