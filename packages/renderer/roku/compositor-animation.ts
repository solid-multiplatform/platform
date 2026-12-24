/**
 * Which SceneGraph curve a native run takes (until every curve is baked into
 * keyframes): a contract easing is matched to the nearest `easeFunction` name,
 * or stays on the JavaScript clock.
 */
import { bezierEasing, easingCurve } from '../common/easing.js';
import type { AnimationSettings } from './animation-types.js';

/** This backend's own names. A contract name is matched by its curve. */
const nativeEasings: Record<string, string> = {
  linear: 'linear',
  easeIn: 'inQuad', easeOut: 'outQuad', easeInOut: 'inOutQuad', quadIn: 'inQuad', quadOut: 'outQuad',
  quadInOut: 'inOutQuad', cubicIn: 'inCubic', cubicOut: 'outCubic', cubicInOut: 'inOutCubic',
};
/**
 * The curves a cubic-bezier can be matched against, by the name SceneGraph's
 * `Animation.easeFunction` takes. The device knows no other names (it has no
 * sine curves, and its fourth and fifth powers are `Quartic` and `Quintic`),
 * and a name it does not know is not an error it reports, so every key here
 * must be one of its own. `piecewise` is left out: it needs two more fields.
 */
const namedCurves: Record<string, (t: number) => number> = {
  linear: (t) => t,
  inQuad: (t) => t * t,
  outQuad: (t) => 1 - Math.pow(1 - t, 2),
  inOutQuad: (t) => inOut(t, 2),
  inCubic: (t) => Math.pow(t, 3),
  outCubic: (t) => 1 - Math.pow(1 - t, 3),
  inOutCubic: (t) => inOut(t, 3),
  inQuartic: (t) => Math.pow(t, 4),
  outQuartic: (t) => 1 - Math.pow(1 - t, 4),
  inOutQuartic: (t) => inOut(t, 4),
  inQuintic: (t) => Math.pow(t, 5),
  outQuintic: (t) => 1 - Math.pow(1 - t, 5),
  inOutQuintic: (t) => inOut(t, 5),
  inExpo: (t) => (t === 0 ? 0 : Math.pow(2, 10 * t - 10)),
  outExpo: (t) => (t === 1 ? 1 : 1 - Math.pow(2, -10 * t)),
  inOutExpo: (t) =>
    t === 0
      ? 0
      : t === 1
        ? 1
        : t < 0.5
          ? Math.pow(2, 20 * t - 10) / 2
          : (2 - Math.pow(2, -20 * t + 10)) / 2,
};

/** The curve the device plays for one of its `easeFunction` names; linear for a name it does not have. */
export function nativeCurve(name: string): (t: number) => number {
  return namedCurves[name] ?? namedCurves.linear!;
}

function inOut(t: number, power: number): number {
  return t < 0.5
    ? Math.pow(2 * t, power) / 2
    : 1 - Math.pow(-2 * t + 2, power) / 2;
}

/** The samples a match is measured on: 21 points, ends included. */
const SAMPLES = Array.from({ length: 21 }, (_, i) => i / 20);
/** A named curve within this RMS of the bezier is the same curve in practice. */
const MATCH_TOLERANCE = 0.08;
/**
 * The answer for each bezier string seen. A transition asks on every start
 * (each focus move in a list), and an app uses a handful of curves; past the
 * limit the oldest answer is dropped.
 */
const matches = new Map<string, string | undefined>();
const MATCH_LIMIT = 32;

/**
 * The named SceneGraph easing closest to a contract easing (a curve name or
 * a `cubic-bezier` string), or undefined when none is close enough. Roku's
 * `Animation` node only takes a named curve; the framework's default list
 * transitions are beziers, which used to fall back to the JavaScript clock
 * even though the render thread could run them.
 * The match is within 8% RMS over the curve, not an identity: a bezier closer
 * to no named curve stays on the JavaScript clock, where it is exact.
 */
export function nearestNativeEasing(easing: string): string | undefined {
  if (matches.has(easing)) return matches.get(easing);
  const name = matchBezier(easing);
  if (matches.size >= MATCH_LIMIT)
    matches.delete(matches.keys().next().value as string);
  matches.set(easing, name);
  return name;
}

function matchBezier(easing: string): string | undefined {
  const points = easingCurve(easing);
  if (points === null) return undefined;
  const [x1, y1, x2, y2] = points;
  // A control point outside 0..1 overshoots or anticipates on purpose. No
  // named curve does, however close the average is.
  if (y1 < 0 || y1 > 1 || y2 < 0 || y2 > 1) return undefined;
  const curve = bezierEasing(x1, y1, x2, y2);
  const samples = SAMPLES.map(curve);
  let best: string | undefined;
  let bestError = Infinity;
  for (const [name, progress] of Object.entries(namedCurves)) {
    let sum = 0;
    for (let i = 0; i < SAMPLES.length; i++) {
      const delta = samples[i]! - progress(SAMPLES[i]!);
      sum += delta * delta;
    }
    const error = Math.sqrt(sum / SAMPLES.length);
    if (error < bestError) {
      best = name;
      bestError = error;
    }
  }
  return bestError <= MATCH_TOLERANCE ? best : undefined;
}

export function compositorEasing(settings: AnimationSettings): string | undefined {
  // A spring is no SceneGraph curve: the JavaScript clock runs it.
  if (settings.delay || settings.loop || settings.repeat || settings.repeatDelay || settings.stopMethod || settings.remove || settings.spring) return;
  const easing = settings.easing ?? settings.timingFunction ?? 'linear';
  if (typeof easing !== 'string') return undefined;
  const named = nativeEasings[easing];
  if (named !== undefined) return named;
  // A curve with a scene easing name near it runs on the render thread too.
  return nearestNativeEasing(easing);
}
