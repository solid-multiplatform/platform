// The spring every backend samples (common/spring.ts), against the equation
// of motion it solves, the Apple forms it takes, and the absolute rest that
// ends a run.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Spring, restDelta, springPhysics } from '../dist/common/spring.js';

/** [x, v] after `seconds`, by Runge-Kutta steps of 0.1 ms; x is measured from the target. */
function integrate(k, c, m, x, v, seconds) {
  const steps = Math.ceil(seconds / 0.0001);
  const h = seconds / (steps || 1);
  const pull = (x, v) => (-k * x - c * v) / m;
  for (let i = 0; i < steps; i++) {
    const a1 = pull(x, v);
    const a2 = pull(x + (h / 2) * v, v + (h / 2) * a1);
    const a3 = pull(x + (h / 2) * v + ((h * h) / 4) * a1, v + (h / 2) * a2);
    const a4 = pull(x + h * v + ((h * h) / 2) * a2, v + h * a3);
    x += h * v + ((h * h) / 6) * (a1 + a2 + a3);
    v += (h / 6) * (a1 + 2 * a2 + 2 * a3 + a4);
  }
  return [x, v];
}

// Under-damped, the default (critical), critical, next to critical, over-damped.
const SPRINGS = [
  [200, 10, 1],
  [(4 * Math.PI) ** 2, 8 * Math.PI, 1],
  [100, 20, 1],
  [100, 20.01, 1],
  [120, 40, 2],
  [900, 12, 0.5],
];

test('position and velocity follow the equation of motion', () => {
  for (const [k, c, m] of SPRINGS) {
    const spring = new Spring(k, c, m);
    for (const [x0, v0] of [[-1000, 0], [-1000, 3000], [0, 2000], [250, -4000]]) {
      for (const ms of [0, 8, 50, 120, 333, 700]) {
        spring.sample(ms);
        const [x, v] = integrate(k, c, m, x0, v0, ms / 1000);
        const at = `k=${k} c=${c} m=${m} x0=${x0} v0=${v0} at ${ms} ms`;
        assert.ok(Math.abs(x0 * spring.a + v0 * spring.b - x) < 0.01, 'position, ' + at);
        assert.ok(Math.abs(spring.velocityOf(x0, v0) - v) < 0.5, 'velocity, ' + at);
      }
    }
  }
});

// SwiftUI's presets and forms, as physics: with mass 1 and w = 2 pi / duration,
// stiffness w^2 and damping 2 zeta w (design/motion.md 2.2).
const APPLE = [
  // .smooth, .snappy, .bouncy
  [{ duration: 500, bounce: 0 }, 157.91, 25.13],
  [{ duration: 500, bounce: 0.15 }, 157.91, 21.36],
  [{ duration: 500, bounce: 0.3 }, 157.91, 17.59],
  // Below 0, zeta = 1 / (1 + bounce): a creeping spring.
  [{ duration: 300, bounce: -0.5 }, 438.65, 83.78],
  [{ duration: 350 }, 322.27, 35.9],
  // response is duration, dampingFraction is zeta.
  [{ response: 500, dampingFraction: 0.7 }, 157.91, 17.59],
  [{ response: 400, dampingFraction: 1 }, 246.74, 31.42],
  [{ response: 500 }, 157.91, 20.73],
];

test('both Apple forms convert to the physics of the 2.2 table', () => {
  for (const [spec, stiffness, damping] of APPLE) {
    const physics = springPhysics(spec);
    const what = JSON.stringify(spec);
    assert.ok(Math.abs(physics.stiffness - stiffness) < 0.01, `stiffness of ${what}: ${physics.stiffness}`);
    assert.ok(Math.abs(physics.damping - damping) < 0.01, `damping of ${what}: ${physics.damping}`);
    assert.equal(physics.mass, 1);
  }
  // {} is .smooth, and a physics field left out takes its value.
  assert.deepEqual(springPhysics({}), springPhysics({ duration: 500, bounce: 0 }));
  assert.deepEqual(springPhysics(undefined), springPhysics({ duration: 500 }));
  const partial = springPhysics({ stiffness: 400 });
  assert.equal(partial.stiffness, 400);
  assert.ok(Math.abs(partial.damping - 25.13) < 0.01);
});

test('an Apple-form solver matches Runge-Kutta for its physics', () => {
  for (const [spec, stiffness, damping] of APPLE) {
    const spring = Spring.from(spec);
    for (const ms of [16, 100, 250, 600]) {
      spring.sample(ms);
      const [x, v] = integrate(stiffness, damping, 1, -1000, 500, ms / 1000);
      const at = `${JSON.stringify(spec)} at ${ms} ms`;
      // The table's physics are rounded to 0.01.
      assert.ok(Math.abs(-1000 * spring.a + 500 * spring.b - x) < 0.5, 'position, ' + at);
      assert.ok(Math.abs(spring.velocityOf(-1000, 500) - v) < 5, 'velocity, ' + at);
    }
  }
});

test('rest is absolute: a prop rests once it stays within its rest delta', () => {
  for (const [k, c, m] of SPRINGS) {
    const spring = new Spring(k, c, m);
    for (const [d, v, rest] of [[24, 0, 0.5], [1000, 0, 0.5], [1, 0, 0.002], [0.5, 0, 0.0005], [0, 2000, 0.5], [-300, 4000, 0.5]]) {
      const ms = spring.restTime(d, v, rest);
      const what = `k=${k} c=${c} m=${m} d=${d} v=${v} rest=${rest}`;
      assert.ok(ms > 0 && ms <= 10000, `${what}: rest time ${ms}`);
      // From then on, what is left stays under the rest delta.
      for (let t = ms; t < ms + 2000; t += 3) {
        spring.sample(t);
        const left = Math.abs(d * spring.a) + Math.abs(v * spring.b);
        assert.ok(left < rest, `${what}: ${left} left at ${t.toFixed(0)} ms`);
      }
    }
  }
});

test('a 24-unit .smooth move rests before 500 ms, and rest grows with the distance', () => {
  const smooth = Spring.from({});
  const at24 = smooth.restTime(24, 0, restDelta('x'));
  assert.ok(at24 < 500, `24 units rest after ${at24} ms`);
  // It does not end while the move can still be seen: half a unit away.
  smooth.sample(at24 - 20);
  assert.ok(Math.abs(24 * smooth.a) > 0.25, 'rested more than 20 ms after it was within half a unit');
  let previous = 0;
  for (const d of [1, 24, 100, 1000, 10000]) {
    const ms = smooth.restTime(d, 0, restDelta('x'));
    assert.ok(ms > previous, `${d} units rest after ${ms} ms, ${previous} for less`);
    previous = ms;
  }
  // Nothing to move: at rest at once.
  assert.equal(smooth.restTime(0, 0, 0.5), 0);
  assert.equal(smooth.restTime(0.2, 0, 0.5), 0);
});

test('the rest delta is per kind of prop', () => {
  for (const prop of ['x', 'y', 'w', 'h', 'translateX', 'translateY', 'zIndex', 'shader.radius'])
    assert.equal(restDelta(prop), 0.5, prop);
  for (const prop of ['alpha', 'color', 'colorTl', 'shader.color'])
    assert.equal(restDelta(prop), 0.002, prop);
  for (const prop of ['scale', 'scaleX', 'scaleY', 'rotation', 'mount', 'mountX', 'pivot', 'pivotY'])
    assert.equal(restDelta(prop), 0.0005, prop);
});

test('the default spring does not overshoot', () => {
  const spring = Spring.from({});
  const ms = spring.restTime(1000, 0, 0.5);
  for (let t = 0; t <= ms; t += 4) {
    spring.sample(t);
    assert.ok(spring.a > -1e-9, `a is ${spring.a} at ${t} ms`);
  }
});

test('a spring without damping, or with nonsense, still ends', () => {
  assert.equal(new Spring(170, 0, 1).restTime(100, 0, 0.5), 10000);
  assert.equal(Spring.from({ duration: 500, bounce: 1 }).restTime(100, 0, 0.5), 10000);
  const odd = new Spring(-1, -1, 0);
  const ms = odd.restTime(100, 0, 0.5);
  assert.ok(Number.isFinite(ms) && ms > 0);
  odd.sample(100);
  assert.ok(Number.isFinite(odd.a) && Number.isFinite(odd.b));
  for (const spec of [{ duration: -5 }, { duration: 300, bounce: -3 }, { response: 0 }]) {
    const physics = springPhysics(spec);
    assert.ok(physics.stiffness > 0 && Number.isFinite(physics.damping), JSON.stringify(spec));
  }
});
