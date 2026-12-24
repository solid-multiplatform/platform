// A carried leg (common/carry.ts): an eased run that takes a moving prop over
// starts at the speed the prop had, never steps backward, and never passes
// its target; every backend samples this form.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { carriedSpeed, carryCurve, hermite, hermiteSlope } from '../dist/common/carry.js';
import { easingCurve } from '../dist/common/easing.js';

/**
 * The curves of the motion tokens, with c and the cap (c + k, times the
 * leg's average speed) of design/motion.md 2.2, rounded there. Linear and
 * ease-in-cubic absorb less than 2.2 says (5.0 and 6.5): at those a leg
 * turns back short of its target (7% and 28% of the way) and comes again.
 */
const CURVES = [
  ['linear', 1, 4.0],
  ['ease', 0.4, 0.95],
  ['ease-out', 1.72, 3.6],
  ['ease-in-out', 0, 1.9],
  ['ease-out-cubic', 3.03, 3.0],
  ['ease-in-cubic', 0, 3.0],
  // M3 standard, AOSP decelerate_quint, and today's Column Down curve, whose
  // start is steeper than a leg can hand over.
  ['cubic-bezier(0.2,0,0,1)', 0, 0.34],
  ['cubic-bezier(0.22,1,0.36,1)', 4.55, 4.5],
  ['cubic-bezier(0.2,1,0.8,1)', 4.05, null],
];

/**
 * The curve itself, to full precision (bisection on x). The backends' easing
 * stops within 1e-6 of x, a millionth of a leg; this checks the carry, not that.
 */
function exact(easing) {
  const points = easingCurve(easing);
  if (points === null) return (p) => p;
  const [x1, y1, x2, y2] = points;
  const cubic = (a, b, t) => 3 * a * t * (1 - t) ** 2 + 3 * b * t * t * (1 - t) + t ** 3;
  return (p) => {
    if (p <= 0) return 0;
    if (p >= 1) return 1;
    let low = 0;
    let high = 1;
    for (let i = 0; i < 64; i++) {
      const t = (low + high) / 2;
      if (cubic(x1, x2, t) < p) low = t;
      else high = t;
    }
    return cubic(y1, y2, (low + high) / 2);
  };
}

/** A carried leg from `from` to `to` over `T` ms, carrying `v` (capped): value at progress p. */
function leg(easing, from, to, T, v) {
  const curve = carryCurve(easing);
  const E = exact(easing);
  const speed = carriedSpeed(v, from, to, T, curve);
  const at = (p) => to + (from - to) * (1 - E(p) + curve.c * hermite(p)) + speed * (T / 1000) * hermite(p);
  return { curve, E, speed, at };
}

/** The curve's start slope E'(0), from its control points. */
function startSlope(easing) {
  const points = easingCurve(easing);
  if (points === null) return 1;
  const [x1, y1, x2, y2] = points;
  return x1 > 0 ? y1 / x1 : y1 > 0 ? Infinity : y2 / x2;
}

test('c and the cap are those of the design, per curve', () => {
  for (const [easing, c, cap] of CURVES) {
    const curve = carryCurve(easing);
    assert.ok(Math.abs(curve.c - c) <= 0.02 + 0.01 * c, `${easing}: c is ${curve.c}, not ${c}`);
    assert.ok(curve.c <= startSlope(easing) + 1e-3, `${easing}: c ${curve.c} over the start slope`);
    if (cap !== null)
      assert.ok(Math.abs(curve.c + curve.k - cap) <= 0.05 * cap + 0.01, `${easing}: the cap is ${curve.c + curve.k}, not ${cap}`);
  }
  // The Column Down curve hands over less than its start slope.
  assert.ok(startSlope('cubic-bezier(0.2,1,0.8,1)') > 4.9);
});

test('a carried leg starts at the carried speed, or above it by the slope it cannot hand over', () => {
  const T = 250;
  for (const [easing] of CURVES) {
    for (const [from, to] of [[0, 100], [100, 0], [40, 1000]]) {
      const D = to - from;
      const { curve } = leg(easing, from, to, T, 0);
      const cap = ((curve.c + curve.k) * Math.abs(D) * 1000) / T;
      const excess = ((startSlope(easing) - curve.c) * D * 1000) / T;
      for (const share of [0, 0.25, 0.5, 1, -0.5, -2]) {
        // Toward the target up to the cap; a negative share is away from it.
        const v = Math.sign(D) * share * cap;
        const { at, speed } = leg(easing, from, to, T, v);
        assert.equal(speed, v, `${easing}: ${v} was capped`);
        const dp = 1e-6;
        const start = ((at(dp) - at(0)) / (dp * T)) * 1000;
        const what = `${easing} ${from}->${to} carrying ${v.toFixed(1)}: starts at ${start.toFixed(2)}`;
        assert.ok(Math.abs(at(0) - from) < 1e-9, what + ', not from ' + from);
        // Within 1% of v; the finite difference of a curve that leaves 0
        // with x standing still (ease-out) reads 0.1% of the average speed low.
        assert.ok(Math.abs(start - (v + excess)) <= 0.01 * Math.abs(v) + 0.002 * Math.abs((D * 1000) / T), what);
        if (curve.c === startSlope(easing)) assert.ok(Math.abs(start - v) <= 0.01 * Math.abs(v) + 0.05, what + ' (c is the start slope)');
        // It ends on the target, as the curve does.
        assert.ok(Math.abs(at(1) - to) < 1e-9, what + `, ends at ${at(1)}`);
      }
    }
  }
});

test('a leg carrying no speed never steps backward', () => {
  for (const [easing] of CURVES) {
    for (const [from, to] of [[0, 100], [100, -50]]) {
      const { at } = leg(easing, from, to, 300, 0);
      const sign = Math.sign(to - from);
      let previous = at(0);
      for (let i = 1; i <= 2000; i++) {
        const value = at(i / 2000);
        assert.ok((value - previous) * sign >= -1e-9 * Math.abs(to - from), `${easing}: back from ${previous} to ${value} at ${i / 2000}`);
        previous = value;
      }
    }
  }
});

test('at the cap a leg overshoots its target by under 0.1% and never turns back, and a faster carry is capped', () => {
  for (const [easing] of CURVES) {
    for (const [from, to] of [[0, 100], [100, -50]]) {
      const D = to - from;
      const T = 400;
      const { curve } = leg(easing, from, to, T, 0);
      const cap = ((curve.c + curve.k) * Math.abs(D) * 1000) / T;
      for (const v of [cap, 0.5 * cap, 3 * cap, 100 * cap].map((x) => Math.sign(D) * x)) {
        const { at, speed } = leg(easing, from, to, T, v);
        assert.ok(Math.abs(speed) <= cap * (1 + 1e-12), `${easing}: carried ${speed} over the cap ${cap}`);
        let most = 0;
        let back = 0;
        let previous = at(0);
        for (let i = 0; i <= 4000; i++) {
          const value = at(i / 4000);
          most = Math.max(most, (value - to) * Math.sign(D));
          back = Math.max(back, (previous - value) * Math.sign(D));
          previous = value;
        }
        assert.ok(most < 0.001 * Math.abs(D), `${easing} carrying ${v.toFixed(0)}: passed its target by ${most}`);
        // Toward its target the leg only goes on: a step back of more than
        // the sampling's 0.1% is a turn short of the target.
        assert.ok(back < 0.001 * Math.abs(D), `${easing} carrying ${v.toFixed(0)}: turned back by ${back}`);
      }
      // Away from the target the speed carries in full: the prop turns round,
      // and comes to its target from the side it left.
      const back = leg(easing, from, to, T, -Math.sign(D) * 3 * cap);
      assert.equal(back.speed, -Math.sign(D) * 3 * cap);
      for (let i = 0; i <= 4000; i++)
        assert.ok((back.at(i / 4000) - to) * Math.sign(D) < 1e-9 * Math.abs(D), `${easing}: a turn passed the target`);
    }
  }
});

test('the Hermite term hands over slope 1 and ends flat', () => {
  assert.equal(hermite(0), 0);
  assert.equal(hermite(1), 0);
  assert.equal(hermiteSlope(0), 1);
  assert.ok(hermiteSlope(1) === 0);
  assert.ok(Math.abs(hermite(1 / 3) - 4 / 27) < 1e-12);
});

test('steps never carry, functions carry by their own slope, and a curve is worked out once', () => {
  assert.equal(carryCurve('step-start'), null);
  assert.equal(carryCurve('step-end'), null);
  assert.equal(carryCurve('ease'), carryCurve('ease'));
  const square = (p) => p * p;
  const curve = carryCurve(square);
  assert.equal(carryCurve(square), curve);
  assert.ok(Math.abs(curve.slope(0.5) - 1) < 1e-6);
  // Its start slope is 0, read by a forward difference.
  assert.ok(curve.c < 1e-3, `p * p carries ${curve.c}`);
  // An unknown name eases linearly, so it carries as linear.
  assert.equal(carryCurve('no-such-curve').c, 1);
  // At its target a leg carries nothing: any speed would pass it.
  assert.equal(carriedSpeed(500, 10, 10, 200, carryCurve('linear')), 0);
  assert.equal(Math.abs(carriedSpeed(-500, 10, 10, 200, carryCurve('ease-out'))), 0);
});
