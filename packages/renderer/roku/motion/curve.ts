/**
 * The curves of native runs: every timing a run can have, baked into the keys
 * SceneGraph's Animation plays with `easeFunction = "linear"`, and read back
 * by JavaScript at any time without asking the device.
 *
 * A run's value, in each unit it moves (motion/channel.ts), is
 *
 *   value = to + (from - to) * A + v * B
 *
 * where A and B depend on time only (common/spring.ts generalized): one baked
 * curve serves every start, target and speed, and the device computes its key
 * values from the run's own `from`, `to` and `v`.
 *
 * The timeline is the JavaScript stepper's (roku/animation.ts), leg for leg:
 * - `delay` holds at the start before the first play, before every lap of a
 *   loop and before the way back of `stopMethod: 'reverse'`;
 * - `repeat` plays N times, each after `repeatDelay` held where the last play
 *   ended; a play after a forward one starts again from the start (a jump);
 * - the way back follows the way out mirrored (A becomes 1 - A, B stays);
 * - a loop is one lap (delay, forward, and with reverse the wait and the way
 *   back) that the device repeats (`Animation.repeat`); `repeat: Infinity`
 *   is a loop whose lap ends with `repeatDelay` held where the play ended
 *   (exact without a `delay`: with one, every lap waits it, where the
 *   stepper waits it once).
 *
 * A forward play is `A = 1 - E(p)` for an easing E at progress p; an eased run
 * that carries a speed adds the Hermite term (common/carry.ts:
 * `A += c H(p)`, `B = (T / 1000) H(p)`); a spring is `A = a(t)`, `B = b(t)`
 * (common/spring.ts), cut to the target at the run's own rest time.
 *
 * Keys: the forward play is sampled once, every ms (at most 2000 samples), in
 * increasing progress, so a function easing is called once per sample, only
 * here, and only with progress in 0..1. The samples are simplified greedily
 * (a sample goes when the segment over it stays within `EPSILON` of it, in A
 * and, relative to its largest value, in B), then laid out on the timeline. Linear and the steps are exact
 * without sampling. A jump (a step easing, a spring's cut, the restart of a
 * repeat) is two keys 1e-6 of the timeline apart. At most 240 keys: a
 * timeline of many plays is simplified more loosely until it fits, or until
 * every play is one segment (past 120 plays it cannot fit, and has more).
 *
 * Reads (`basesAt`) are analytic for names, beziers and springs, and use the
 * baked table for a function easing: a getter never calls app code.
 */
import { easingFunction, type Easing } from '../../common/easing.js';
import { Spring, springPhysics, type SpringSpec } from '../../common/spring.js';
import { carriedSpeed, carryCurve, hermite, hermiteSlope, type CarryCurve } from '../../common/carry.js';
import { resolveEasing } from '../animation-easing.js';

/** A spring of a timing: its solver, and its physics for the cache. */
export interface TimingSpring {
  readonly solver: Spring;
  readonly id: string;
  /** The speed a run starts at from rest: the settings' `velocity`, units per second. */
  readonly velocity: number;
}

export interface Timing {
  /** ms */
  readonly delay: number;
  /** One play, ms: the settings' duration, or a spring's rest time for this run. */
  readonly duration: number;
  /** How many plays, 1 or more (`repeat`); Infinity for `repeat: Infinity`, which loops. */
  readonly plays: number;
  /** ms */
  readonly repeatDelay: number;
  readonly reverse: boolean;
  readonly loop: boolean;
  /** As given: a name, a `cubic-bezier()` string or a function. Not used by a spring. */
  readonly easing: string | Easing | undefined;
  readonly spring: TimingSpring | null;
  /** An eased play that carries a speed: its bases have the Hermite term. */
  readonly carry: boolean;
}

export interface BakedCurve {
  /** Key times in [0, 1], increasing. */
  readonly key: readonly number[];
  /** value = to + (from - to) * a[i] + v * b[i]; a[0] = 1, b[0] = 0. */
  readonly a: readonly number[];
  /** Seconds (v is units per second); null when every b is 0. */
  readonly b: readonly number[] | null;
  /** The device Animation's length: one lap of a loop, the whole timeline otherwise. */
  readonly ms: number;
  readonly loop: boolean;
  /** A carrying run's carry record (its `c` and `k`); null otherwise. */
  readonly carry: CarryCurve | null;
  /** A where the timeline ends (0: at the target; 1: back at the start); B is 0 there. */
  readonly end: number;
  /** A where a forward play ends. */
  readonly forwardEnd: number;
}

/** The bases at one time of a timing. Written by `basesAt`; valid until its next call. */
export interface Bases {
  a: number;
  b: number;
  /** dA/dt and dB/dt, per second. */
  da: number;
  db: number;
  /** How far the current play is, 0 to 1; 0 in a wait and after the end. */
  p: number;
  /** In a play (not in a wait, not over). */
  moving: boolean;
}

/** How far a key may be from the curve it stands for, in A (and in B, relative to its largest value). */
const EPSILON = 2.5e-4;
/** The forward play is sampled every ms, with at most this many samples. */
const MAX_SAMPLES = 2000;
/** The most keys a curve has, unless it has more than 120 plays. */
export const MAX_KEYS = 240;
/** The gap between the two keys of a jump, in key time. */
const JUMP = 1e-6;
/**
 * A tolerance past which every segment fits (A and B, over their largest
 * values, stay within about 2 of each other): loosening stops there.
 */
const LOOSEST = 4;

const isStep = (easing: string | Easing | undefined) => easing === 'step-start' || easing === 'step-end';
const isLinear = (t: Timing) => t.spring === null && !t.carry && (t.easing === undefined || t.easing === 'linear');

/**
 * The carry record of an easing (common/carry.ts). A name this backend alone
 * knows (animation-easing.ts) is its function; a contract name or a
 * `cubic-bezier()` string is itself, which carry.ts solves exactly. Null for a
 * step, which never carries.
 */
export function carryOf(easing: string | Easing | undefined, resolved = resolveEasing(easing)): CarryCurve | null {
  if (typeof easing === 'string' && resolved !== easingFunction(easing)) return carryCurve(resolved);
  return carryCurve(easing);
}

export function springOf(spec: SpringSpec): TimingSpring {
  const physics = springPhysics(spec);
  return {
    solver: new Spring(physics.stiffness, physics.damping, physics.mass),
    id: physics.stiffness + '/' + physics.damping + '/' + physics.mass,
    velocity: (spec as { velocity?: number }).velocity ?? 0,
  };
}

// ---- the timeline ------------------------------------------------------------

/** A play and what follows it in a lap: forward, and with reverse the wait and the way back. */
const playMs = (t: Timing) => t.duration + (t.reverse ? t.delay + t.duration : 0);

/** One lap of a loop, ms: with `repeat: Infinity`, the wait after the play too. */
const lapMs = (t: Timing) => t.delay + playMs(t) + (t.plays === Infinity ? t.repeatDelay : 0);

/** The whole timeline, ms; Infinity for a loop, 0 for one whose lap has no length. */
export function totalMs(t: Timing): number {
  if (t.loop) return lapMs(t) > 0 ? Infinity : 0;
  return t.delay + playMs(t) + (t.plays - 1) * (t.repeatDelay + playMs(t));
}

// ---- reads ---------------------------------------------------------------------

const scratch: Bases = { a: 1, b: 0, da: 0, db: 0, p: 0, moving: false };

function hold(out: Bases, a: number): Bases {
  out.a = a;
  out.b = 0;
  out.da = 0;
  out.db = 0;
  out.p = 0;
  out.moving = false;
  return out;
}

/** The forward play at progress u (0 <= u < 1). */
function forward(t: Timing, u: number, out: Bases): Bases {
  out.p = u;
  out.moving = true;
  const spring = t.spring;
  if (spring !== null) {
    const solver = spring.solver;
    solver.sample(u * t.duration);
    out.a = solver.a;
    out.b = solver.b;
    // value = to + d a + v b; its speed is velocityOf(d, v).
    out.da = solver.velocityOf(1, 0);
    out.db = solver.velocityOf(0, 1);
    return out;
  }
  const ease = resolveEasing(t.easing);
  const curve = carryOf(t.easing, ease);
  const perSecond = 1000 / t.duration;
  const slope = curve === null ? 0 : curve.slope(u);
  out.a = 1 - ease(u);
  out.b = 0;
  out.da = -slope * perSecond;
  out.db = 0;
  if (t.carry && curve !== null) {
    const h = hermite(u);
    const dh = hermiteSlope(u);
    out.a += curve.c * h;
    out.da += curve.c * dh * perSecond;
    out.b = (t.duration / 1000) * h;
    out.db = dh;
  }
  return out;
}

/** A where a forward play ends, for a timing whose easing is no function of the app's. */
function forwardEnd(t: Timing): number {
  if (t.spring !== null) return 0;
  return 1 - resolveEasing(t.easing)(1);
}

/** Where in its timeline a run is at `ms`: a wait (its A), or a play forward or back at progress u. */
const enum Leg {
  Hold,
  Forward,
  Back,
}
let located = 0;
let holdAt = 1;

/**
 * Sets `located` (and `holdAt`) for `ms` since the start, and returns the
 * progress of the play there. `endF` is A where a forward play ends.
 */
function locate(t: Timing, ms: number, endF: number): number {
  const d = t.duration;
  const endPlay = t.reverse ? 1 - endF : endF;
  let m = ms;
  if (t.loop) {
    const lap = lapMs(t);
    m = lap > 0 ? m % lap : 0;
  }
  if (m < t.delay) {
    located = Leg.Hold;
    holdAt = 1;
    return 0;
  }
  m -= t.delay;
  const play = playMs(t);
  // The wait of a lap of `repeat: Infinity`, where the play ended.
  if (t.loop && m >= play) {
    located = Leg.Hold;
    holdAt = endPlay;
    return 0;
  }
  if (m >= play && !t.loop) {
    m -= play;
    const cycle = t.repeatDelay + play;
    const i = cycle > 0 ? Math.floor(m / cycle) : t.plays;
    if (i >= t.plays - 1) {
      located = Leg.Hold;
      holdAt = endPlay;
      return 1;
    }
    m -= i * cycle;
    if (m < t.repeatDelay) {
      located = Leg.Hold;
      holdAt = endPlay;
      return 0;
    }
    m -= t.repeatDelay;
  }
  if (m < d) {
    located = Leg.Forward;
    return m / d;
  }
  m -= d;
  if (m < t.delay || !t.reverse) {
    located = Leg.Hold;
    holdAt = endF;
    return 0;
  }
  m -= t.delay;
  if (m < d) {
    located = Leg.Back;
    return m / d;
  }
  located = Leg.Hold;
  holdAt = 1 - endF;
  return 0;
}

/**
 * The bases of `t` at `ms` since the run began: analytic for names, beziers
 * and springs, the baked table for a function easing (which is baked first if
 * it was not). Writes and returns one shared object.
 */
export function basesAt(t: Timing, ms: number): Bases {
  const out = scratch;
  const table = typeof t.easing === 'function' && t.spring === null ? bake(t) : null;
  const u = locate(t, ms > 0 ? ms : 0, table !== null ? table.forwardEnd : forwardEnd(t));
  if (table !== null) {
    const where = located;
    tableAt(table, ms, out);
    out.moving = where !== Leg.Hold;
    out.p = out.moving ? u : 0;
    return out;
  }
  if (located === Leg.Hold) return hold(out, holdAt);
  forward(t, u, out);
  if (located === Leg.Back) {
    out.a = 1 - out.a;
    out.da = -out.da;
  }
  return out;
}

/**
 * What the device plays of `curve` at `ms` since it began: A and B between its
 * keys, linearly (a loop wraps; a timeline holds its last key after its end).
 * Writes and returns the object `basesAt` returns.
 */
export function playedAt(curve: BakedCurve, ms: number): Bases {
  tableAt(curve, ms, scratch);
  return scratch;
}

/** The baked table of `curve` at `ms`, by linear interpolation, with the slopes of its segment. */
function tableAt(curve: BakedCurve, ms: number, out: Bases): void {
  const key = curve.key;
  const n = key.length;
  let f = curve.ms > 0 ? ms / curve.ms : 1;
  if (curve.loop) f -= Math.floor(f);
  if (!(f > 0)) f = 0;
  out.da = 0;
  out.db = 0;
  if (f >= key[n - 1]!) {
    out.a = curve.a[n - 1]!;
    out.b = curve.b === null ? 0 : curve.b[n - 1]!;
    return;
  }
  let low = 0;
  let high = n - 1;
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    if (key[mid]! <= f) low = mid;
    else high = mid;
  }
  const span = key[high]! - key[low]!;
  const s = span > 0 ? (f - key[low]!) / span : 1;
  const seconds = (span * curve.ms) / 1000;
  const a0 = curve.a[low]!;
  const a1 = curve.a[high]!;
  out.a = a0 + (a1 - a0) * s;
  if (seconds > 0) out.da = (a1 - a0) / seconds;
  if (curve.b === null) {
    out.b = 0;
    return;
  }
  const b0 = curve.b[low]!;
  const b1 = curve.b[high]!;
  out.b = b0 + (b1 - b0) * s;
  if (seconds > 0) out.db = (b1 - b0) / seconds;
}

// ---- baking ----------------------------------------------------------------------

/** The forward play's points: progress, A, B; several at one progress are a jump. */
interface Points {
  u: number[];
  a: number[];
  b: number[];
}

/** The forward play sampled in increasing progress: the only place a function easing is called. */
function sampleForward(t: Timing, carry: CarryCurve | null): Points {
  const d = t.duration;
  const n = Math.min(MAX_SAMPLES, Math.max(1, Math.ceil(d)));
  const u: number[] = [];
  const a: number[] = [];
  const b: number[] = [];
  const spring = t.spring;
  if (spring !== null) {
    const solver = spring.solver;
    for (let k = 0; k <= n; k++) {
      const p = k / n;
      solver.sample(p * d);
      u.push(p);
      a.push(solver.a);
      b.push(solver.b);
    }
    return { u, a, b };
  }
  const ease = resolveEasing(t.easing);
  const c = carry === null ? 0 : carry.c;
  const seconds = d / 1000;
  for (let k = 0; k <= n; k++) {
    const p = k / n;
    const h = carry === null ? 0 : hermite(p);
    u.push(p);
    a.push(1 - ease(p) + c * h);
    b.push(seconds * h);
  }
  return { u, a, b };
}

/**
 * The indices of `points` a polyline keeps so that every sample is within
 * `eps` of it in A and `epsB` in B: greedy, from the start. The segment from
 * the last kept sample `i` reaches sample `j` when its slope passes within
 * the tolerance of every sample between them, which bounds the slope from
 * below and above: the bounds are narrowed once per sample, so this is one
 * pass over the samples.
 */
function simplify(points: Points, eps: number, epsB: number): number[] {
  const { u, a, b } = points;
  const n = u.length - 1;
  const keep = [0];
  let i = 0;
  let lowA = -Infinity;
  let highA = Infinity;
  let lowB = -Infinity;
  let highB = Infinity;
  for (let j = 1; j <= n; j++) {
    let du = u[j]! - u[i]!;
    const slopeA = (a[j]! - a[i]!) / du;
    const slopeB = (b[j]! - b[i]!) / du;
    if (slopeA < lowA || slopeA > highA || slopeB < lowB || slopeB > highB) {
      // The segment ends at the last sample it reached; the next starts there.
      i = j - 1;
      keep.push(i);
      lowA = lowB = -Infinity;
      highA = highB = Infinity;
      du = u[j]! - u[i]!;
    }
    // Sample j lies between i and every later end: the slope must pass by it.
    lowA = Math.max(lowA, (a[j]! - eps - a[i]!) / du);
    highA = Math.min(highA, (a[j]! + eps - a[i]!) / du);
    lowB = Math.max(lowB, (b[j]! - epsB - b[i]!) / du);
    highB = Math.min(highB, (b[j]! + epsB - b[i]!) / du);
  }
  if (n > 0) keep.push(n);
  return keep;
}

/** The forward play's keys: the simplified samples, with the start and end jumps a step or a spring has. */
function forwardKeys(t: Timing, samples: Points | null, keep: number[] | null): Points {
  if (isLinear(t)) return { u: [0, 1], a: [1, 0], b: [0, 0] };
  if (t.easing === 'step-start' && t.spring === null) return { u: [0, 0, 1], a: [1, 0, 0], b: [0, 0, 0] };
  if (t.easing === 'step-end' && t.spring === null) return { u: [0, 1, 1], a: [1, 1, 0], b: [0, 0, 0] };
  const out: Points = { u: [], a: [], b: [] };
  const s = samples!;
  const k = keep!;
  // The run starts where it is: a curve that does not (a function with f(0) > 0) jumps at once.
  if (Math.abs(s.a[0]! - 1) > EPSILON / 4 || s.b[0] !== 0) {
    out.u.push(0);
    out.a.push(1);
    out.b.push(0);
  }
  for (let i = 0; i < k.length; i++) {
    out.u.push(s.u[k[i]!]!);
    out.a.push(s.a[k[i]!]!);
    out.b.push(s.b[k[i]!]!);
  }
  // A spring is cut at its rest time: there it lands on its target.
  if (t.spring !== null) {
    const last = out.a.length - 1;
    if (out.a[last] !== 0 || out.b[last] !== 0) {
      out.u.push(1);
      out.a.push(0);
      out.b.push(0);
    }
  }
  return out;
}

/** Times (ms), A and B of a whole timeline; several keys at one time are a jump. */
class Timeline {
  t: number[] = [];
  a: number[] = [];
  b: number[] = [];
  /** Adds a key, unless it repeats the last one. */
  push(t: number, a: number, b: number): void {
    const n = this.t.length - 1;
    if (n >= 0 && this.t[n] === t && this.a[n] === a && this.b[n] === b) return;
    this.t.push(t);
    this.a.push(a);
    this.b.push(b);
  }
  /** Holds the last value for `ms`. */
  wait(ms: number): void {
    if (!(ms > 0)) return;
    const n = this.t.length - 1;
    this.push(this.t[n]! + ms, this.a[n]!, this.b[n]!);
  }
  /** A play from the last time: forward, or back (A mirrored). */
  play(keys: Points, duration: number, back: boolean): void {
    const start = this.t[this.t.length - 1]!;
    for (let i = 0; i < keys.u.length; i++) {
      const a = keys.a[i]!;
      this.push(start + keys.u[i]! * duration, back ? 1 - a : a, keys.b[i]!);
    }
  }
}

function lay(t: Timing, keys: Points): Timeline {
  const line = new Timeline();
  line.push(0, 1, 0);
  const plays = t.loop ? 1 : t.plays;
  for (let i = 0; i < plays; i++) {
    if (i === 0) line.wait(t.delay);
    else line.wait(t.repeatDelay);
    line.play(keys, t.duration, false);
    if (t.reverse) {
      line.wait(t.delay);
      line.play(keys, t.duration, true);
    }
  }
  if (t.loop && t.plays === Infinity) line.wait(t.repeatDelay);
  return line;
}

/** Key times in 0..1, increasing: the keys of a jump are spread `JUMP` apart (less where keys are closer). */
function normalize(times: number[], total: number): number[] {
  const n = times.length;
  const key = times.map((time) => (total > 0 ? time / total : 0));
  let gap = Infinity;
  for (let i = 1; i < n; i++) {
    const g = key[i]! - key[i - 1]!;
    if (g > 0 && g < gap) gap = g;
  }
  const step = Math.min(JUMP, gap / 4);
  for (let i = 1; i < n; i++) if (key[i]! <= key[i - 1]!) key[i] = key[i - 1]! + step;
  // A jump at the very end spreads back from 1.
  if (key[n - 1]! > 1) {
    key[n - 1] = 1;
    for (let i = n - 2; i >= 0 && key[i]! >= key[i + 1]!; i--) key[i] = key[i + 1]! - step;
  }
  key[0] = 0;
  return key;
}

function build(t: Timing): BakedCurve {
  const carry = t.carry && t.spring === null ? carryOf(t.easing) : null;
  const exact = isLinear(t) || (t.spring === null && isStep(t.easing));
  const samples = exact ? null : sampleForward(t, carry);
  let maxB = 0;
  if (samples !== null) for (const value of samples.b) maxB = Math.max(maxB, Math.abs(value));
  let eps = EPSILON;
  let keys: Points;
  let line: Timeline;
  for (;;) {
    const keep = samples === null ? null : simplify(samples, eps, eps * maxB);
    keys = forwardKeys(t, samples, keep);
    line = lay(t, keys);
    if (line.t.length <= MAX_KEYS || keep === null || keep.length <= 2 || eps > LOOSEST) break;
    eps *= 1.25;
  }
  const total = line.t[line.t.length - 1]!;
  const zeroB = line.b.every((value) => value === 0);
  return {
    key: normalize(line.t, total),
    a: line.a,
    b: zeroB ? null : line.b,
    ms: total,
    loop: t.loop,
    carry,
    end: line.a[line.a.length - 1]!,
    forwardEnd: keys.a[keys.a.length - 1]!,
  };
}

// ---- the cache -----------------------------------------------------------------

/** Curves by timing; an app uses a handful. Past the limit the oldest goes. */
const byName = new Map<string, BakedCurve>();
const NAME_LIMIT = 64;
/** Curves of a function easing, by function and then by the rest of the timing. */
const byFunction = new WeakMap<Easing, Map<string, BakedCurve>>();
const FUNCTION_LIMIT = 16;

function timingKey(t: Timing): string {
  return (
    t.duration + '|' + t.delay + '|' + t.plays + '|' + t.repeatDelay + '|' +
    (t.reverse ? 1 : 0) + (t.loop ? 1 : 0) + (t.carry ? 1 : 0) + '|' +
    (t.spring !== null ? 's' + t.spring.id : typeof t.easing === 'function' ? 'f' : 'e' + (t.easing ?? 'linear'))
  );
}

/**
 * Stands in the cache for a curve being baked, and is what a read of it gets
 * meanwhile (a function easing that reads a node under a run of its own
 * curve): the start, held.
 */
const BAKING: BakedCurve = { key: [0, 1], a: [1, 1], b: null, ms: 0, loop: false, carry: null, end: 1, forwardEnd: 1 };

/** The curve of `t`, cached by its timing (a function easing by identity). The only caller of a function easing. */
export function bake(t: Timing): BakedCurve {
  const name = timingKey(t);
  const fn = typeof t.easing === 'function' && t.spring === null ? t.easing : null;
  let table: Map<string, BakedCurve>;
  let limit: number;
  if (fn !== null) {
    let found = byFunction.get(fn);
    if (found === undefined) byFunction.set(fn, (found = new Map()));
    table = found;
    limit = FUNCTION_LIMIT;
  } else {
    table = byName;
    limit = NAME_LIMIT;
  }
  const cached = table.get(name);
  if (cached !== undefined) return cached;
  if (table.size >= limit) table.delete(table.keys().next().value as string);
  table.set(name, BAKING);
  let curve: BakedCurve;
  try {
    curve = build(t);
  } catch (error) {
    table.delete(name);
    throw error;
  }
  table.set(name, curve);
  return curve;
}

// ---- a call's settings -------------------------------------------------------------

/** What a run of one prop starts with: its timing and the speed in its bases (`v`, units per second). */
export interface RunPlan {
  readonly timing: Timing;
  readonly v: number;
}

/** The settings of an `animate()` or `animateProp()` call, resolved once for every run of it. */
export class Motion {
  readonly delay: number;
  readonly duration: number;
  readonly plays: number;
  readonly repeatDelay: number;
  readonly reverse: boolean;
  readonly loop: boolean;
  readonly easing: string | Easing | undefined;
  readonly spring: TimingSpring | null;

  constructor(settings: {
    duration?: number;
    delay?: number;
    easing?: string | Easing;
    timingFunction?: string | Easing;
    loop?: boolean;
    repeat?: number;
    repeatDelay?: number;
    stopMethod?: 'reverse' | false;
    spring?: SpringSpec;
  }) {
    // As the JavaScript stepper reads them (roku/animation.ts); a time that is
    // no finite number is none.
    const ms = (value: number | undefined) => {
      const n = Number(value);
      return n > 0 && n < Infinity ? n : 0;
    };
    this.duration = ms(settings.duration);
    this.delay = ms(settings.delay);
    this.repeatDelay = ms(settings.repeatDelay);
    const repeat = Number(settings.repeat) || 0;
    this.loop = !!settings.loop || repeat === Infinity;
    // A loop plays one lap; `repeat: Infinity` loops with `repeatDelay` after each play.
    this.plays = settings.loop ? 1 : repeat === Infinity ? Infinity : 1 + Math.ceil(Math.max(0, repeat - 1));
    this.reverse = settings.stopMethod === 'reverse';
    this.easing = settings.easing ?? settings.timingFunction;
    this.spring = settings.spring ? springOf(settings.spring) : null;
  }

  /** A run's play may carry the speed of a run it took its prop from: it does not loop, repeat, turn round or wait. */
  get carries(): boolean {
    return !this.loop && this.plays === 1 && !this.reverse && this.delay <= 0;
  }

  /**
   * The timing of a run from `from` to `to` that takes its prop from a run
   * going at `carried` units per second (NaN: from none, or from one not
   * under way): a spring starts at that speed (else at its settings'
   * `velocity`) and lasts until it rests within `rest`; an eased play carries
   * it through the Hermite term, capped toward its target (common/carry.ts).
   */
  plan(from: number, to: number, carried: number, rest: number): RunPlan {
    const speed = this.carries && carried === carried ? carried : NaN;
    const spring = this.spring;
    if (spring !== null) {
      const v = speed === speed ? speed : spring.velocity;
      return { timing: this.timing(spring.solver.restTime(from - to, v, rest), false), v };
    }
    if (speed !== speed || this.duration <= 0 || isStep(this.easing)) return { timing: this.timing(this.duration, false), v: 0 };
    const timing = this.timing(this.duration, true);
    // The bake has the curve's carry record (calling a function easing there, if any).
    return { timing, v: carriedSpeed(speed, from, to, this.duration, bake(timing).carry!) };
  }

  private timing(duration: number, carry: boolean): Timing {
    return {
      delay: this.delay,
      duration,
      plays: this.plays,
      repeatDelay: this.repeatDelay,
      reverse: this.reverse,
      loop: this.loop,
      easing: this.easing,
      spring: this.spring,
      carry,
    };
  }
}
