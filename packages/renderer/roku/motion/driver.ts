/**
 * The device side of native motion: one `SolidMotion` node per renderer
 * (packages/platform/hosts/roku/components/SolidMotion.brs) and what is sent to
 * it.
 *
 * The renderer makes the driver and a plain Group, its `holder`, as children
 * of the root group. The driver keeps a pool of Animation + interpolator pairs
 * under the holder, so `fieldToInterp = "s12.translation"` names the app's own
 * nodes, which are plain Groups. Nothing runs per frame on either side: JS
 * sends one request per transaction, after that transaction's node writes,
 * and the device sends one report per callback that saw pairs end.
 *
 * Each op of a start carries its own keys: the device computes, per component
 * of the field (translation x and y, or opacity),
 *
 *   keyValue[i] = to + (start - to) * a[i] + v * b[i]
 *
 * where `start` is `from`, or the live field value plus `shift` when JS does
 * not know it. A component with no `a` holds its start. The device keeps no
 * curve and no clock: what needs JS knowledge (a component that goes on under
 * a new op, two runs on one field) is composed here (`startOp`).
 */
import { createElement, insertNode, setProp } from '@roku-sdk/solid';
import { playedAt, type BakedCurve } from './curve.js';

/** One component of a field in an op. Arrays are over the op's keys. */
export interface Comp {
  to?: number;
  /** Absent: the live value (plus `shift`). */
  from?: number;
  shift?: number;
  /** Units per second for `b`. */
  v?: number;
  /** Absent: the component holds its start. */
  a?: readonly number[];
  b?: readonly number[];
  clamp?: readonly [number, number];
}

export type FieldKind = 'f' | 'v2';

export type Op =
  | { o: 'start'; r: number; id: string; field: string; kind: FieldKind; key: readonly number[]; ms: number; loop: boolean; comps: Comp[] }
  | { o: 'set'; id: string; field: string; kind: FieldKind; comps: Comp[] }
  | { o: 'stop' | 'pause' | 'resume'; id: string; field: string }
  | { o: 'forget'; ids: string[] };

export interface MotionReport {
  s?: number;
  /** The ops (their `r`) whose pair reached its end. */
  done?: number[];
}

/** The keys of an op that composes runs with different keys are at most this many. */
export const MAX_OP_KEYS = 480;

/**
 * An op that plays a loop beside runs that end goes on this long (ms) after
 * the last of them, so that the loop has not stopped when its own op, sent at
 * that end, arrives.
 */
const LOOP_TAIL_MS = 250;

const OPACITY: readonly [number, number] = Object.freeze([0, 1] as const);

export class MotionDriver {
  readonly node: any;
  readonly holder: any;
  private serial = 0;
  /** The request written in this transaction: a second drain before it commits adds to it. */
  private open: { s: number; ops: Op[] } | null = null;
  private readonly close = () => {
    this.open = null;
  };

  constructor(root: any, onReport: (report: MotionReport) => void) {
    this.holder = createElement('group');
    this.node = createElement('SolidMotion');
    insertNode(root, this.holder);
    insertNode(root, this.node);
    setProp(this.node, 'holder', this.holder);
    setProp(this.node, 'onReport', onReport);
  }

  /**
   * Sends `ops` after what this transaction wrote so far. One request per
   * transaction: a second send in it writes the request again with every op,
   * and the device runs each op once (it skips the ops of a serial it ran).
   */
  send(ops: Op[]): void {
    const open = this.open;
    if (open === null) {
      this.open = { s: ++this.serial, ops };
      void Promise.resolve().then(this.close);
      setProp(this.node, 'request', { s: this.serial, ops });
      return;
    }
    // A new array: the request already written keeps its own.
    open.ops = open.ops.concat(ops);
    setProp(this.node, 'request', { s: open.s, ops: open.ops });
  }
}

// ---- encoding ------------------------------------------------------------------

/** A held component: a known value, or (NaN) the device's own, moved by `shift`. */
export const heldComp = (value: number, shift: number): Comp => (value === value ? { from: value } : shift !== 0 ? { shift } : {});

/**
 * One run in a start, in device space: the field value is
 * `to + (from - to) * A(t) + v * B(t)` over its baked curve.
 */
export interface Track {
  readonly curve: BakedCurve;
  readonly to: number;
  /** Where it starts when JS knows it; NaN: the live value (plus `shift`). */
  readonly from: number;
  /** from - to, as JS estimates it (also when `from` is the live value). */
  readonly d: number;
  readonly v: number;
  /** ms of its timeline played when the op starts: 0 for a run that starts with it. */
  readonly elapsed: number;
  /** It goes on from where the device has it (it started before this op) and ends where JS has it end. */
  readonly goesOn: boolean;
  /** Added to the live value: the change of the field's map since the device got it (R10). */
  readonly shift: number;
  /** ms of its timeline left (Infinity for a loop). */
  readonly rest: number;
}

export interface Start {
  key: readonly number[];
  ms: number;
  loop: boolean;
  comps: Comp[];
}

/**
 * The start op of a field from its components: a track for each that moves,
 * a held value (NaN: the device's own, plus its shift) for the rest.
 *
 * Runs that start together on one curve play its own keys. Otherwise the op
 * plays over the longest time left, on the union of every track's own keys
 * (so no curve is sampled at another's sparser keys), each track holding
 * where it ends. A track that goes on starts from the device's value, plus
 * its R10 shift, and follows its own curve from where JS estimates it is; the
 * difference between the two fades out over its rest (a time shift of the
 * JS-to-device latency, one or two frames). A loop alone (or beside held
 * values) is one lap, from where it is, and two loops are the laps after which
 * both start again; two that do not meet soon play the longer's lap, and the
 * field is composed again at its report. Beside a run with an end a loop is
 * played out past that end (LOOP_TAIL_MS), and the field is composed again
 * then.
 */
export function startOp(tracks: readonly (Track | undefined)[], holds: readonly number[], shifts: readonly number[], opacity: boolean): Start {
  const n = tracks.length;
  const clamp = opacity ? OPACITY : undefined;
  let first: Track | undefined;
  let shared = true;
  for (let i = 0; i < n; i++) {
    const track = tracks[i];
    if (track === undefined) continue;
    if (first === undefined) first = track;
    else if (track.curve !== first.curve) shared = false;
    if (track.goesOn) shared = false;
  }
  const comps: Comp[] = [];
  if (shared) {
    // Every run starts now, on one curve: its keys as baked.
    const curve = first!.curve;
    for (let i = 0; i < n; i++) {
      const track = tracks[i];
      comps.push(track === undefined ? heldComp(holds[i]!, shifts[i]!) : fresh(track, curve.a, curve.b, clamp));
    }
    return { key: curve.key, ms: curve.ms, loop: curve.loop, comps };
  }
  // The op's length: the longest rest of a run that ends; else a lap (of two
  // loops, the time after which both start one).
  let span = 0;
  let lap = 0;
  let closes = true;
  for (let i = 0; i < n; i++) {
    const track = tracks[i];
    if (track === undefined) continue;
    const ms = track.curve.ms;
    if (track.rest < Infinity) span = Math.max(span, track.rest);
    else if (lap === 0) lap = ms;
    else {
      const both = commonLap(lap, ms);
      closes = both > 0;
      lap = closes ? both : Math.max(lap, ms);
    }
  }
  const loop = span === 0 && closes;
  if (span === 0) span = lap;
  else if (lap > 0) span += LOOP_TAIL_MS;
  const times = unionTimes(tracks, span);
  const m = times.length;
  const key = times.map((t) => t / span);
  for (let i = 0; i < n; i++) {
    const track = tracks[i];
    if (track === undefined) {
      comps.push(heldComp(holds[i]!, shifts[i]!));
      continue;
    }
    const a: number[] = [];
    const b: number[] = [];
    if (!track.goesOn || loop) {
      // Its own curve from where it is: absolute when the op loops (a lap
      // must close on itself).
      for (let j = 0; j < m; j++) {
        const at = playedAt(track.curve, track.elapsed + times[j]!);
        a.push(at.a);
        b.push(at.b);
      }
      const comp = fresh(track, a, b, clamp);
      if (track.goesOn) comp.from = track.to + track.d;
      comps.push(comp);
      continue;
    }
    // Goes on from the device's value: g is the run's offset from `to`, and
    // the device's difference from JS's estimate (start - to - g0) fades out
    // linearly over the run's rest.
    const fade = Math.min(track.rest, span);
    let g0 = 0;
    for (let j = 0; j < m; j++) {
      const at = playedAt(track.curve, track.elapsed + times[j]!);
      const g = track.d * at.a + track.v * at.b;
      if (j === 0) g0 = g;
      const w = Math.max(0, 1 - times[j]! / fade);
      a.push(w);
      b.push(g - g0 * w);
    }
    const comp: Comp = { to: track.to, v: 1, a, b };
    if (track.shift !== 0) comp.shift = track.shift;
    if (clamp !== undefined) comp.clamp = clamp;
    comps.push(comp);
  }
  return { key, ms: span, loop, comps };
}

function fresh(track: Track, a: readonly number[], b: readonly number[] | null, clamp: readonly [number, number] | undefined): Comp {
  const comp: Comp = { to: track.to, v: track.v, a };
  if (track.from === track.from) comp.from = track.from;
  else if (track.shift !== 0) comp.shift = track.shift;
  if (b !== null) comp.b = b;
  if (clamp !== undefined) comp.clamp = clamp;
  return comp;
}

/** The least time that is a whole number of laps of `p` and of `q` ms, or 0 when it is over 16 of the longer. */
function commonLap(p: number, q: number): number {
  let a = p;
  let b = q;
  while (b > 1e-6) [a, b] = [b, a % b];
  const both = (p / a) * q;
  return both <= 16 * Math.max(p, q) ? both : 0;
}

/**
 * The key times (ms from the op's start, increasing, 0 and `span` included)
 * of every track over the op: each one's own keys, and the end of each that
 * ends before the op. Where a loop starts its next lap it has two values, so
 * two keys, just before and just after. More than MAX_OP_KEYS: an even grid
 * instead.
 */
function unionTimes(tracks: readonly (Track | undefined)[], span: number): number[] {
  const times: number[] = [];
  const side = span * 5e-7;
  for (let i = 0; i < tracks.length; i++) {
    const track = tracks[i];
    if (track === undefined) continue;
    const curve = track.curve;
    const ms = curve.ms;
    if (!(ms > 0)) continue;
    const keys = curve.key;
    const start = track.elapsed;
    if (curve.loop) {
      if ((span / ms + 1) * keys.length > MAX_OP_KEYS) return grid(span);
      for (let base = Math.floor(start / ms) * ms - start; base - side < span; base += ms) {
        if (base - side > 0) times.push(base - side);
        if (base + side > 0 && base + side < span) times.push(base + side);
        for (let k = 1; k < keys.length - 1; k++) {
          const t = base + keys[k]! * ms;
          if (t > 0 && t < span) times.push(t);
        }
      }
    } else {
      for (let k = 0; k < keys.length; k++) {
        const t = keys[k]! * ms - start;
        if (t > 0 && t < span) times.push(t);
      }
      if (track.rest > 0 && track.rest < span) times.push(track.rest);
    }
    if (times.length > MAX_OP_KEYS) return grid(span);
  }
  times.sort((p, q) => p - q);
  const out = [0];
  for (let i = 0; i < times.length; i++) if (times[i]! > out[out.length - 1]!) out.push(times[i]!);
  out.push(span);
  return out.length > MAX_OP_KEYS ? grid(span) : out;
}

function grid(span: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < MAX_OP_KEYS; i++) out.push((span * i) / (MAX_OP_KEYS - 1));
  return out;
}
