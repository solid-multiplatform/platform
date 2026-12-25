// Harness A (design/verify 3.4): replays a gesture script into a scroll
// implementation on a fake clock and records what it draws on every display
// frame, as an smp-trace/1. No timers, no real time: a run is deterministic,
// so a trace is evidence and a failure reproduces.
//
// Frames come at 60, 90 or 120 Hz, optionally with one long frame in five.
// Input reaches the subject at frame boundaries, as browsers coalesce it:
// each sample on the first frame at or after its event time (scripts.mjs
// arrivals), with the clock at that frame's time and before its animation
// callbacks. The value recorded for a frame is read after them: what the
// frame draws.
import { makeTrace, type Trace } from './format.mjs';
import {
  arrivals,
  frameTimes,
  rateName,
  type FrameRate,
  type GestureScript,
  type Phase,
} from './scripts.mjs';

/** A display-frame clock the test drives: no frame runs until `advanceTo`. */
export interface FakeClock {
  now(): number;
  raf(callback: () => void): number;
  cancelRaf(id: number): void;
  /** Moves time to `t` and runs nothing: input dispatched at `t`. */
  moveTo(t: number): void;
  /** Moves time to `t` and runs the frame callbacks requested before it. */
  advanceTo(t: number): void;
  /** Time from the previous frame (`advanceTo`) to the current one. */
  frameDelta(): number;
  /** Frame callbacks requested since the clock was made. */
  requested(): number;
}

export function createFakeClock(): FakeClock {
  let time = 0;
  let frameTime = 0;
  let delta = 0;
  let next = 1;
  let requested = 0;
  const frames = new Map<number, () => void>();
  return {
    now: () => time,
    raf(callback) {
      const id = next++;
      requested++;
      frames.set(id, callback);
      return id;
    },
    cancelRaf(id) {
      frames.delete(id);
    },
    moveTo(t) {
      time = Math.max(time, t);
    },
    advanceTo(t) {
      time = Math.max(time, t);
      delta = time - frameTime;
      frameTime = time;
      // A callback requested inside this frame runs on the next one.
      const due = [...frames.values()];
      frames.clear();
      for (const callback of due) callback();
    },
    frameDelta: () => delta,
    requested: () => requested,
  };
}

/** One input sample as the subject receives it. */
export interface SubjectInput {
  /** The event's time on the digitizer's clock (ms). */
  t: number;
  /** The frame it arrived on. */
  arrival: number;
  /** The finger on the scroll axis. */
  pos: number;
  /** The finger on the other axis, for a two-axis script. */
  cross?: number;
  phase: Phase;
}

/**
 * An implementation under test. The scroll track keeps its adapters
 * (subjects/*.ts) compiling when it replaces what they adapt.
 */
export interface ScrollSubject {
  /** Content and viewport lengths on the axis, and the starting offset. */
  layout(contentExtent: number, viewportExtent: number, start: number): void;
  input(e: SubjectInput): void;
  /** The offset drawn now. */
  read(): number;
  /** The cross axis's offset drawn now (two-axis subjects only). */
  readCross?(): number;
  /** Nothing moves and nothing is scheduled. */
  resting(): boolean;
}

export interface RunOptions extends FrameRate {
  clock: FakeClock;
  /** Name of the subject in the trace. */
  subject: string;
  /** Record the cross axis too (the subject must implement readCross). */
  cross?: boolean;
  /** Frames to keep recording once the subject rests (default 3). */
  tail?: number;
  /** Longest run after the last input, in ms (default 10 s). */
  limit?: number;
}

export interface Run {
  /** The scroll axis. */
  trace: Trace;
  /** The other axis, when `cross` was asked. */
  crossTrace?: Trace;
  /**
   * Frame callbacks requested from the first resting frame on: a scroller
   * at rest schedules nothing (0).
   */
  idleFrameRequests: number;
}

/**
 * Plays `script` into `subject` frame by frame and records the drawn offset.
 * Samples are on the script's clock (anchor `start`); events name the
 * arrival of each down and release and the first resting frame.
 */
export function runScrollScript(
  subject: ScrollSubject,
  script: GestureScript,
  o: RunOptions,
): Run {
  const rate: FrameRate = { hz: o.hz, drops: o.drops ?? null };
  const last = script.samples[script.samples.length - 1]?.t ?? 0;
  const limit = last + (o.limit ?? 10_000);
  const frames = frameTimes(rate, limit + 1000);
  const when = arrivals(script, frames);
  let atRest = -1;
  subject.layout(
    script.layout.content,
    script.layout.viewport,
    script.layout.start,
  );
  const samples: [number, number][] = [];
  const cross: [number, number][] = [];
  const events: [number, string][] = [];
  const lastArrival = when[when.length - 1] ?? 0;
  let next = 0;
  let quiet = 0;
  let rested = false;
  for (const frame of frames) {
    o.clock.moveTo(frame);
    while (next < script.samples.length && (when[next] ?? Infinity) <= frame) {
      const x = script.samples[next]!;
      if (x.phase === 'down') events.push([frame, 'down']);
      else if (x.phase === 'up') events.push([frame, 'release']);
      else if (x.phase === 'cancel') events.push([frame, 'cancel']);
      subject.input({
        t: x.t,
        arrival: frame,
        pos: x.pos,
        cross: x.cross,
        phase: x.phase,
      });
      next++;
    }
    o.clock.advanceTo(frame);
    samples.push([frame, subject.read()]);
    if (o.cross) cross.push([frame, subject.readCross?.() ?? NaN]);
    if (frame < lastArrival) continue;
    if (subject.resting()) {
      if (!rested) {
        events.push([frame, 'rest']);
        atRest = o.clock.requested();
      }
      rested = true;
      if (++quiet > (o.tail ?? 3)) break;
    } else quiet = 0;
    if (frame > limit) break;
  }
  const meta = {
    harness: 'A',
    hz: rate.hz,
    drops: rate.drops,
    ...script.layout,
  };
  const id = `${script.id}@${rateName(rate)}`;
  const base = {
    source: 'impl' as const,
    subject: o.subject,
    script: script.id,
    unit: 'u' as const,
    anchor: 'start',
    events,
  };
  return {
    trace: makeTrace({ ...base, id, samples, meta }),
    crossTrace: o.cross
      ? makeTrace({
          ...base,
          id: `${id}:cross`,
          samples: cross,
          meta: { ...meta, track: 'cross' },
        })
      : undefined,
    idleFrameRequests: atRest < 0 ? NaN : o.clock.requested() - atRest,
  };
}
