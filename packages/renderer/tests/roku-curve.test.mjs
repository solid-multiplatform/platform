// The curves native runs are sent with (roku/motion/curve.ts): every timing a
// run can have, baked into the keys the device plays linearly. Over a matrix
// of curves (the contract's 19 easing names, beziers, a function, springs with
// a starting speed) and timings (none, delay, repeat with repeatDelay,
// stopMethod 'reverse', a loop with reverse and delay, and an eased run that
// carries a speed), the keys stay within 1/1000 of the run's range of both the
// JavaScript stepper (roku/animation.ts, which defines the legs) and an
// analytic reference written here, at every ms.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';

const sdk = new URL('./fakes/roku-sdk.mjs', import.meta.url).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@roku-sdk/solid' || specifier === '@roku-sdk/rsg-ts/runtime') return { url: sdk, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});
const { Motion, bake, basesAt, totalMs, MAX_KEYS } = await import('../dist/roku/motion/curve.js');
const { Animation } = await import('../dist/roku/animation.js');
const { carryCurve } = await import('../dist/common/carry.js');
const { Spring } = await import('../dist/common/spring.js');

// ---- the reference ---------------------------------------------------------------

/** The y of a CSS cubic-bezier at x = p, by bisection: shares no code with the backends. */
function cubicBezier(x1, y1, x2, y2, p) {
  const at = (a, b, t) => 3 * (1 - t) * (1 - t) * t * a + 3 * (1 - t) * t * t * b + t * t * t;
  let low = 0;
  let high = 1;
  for (let i = 0; i < 60; i++) {
    const mid = (low + high) / 2;
    if (at(x1, x2, mid) < p) low = mid;
    else high = mid;
  }
  return at(y1, y2, (low + high) / 2);
}

const BEZIERS = {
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
  // Row's default Left curve, Right curve, and Column's Up curve (handleNavigation.ts).
  'cubic-bezier(0.4, 0, 0.2, 1)': [0.4, 0, 0.2, 1],
  'cubic-bezier(0.2, 0, 0, 1)': [0.2, 0, 0, 1],
  'cubic-bezier(0.3, 0, 0.2, 1)': [0.3, 0, 0.2, 1],
};

/** The 19 easing names of the contract. */
const NAMES = ['linear', 'step-start', 'step-end', ...Object.keys(BEZIERS).filter((name) => !name.startsWith('cubic-'))];
assert.equal(NAMES.length, 19);

const smooth = (p) => p * p * (3 - 2 * p);

/** E(p) of an easing, as the contract defines it. */
function easeOf(easing) {
  if (typeof easing === 'function') return easing;
  if (easing === 'linear') return (p) => p;
  if (easing === 'step-start') return () => 1;
  if (easing === 'step-end') return (p) => (p >= 1 ? 1 : 0);
  const points = BEZIERS[easing];
  return (p) => (p <= 0 ? 0 : p >= 1 ? 1 : cubicBezier(...points, p));
}

/** A damped spring in closed form: x(t) = to + d a(t) + v b(t). */
function springBases({ stiffness, damping, mass = 1 }, seconds) {
  const w = Math.sqrt(stiffness / mass);
  const z = damping / (2 * Math.sqrt(stiffness * mass));
  const t = seconds;
  if (Math.abs(z - 1) < 1e-6) return [Math.exp(-w * t) * (1 + w * t), t * Math.exp(-w * t)];
  if (z < 1) {
    const wd = w * Math.sqrt(1 - z * z);
    const e = Math.exp(-z * w * t);
    return [e * (Math.cos(wd * t) + ((z * w) / wd) * Math.sin(wd * t)), (e * Math.sin(wd * t)) / wd];
  }
  const r = w * Math.sqrt(z * z - 1);
  const s1 = -z * w + r;
  const s2 = -z * w - r;
  return [(s1 * Math.exp(s2 * t) - s2 * Math.exp(s1 * t)) / (s1 - s2), (Math.exp(s1 * t) - Math.exp(s2 * t)) / (s1 - s2)];
}

/**
 * The legs of a timeline as the contract and the stepper define them: waits
 * (`hold`, the value held) and plays (forward or back), each with its length.
 */
function legsOf(c, play, laps) {
  const legs = [];
  const one = (first) => {
    if (first || c.loop) legs.push({ kind: 'wait', ms: c.delay });
    else legs.push({ kind: 'wait', ms: c.repeatDelay });
    legs.push({ kind: 'forward', ms: play });
    if (c.reverse) {
      legs.push({ kind: 'wait', ms: c.delay });
      legs.push({ kind: 'back', ms: play });
    }
  };
  const plays = c.loop || c.repeat === Infinity ? laps : c.repeat ?? 1;
  for (let i = 0; i < plays; i++) one(i === 0);
  return legs.filter((leg) => leg.ms > 0 || leg.kind !== 'wait');
}

/** The reference value at `ms`: the run's legs walked analytically. */
function reference(c, play, v, carry, ms) {
  const { from, to } = c;
  const d = from - to;
  /** A of a forward play at progress u, and B; with u = 1 its end. */
  const forward = (u) => {
    if (c.spring) {
      if (u >= 1) return [0, 0];
      return springBases(c.physics, (u * play) / 1000);
    }
    const e = easeOf(c.easing)(u);
    if (!carry) return [1 - e, 0];
    const h = u * (1 - u) * (1 - u);
    return [1 - e + carry.c * h, (play / 1000) * h];
  };
  let value = from;
  let t = ms;
  for (const leg of legsOf(c, play, 100)) {
    if (leg.kind === 'wait') {
      if (t < leg.ms) return value;
      t -= leg.ms;
      // A play after a forward one starts over from the start.
      continue;
    }
    const u = t < leg.ms ? t / leg.ms : 1;
    let [a, b] = forward(u);
    if (leg.kind === 'back') a = 1 - a;
    value = to + d * a + v * b;
    if (t < leg.ms) return value;
    t -= leg.ms;
  }
  return value;
}

// ---- the stepper ---------------------------------------------------------------

/**
 * The JavaScript stepper's value at `ms`: a fresh run, ticked leg by leg so
 * each tick ends exactly where a leg does (a frame that crosses the end of a
 * play drops the rest of itself, which would shift every later leg).
 */
function stepper(c, play, carried, ms) {
  const run = new Animation({
    value: c.from,
    target: c.to,
    duration: c.duration,
    delay: c.delay,
    easing: c.easing,
    loop: c.loop,
    repeat: c.repeat,
    repeatDelay: c.repeatDelay,
    reverse: c.reverse,
    spring: c.spring,
    rest: REST,
  });
  if (carried === carried) run.takeOver(carried, c.from);
  run.start();
  if (ms <= 0) return run.value;
  run.tick(0);
  let left = ms;
  for (const leg of legsOf(c, play, 100)) {
    if (left <= 0) break;
    const step = Math.min(left, leg.ms);
    run.tick(step);
    left -= step;
    if (step < leg.ms) break;
  }
  return run.value;
}

// ---- the keys ------------------------------------------------------------------------

/** The value the device plays at `ms`: the keys interpolated linearly, as `easeFunction = "linear"` does. */
function played(curve, from, to, v, ms) {
  let f = curve.ms > 0 ? ms / curve.ms : 1;
  if (curve.loop) f -= Math.floor(f);
  const { key, a, b } = curve;
  const n = key.length;
  let i = 1;
  while (i < n - 1 && key[i] < f) i++;
  const span = key[i] - key[i - 1];
  const s = f <= key[0] ? 0 : f >= key[n - 1] ? 1 : span > 0 ? (f - key[i - 1]) / span : 1;
  const at = f >= key[n - 1] ? n - 1 : i;
  const A = f >= key[n - 1] ? a[n - 1] : a[at - 1] + (a[at] - a[at - 1]) * s;
  const B = b === null ? 0 : f >= key[n - 1] ? b[n - 1] : b[at - 1] + (b[at] - b[at - 1]) * s;
  return to + (from - to) * A + v * B;
}

/** ms where the keys jump (two keys closer than 1e-5 of the timeline): a convention, not a value, decides there. */
function jumps(curve) {
  const out = [];
  for (let i = 1; i < curve.key.length; i++)
    if (curve.key[i] - curve.key[i - 1] < 1e-5 && Math.abs(curve.a[i] - curve.a[i - 1]) > 1e-9)
      out.push([curve.key[i - 1] * curve.ms, curve.key[i] * curve.ms]);
  return out;
}

// ---- the matrix ------------------------------------------------------------------------

const REST = 0.5;
const UNDERDAMPED = { stiffness: 400, damping: 20 };
const STANDARD = { stiffness: (2 * Math.PI / 0.5) ** 2, damping: 2 * (2 * Math.PI / 0.5) };

const CURVES = [
  ...NAMES.map((easing) => ({ label: easing, easing })),
  ...['cubic-bezier(0.4, 0, 0.2, 1)', 'cubic-bezier(0.2, 0, 0, 1)', 'cubic-bezier(0.3, 0, 0.2, 1)'].map((easing) => ({ label: easing, easing })),
  { label: 'a function', easing: smooth },
  { label: 'the default spring', spring: {}, physics: STANDARD },
  { label: 'an underdamped spring at +2000', spring: { ...UNDERDAMPED, velocity: 2000 }, physics: UNDERDAMPED, v: 2000 },
  { label: 'an underdamped spring at -2000', spring: { ...UNDERDAMPED, velocity: -2000 }, physics: UNDERDAMPED, v: -2000 },
];

const TIMINGS = [
  { label: 'alone' },
  { label: 'delay 100', delay: 100 },
  { label: 'repeat 3, repeatDelay 50', repeat: 3, repeatDelay: 50 },
  { label: "stopMethod 'reverse'", reverse: true },
  { label: 'loop with reverse and delay 100', loop: true, reverse: true, delay: 100 },
  { label: 'repeat Infinity, repeatDelay 50', repeat: Infinity, repeatDelay: 50 },
];

function cases() {
  const out = [];
  for (const curve of CURVES)
    for (const timing of TIMINGS)
      out.push({
        from: 0,
        to: 1000,
        duration: 300,
        delay: 0,
        repeat: 1,
        repeatDelay: 0,
        reverse: false,
        loop: false,
        ...timing,
        easing: curve.easing,
        spring: curve.spring,
        physics: curve.physics,
        carried: NaN,
        label: `${curve.label}, ${timing.label}`,
      });
  // An eased run that takes a moving prop over at 1500 units per second.
  for (const curve of CURVES)
    if (!curve.spring)
      out.push({ label: `${curve.label}, carrying 1500`, from: 200, to: 1000, duration: 300, delay: 0, repeat: 1, repeatDelay: 0, reverse: false, loop: false, easing: curve.easing, carried: 1500 });
  return out;
}

/** The motion of a case: its plan, its curve and its reference. */
function prepare(c) {
  const motion = new Motion({
    duration: c.duration,
    delay: c.delay,
    easing: c.easing,
    loop: c.loop,
    repeat: c.repeat,
    repeatDelay: c.repeatDelay,
    stopMethod: c.reverse ? 'reverse' : false,
    spring: c.spring,
  });
  const { timing, v } = motion.plan(c.from, c.to, c.carried, REST);
  const curve = bake(timing);
  const carry = timing.carry ? carryCurve(c.easing) : null;
  return { motion, timing, v, curve, carry, play: timing.duration };
}

test('baked keys follow the stepper and the reference within 1/1000 of the range, at every ms', (t) => {
  const failures = [];
  let checked = 0;
  let mostKeys = 0;
  let worst = 0;
  for (const c of cases()) {
    const { timing, v, curve, carry, play } = prepare(c);
    const end = curve.loop ? 2.5 * curve.ms : totalMs(timing);
    assert.ok(Number.isFinite(end) && end > 0, c.label + ': no timeline');
    const skip = jumps(curve);
    const values = [];
    for (let ms = 0; ms <= Math.ceil(end); ms++) values.push([ms, stepper(c, play, c.carried, ms), reference(c, play, v, carry, ms), played(curve, c.from, c.to, v, ms)]);
    let low = Infinity;
    let high = -Infinity;
    for (const [, step] of values) {
      low = Math.min(low, step);
      high = Math.max(high, step);
    }
    const range = high - low;
    assert.ok(range > 0, c.label + ': the run does not move');
    let worstStep = 0;
    let worstRef = 0;
    for (const [ms, step, ref, keys] of values) {
      const within = curve.loop ? ms % curve.ms : ms;
      if (skip.some(([a, b]) => within >= a - 1e-9 && within <= b + 1e-9)) continue;
      worstStep = Math.max(worstStep, Math.abs(keys - step) / range);
      worstRef = Math.max(worstRef, Math.abs(keys - ref) / range);
      checked++;
    }
    mostKeys = Math.max(mostKeys, curve.key.length);
    worst = Math.max(worst, worstStep, worstRef);
    if (!(worstStep <= 1e-3 && worstRef <= 1e-3))
      failures.push(`${c.label}: ${curve.key.length} keys, off the stepper by ${worstStep.toExponential(2)}, the reference by ${worstRef.toExponential(2)} of ${range.toFixed(1)}`);
  }
  t.diagnostic(`${cases().length} runs, ${checked} ms checked, at most ${mostKeys} keys, worst ${worst.toExponential(2)} of the range`);
  assert.deepEqual(failures, []);
  assert.ok(checked > 100_000, checked + ' ms checked');
});

test('reads are analytic: basesAt is the reference at every ms, and its slopes are the speed', () => {
  const failures = [];
  for (const c of cases()) {
    const { timing, v, carry, play } = prepare(c);
    const lap = c.delay + play + (c.reverse ? c.delay + play : 0) + (c.repeat === Infinity ? c.repeatDelay : 0);
    const end = c.loop || c.repeat === Infinity ? 2.5 * lap : totalMs(timing);
    let low = Math.min(c.from, c.to);
    let high = Math.max(c.from, c.to);
    for (let ms = 0; ms <= end; ms++) {
      const ref = reference(c, play, v, carry, ms);
      low = Math.min(low, ref);
      high = Math.max(high, ref);
    }
    const range = high - low;
    // A function easing is read from its table; the rest analytically.
    // (The easings solve a bezier to 1e-6 or so; the reference bisects it exactly.)
    const tolerance = typeof c.easing === 'function' ? 1e-3 : 1e-5;
    let worst = 0;
    let worstSpeed = 0;
    for (let ms = 0.5; ms < end; ms += 7) {
      const at = basesAt(timing, ms);
      const value = c.to + (c.from - c.to) * at.a + v * at.b;
      worst = Math.max(worst, Math.abs(value - reference(c, play, v, carry, ms)) / range);
      if (!at.moving || typeof c.easing === 'function' || c.easing === 'step-start' || c.easing === 'step-end') continue;
      const speed = (c.from - c.to) * at.da + v * at.db;
      const h = 0.01;
      const slope = (reference(c, play, v, carry, ms + h) - reference(c, play, v, carry, ms - h)) / (2 * h / 1000);
      worstSpeed = Math.max(worstSpeed, Math.abs(speed - slope) / Math.max(1, Math.abs(slope)));
    }
    if (!(worst <= tolerance && worstSpeed <= 1e-3)) failures.push(`${c.label}: value off by ${worst.toExponential(2)}, speed by ${worstSpeed.toExponential(2)}`);
  }
  assert.deepEqual(failures, []);
});

test('linear bakes to 2 keys, no curve has more than 240, and a timing bakes once', () => {
  const linear = prepare({ from: 0, to: 1000, duration: 300, delay: 0, repeat: 1, repeatDelay: 0, reverse: false, loop: false, easing: 'linear', carried: NaN });
  assert.deepEqual(linear.curve.key, [0, 1]);
  assert.deepEqual(linear.curve.a, [1, 0]);
  assert.equal(linear.curve.b, null);
  assert.equal(new Motion({ duration: 300 }).plan(0, 1, NaN, REST).timing.easing, undefined);
  assert.deepEqual(bake(new Motion({ duration: 300 }).plan(0, 1, NaN, REST).timing).key, [0, 1]);

  const most = [];
  for (const c of cases()) {
    const { curve } = prepare(c);
    assert.ok(curve.key.length <= MAX_KEYS, `${c.label}: ${curve.key.length} keys`);
    assert.equal(curve.key.length, curve.a.length);
    if (curve.b !== null) assert.equal(curve.key.length, curve.b.length);
    for (let i = 1; i < curve.key.length; i++) assert.ok(curve.key[i] > curve.key[i - 1], `${c.label}: key ${i} does not increase`);
    assert.equal(curve.key[0], 0);
    assert.equal(curve.key.at(-1), 1);
    assert.equal(curve.a[0], 1, c.label + ': a[0]');
    if (curve.b !== null) assert.equal(curve.b[0], 0, c.label + ': b[0]');
    most.push(curve.key.length);
    // Made again from new settings, the same timing is the same object.
    assert.equal(prepare(c).curve, curve, c.label + ': baked twice');
  }
  // A 300 ms ease-out curve takes a few dozen keys, not one per frame.
  const easeOut = prepare({ from: 0, to: 1000, duration: 300, delay: 0, repeat: 1, repeatDelay: 0, reverse: false, loop: false, easing: 'ease-out', carried: NaN });
  assert.ok(easeOut.curve.key.length < 80, easeOut.curve.key.length + ' keys for a 300 ms ease-out');
});

test('a timeline of more plays than 240 keys hold bakes in one pass, every play one segment at most', () => {
  // 81 plays of 300 ms (and 61 of 600 ms) took a key past every 256 samples and
  // loosened the tolerance for ever, freezing the JavaScript thread.
  for (const [repeat, duration] of [
    [81, 300],
    [61, 600],
    [200, 1000],
  ]) {
    const started = performance.now();
    const motion = new Motion({ duration, easing: 'ease', repeat });
    const curve = bake(motion.plan(0, 1000, NaN, REST).timing);
    assert.ok(performance.now() - started < 1000, `${repeat} plays of ${duration} ms baked in ${performance.now() - started} ms`);
    // Two keys a play at most (its start, after the jump back, and its end).
    assert.ok(curve.key.length <= Math.max(MAX_KEYS, 2 * repeat), `${repeat} plays: ${curve.key.length} keys`);
    assert.equal(curve.ms, repeat * duration);
    assert.equal(curve.a.at(-1), 0);
  }
});

test('a function easing is called only while its curve bakes, with progress in 0..1, in increasing order', () => {
  const calls = [];
  let baking = false;
  const easing = (p) => {
    calls.push([p, baking]);
    return p * p;
  };
  for (const extra of [{}, { repeat: 3, repeatDelay: 50 }, { stopMethod: 'reverse', loop: true, delay: 40 }]) {
    calls.length = 0;
    const motion = new Motion({ duration: 400, easing, ...extra });
    const { timing } = motion.plan(0, 1000, NaN, REST);
    baking = true;
    const curve = bake(timing);
    baking = false;
    assert.ok(calls.length > 0, 'the curve was baked without its easing');
    // Once over 0..1, in order: a lap counter would see one lap.
    for (let i = 1; i < calls.length; i++) assert.ok(calls[i][0] > calls[i - 1][0], 'progress went back at call ' + i);
    const count = calls.length;
    for (let ms = 0; ms < 3000; ms += 3) basesAt(timing, ms);
    motion.plan(0, 1000, NaN, REST);
    assert.equal(bake(motion.plan(0, 1000, NaN, REST).timing), curve);
    assert.equal(calls.length, count, 'the easing was called after its curve baked');
  }
  // A carried run bakes the carry record of its function with it.
  calls.length = 0;
  const motion = new Motion({ duration: 400, easing });
  baking = true;
  motion.plan(0, 1000, 800, REST);
  baking = false;
  for (let ms = 0; ms < 400; ms += 3) basesAt(motion.plan(0, 1000, 800, REST).timing, ms);
  assert.ok(calls.length > 0);
  assert.ok(calls.every(([p, during]) => during && p >= 0 && p <= 1), 'a call outside the bake or outside 0..1');
});

test('a spring rests at its own time: the keys of a short move end sooner, at the target', () => {
  const motion = new Motion({ spring: {} });
  const near = motion.plan(0, 24, NaN, REST);
  const far = motion.plan(0, 1000, NaN, REST);
  assert.ok(near.timing.duration < far.timing.duration);
  assert.equal(near.timing.duration, new Spring().restTime(-24, 0, REST));
  for (const { timing } of [near, far]) {
    const curve = bake(timing);
    assert.equal(curve.ms, timing.duration);
    assert.equal(curve.a.at(-1), 0);
    assert.equal(curve.b.at(-1), 0);
    assert.equal(curve.end, 0);
  }
  // A move it is already at, at rest, has no length.
  assert.equal(totalMs(motion.plan(5, 5, NaN, REST).timing), 0);
});
