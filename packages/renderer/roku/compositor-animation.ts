import { Events } from './events.js';
import { bezierEasing, easingCurve } from '../common/easing.js';
import type { AnimationSettings } from './animation.js';
import { LOST_REPORT_MARGIN_MS, nowMs } from './motion/flight.js';
import type { Flight, FlightRun } from './motion/flight.js';

let nextMotionSerial = 0;

export type MotionKey = 'x' | 'y' | 'alpha';
export type MotionAction = 'start' | 'pause' | 'resume' | 'stop';
export type MotionFeedback = { serial: number; state: string; value: number };
export interface MotionSink {
  prepare?(): void;
  /** `from`, when given, is where a `start` begins; otherwise it begins from what is on screen. */
  send(action: MotionAction, serial: number, target: number, duration: number, easing: string, reply: (feedback: MotionFeedback) => void, from?: number): void;
  dispose(): void;
}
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

export class CompositorAnimation extends Events implements FlightRun {
  readonly nativeClock = true;
  value: number;
  target: number;
  private initial: number;
  private serial = 0;
  private state: 'scheduled' | 'running' | 'paused' | 'stopped' = 'scheduled';
  private removed = false;
  /** When the current run began, for `progress`; the render thread reports no frames. Moved on by a pause. */
  private began = 0;
  private pausedAt = 0;
  private runDuration = 0;
  /** The renderer's runs in flight, which this animation's runs join while the render thread plays them. */
  private flight: Flight | null = null;
  /** The animated prop, for the ROKU_MOTION_LOST line. */
  private prop = '';

  constructor(value: number, target: number, private duration: number, private easing: string,
    private publish: (value: number) => void, private sink: MotionSink) {
    super();this.value = value;this.initial = value;this.target = target;
  }
  /**
   * Puts this animation's runs in the renderer's flight registry (the
   * renderer does it for the animations its host makes), under `prop`'s name.
   * A run in flight holds the renderer's 'idle', and one whose end report is
   * lost ends at its deadline.
   */
  fly(flight: Flight, prop: string): this {
    this.flight = flight;this.prop = prop;
    return this;
  }
  get running() { return this.state === 'running'; }
  get done() { return this.state === 'stopped' || this.removed; }
  /**
   * How much of the run has gone by, by the clock: the render thread runs
   * it and reports only its end. An estimate; 0 while paused.
   */
  get progress(): number {
    if (!this.running || this.runDuration <= 0) return 0;
    const elapsed = (nowMs() - this.began) / this.runDuration;
    return elapsed < 0 ? 0 : elapsed > 1 ? 1 : elapsed;
  }
  /** The speed now, in units per second, from the device curve at `progress`: an estimate. */
  get velocity(): number {
    const curve = namedCurves[this.easing];
    const progress = this.progress;
    if (!curve || progress <= 0 || progress >= 1) return 0;
    const slope = (curve(Math.min(1, progress + 0.001)) - curve(Math.max(0, progress - 0.001))) / 0.002;
    return ((this.target - this.value) * slope * 1000) / this.runDuration;
  }
  start(): this {
    if (this.removed || this.state === 'stopped') return this;
    if (this.state === 'paused') return this.resume();
    if (this.state === 'running') return this;
    return this.begin(this.target, this.duration);
  }
  /** Plays the run again from the value it first began at, as a JavaScript-clock run does. */
  replay(): this {
    if (this.removed) return this;
    this.value = this.initial;this.publish(this.initial);
    return this.begin(this.target, this.duration, this.initial);
  }
  private begin(target: number, duration: number, from?: number): this {
    this.target = target;this.state = 'running';this.sink.prepare?.();
    // NaN too, as on the JavaScript clock: a run with no end would hold idle.
    if (!(duration > 0)) {
      // An immediate run is over before the render thread can report it; write
      // the value now so callers observe it synchronously, and let the sink
      // apply the same value on the render thread.
      this.value = target;this.publish(target);
      this.send('start', 0);this.emit('start');
      this.end('finish');
      return this;
    }
    // The JS node keeps the value it started from while the render thread
    // animates; the component reports the final value when it stops. Publishing
    // the target here would make layout and hit-testing jump to the end.
    this.began = nowMs();this.runDuration = duration;
    this.send('start', duration, from);
    this.flight?.add(this, this.began + duration + LOST_REPORT_MARGIN_MS);
    this.emit('start');
    return this;
  }
  private send(action: MotionAction, duration = this.duration, from?: number) {
    const serial = ++nextMotionSerial;this.serial = serial;
    this.sink.send(action, serial, this.target, duration, this.easing, feedback => {
      if (this.removed || feedback.serial !== this.serial || serial !== this.serial) return;
      if (feedback.state === 'paused' || feedback.state === 'stopped') {
        this.value = feedback.value;this.publish(feedback.value);
      }
      if (feedback.state === 'stopped' && this.state !== 'stopped') this.end('finish');
    }, from);
  }
  /**
   * The run is over: `event` tells the controller, then the run leaves
   * flight, unless a listener has started it again.
   */
  private end(event: 'finish' | 'stop') {
    this.state = 'stopped';
    this.emit(event);
    if (this.state === 'stopped') this.flight?.remove(this);
  }
  pause(): this {
    if (this.running) {
      this.state = 'paused';this.pausedAt = nowMs();this.send('pause');
      // Nothing moves while paused: the run is not in flight.
      this.flight?.remove(this);
    }
    return this;
  }
  resume(): this {
    if (!this.removed && this.state === 'paused') {
      this.state = 'running';this.began += nowMs() - this.pausedAt;this.send('resume');
      this.flight?.add(this, this.began + this.runDuration + LOST_REPORT_MARGIN_MS);
    }
    return this;
  }
  stop(): this {
    if (this.done) return this;
    this.state = 'stopped';this.send('stop');this.end('stop');return this;
  }
  restore(): this { if (!this.removed) this.begin(this.initial, 0);return this; }
  retarget(target: number): this { if (!this.removed) this.begin(target, this.duration);return this; }
  tick(_delta: number): boolean { return !this.done; }
  remove() { if (this.removed) return;this.removed = true;this.serial++;this.sink.dispose();this.end('stop'); }
  /**
   * The render thread never reported the end of this run (its deadline
   * passed): the run ends at its target, the prop goes back to the JS flush,
   * and the loss is logged. A report that still comes is ignored.
   */
  expire(): void {
    if (this.state !== 'running') return;
    console.warn('ROKU_MOTION_LOST ' + this.prop);
    this.serial++;this.sink.dispose();
    this.value = this.target;this.publish(this.target);
    this.end('finish');
  }
}
