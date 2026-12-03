// The spring every backend samples (common/spring.ts), against the equation
// of motion it solves.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Spring } from '../dist/common/spring.js';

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

// Under-damped, the default (just under critical), critical, next to critical, over-damped.
const SPRINGS = [
  [200, 10, 1],
  [170, 26, 1],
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

test('a spring begins where it is and rests by its duration', () => {
  for (const [k, c, m] of SPRINGS) {
    const spring = new Spring(k, c, m);
    spring.sample(0);
    assert.ok(Math.abs(spring.a - 1) < 1e-12, `a is ${spring.a} at the start`);
    assert.equal(spring.b, 0);
    assert.ok(spring.duration > 0 && spring.duration < 10000, `duration ${spring.duration}`);
    const w = Math.sqrt(k / m);
    // From its duration on, what is left is under 0.05% of where it began.
    for (let ms = spring.duration; ms < spring.duration + 2000; ms += 7) {
      spring.sample(ms);
      const left = Math.abs(spring.a) + w * Math.abs(spring.b);
      assert.ok(left <= 0.0005, `k=${k} c=${c} m=${m}: ${left} left at ${ms.toFixed(0)} ms`);
    }
    // And it does not wait long past that: 5% before, it is not at rest by a margin of 10.
    let peak = 0;
    for (let ms = spring.duration * 0.5; ms < spring.duration; ms += 1) {
      spring.sample(ms);
      peak = Math.max(peak, Math.abs(spring.a) + w * Math.abs(spring.b));
    }
    assert.ok(peak > 0.0005 / 10, `k=${k} c=${c} m=${m}: at rest long before its duration (${peak})`);
  }
});

test('the default spring does not overshoot, and takes under a second', () => {
  const spring = new Spring();
  assert.ok(spring.duration > 500 && spring.duration < 1000, `duration ${spring.duration}`);
  for (let ms = 0; ms <= spring.duration; ms += 4) {
    spring.sample(ms);
    assert.ok(spring.a > -0.0005, `a is ${spring.a} at ${ms} ms`);
  }
});

test('a spring without damping, or with nonsense, still ends', () => {
  assert.equal(new Spring(170, 0, 1).duration, 10000);
  const odd = new Spring(-1, -1, 0);
  assert.ok(Number.isFinite(odd.duration) && odd.duration > 0);
  odd.sample(100);
  assert.ok(Number.isFinite(odd.a) && Number.isFinite(odd.b));
});
