/**
 * The controller of one native run: the props of one `animate()` or
 * `animateProp()` that the render thread plays (motion/channel.ts has the
 * rules). It implements the scene contract's controller, and is returned as
 * it is when every prop of the call runs natively; when some run on the
 * JavaScript clock, the Animator's AnimationController holds it as one entry
 * (start, resume, replay, stop, pause, restore, retarget, remove; 'finish' and
 * 'stop' events).
 */
import { Events } from '../events.js';
import { nativeCurve } from '../compositor-animation.js';
import type { RokuNode } from '../node.js';
import type { FlightRun } from './flight.js';
import type { Leg, MotionKey, MotionSystem } from './channel.js';

type State = 'stopped' | 'running' | 'paused';

export class RokuMotionController extends Events implements FlightRun {
  readonly nativeClock = true;
  state: State = 'stopped';
  /** The device's curve for `easing`. */
  readonly eased: (p: number) => number;
  /** The run's legs, one per prop, while it plays; attached or not. */
  private legs: Leg[] = [];
  /** The values the props had when the run began, for restore() and a replay. */
  private initial: Partial<Record<MotionKey, number>> = {};
  /** A run has ended: start() plays it again. */
  private over = false;
  /** Turn clock of the flush that sent the start; undefined until then. */
  private t0: number | undefined = undefined;
  /** When the estimate stopped moving: a pause, or the renderer's. */
  private heldAt: number | undefined = undefined;
  private suspended = false;
  private inFlight = false;
  private waiters: (() => void)[] | null = null;

  constructor(
    private readonly system: MotionSystem,
    readonly node: RokuNode,
    private readonly targets: { key: MotionKey; to: number }[],
    /** ms; NaN and below 0 are 0. */
    readonly duration: number,
    /** The device's easeFunction name. */
    readonly easing: string,
  ) {
    super();
    this.eased = nativeCurve(easing);
    for (const { key } of targets) this.initial[key] = node[key];
  }

  /** The start went out. */
  get sent(): boolean {
    return this.t0 !== undefined;
  }

  /** The device may play it: started, not paused, not held by the renderer. */
  get playing(): boolean {
    return this.state === 'running' && !this.suspended;
  }

  get running(): boolean {
    return this.state === 'running';
  }

  get done(): boolean {
    return this.over;
  }

  /** Where the run is, 0 to 1, at `now` on the turn clock. */
  fraction(now: number): number {
    if (this.t0 === undefined || !(this.duration > 0)) return 0;
    const at = this.heldAt ?? now;
    const p = (at - this.t0) / this.duration;
    return p < 0 ? 0 : p > 1 ? 1 : p;
  }

  get progress(): number {
    if (this.state === 'stopped') return 0;
    return this.fraction(this.system.now());
  }

  /** Of the first prop, in its units per second, from the curve: 0 unless the run is under way. */
  get velocity(): number {
    const leg = this.legs[0];
    if (this.state !== 'running' || this.suspended || leg === undefined || !this.sent) return 0;
    const p = this.fraction(this.system.now());
    if (p <= 0 || p >= 1) return 0;
    const h = 0.001;
    const slope = (this.eased(Math.min(1, p + h)) - this.eased(Math.max(0, p - h))) / (Math.min(1, p + h) - Math.max(0, p - h));
    return ((leg.to - leg.from) * slope * 1000) / this.duration;
  }

  // ---- the controller ---------------------------------------------------------

  start(): this {
    if (this.state === 'paused') return this.resume();
    if (this.state === 'running') return this;
    return this.begin(this.over);
  }

  /** Plays the run again from the values it began at. */
  replay(): this {
    if (this.node.destroyed) return this;
    this.release();
    return this.begin(true);
  }

  stop(): this {
    if (this.over) return this;
    this.release();
    return this.end('stop');
  }

  pause(): this {
    if (this.state !== 'running') return this;
    this.state = 'paused';
    this.hold(true, true);
    return this;
  }

  resume(): this {
    if (this.state !== 'paused') return this;
    this.state = 'running';
    this.hold(false, true);
    return this;
  }

  /** Ends the run and puts the props back where it began. */
  restore(): this {
    this.stop();
    if (this.node.destroyed) return this;
    for (const { key } of this.targets) {
      const value = this.initial[key];
      if (value !== undefined) this.node[key] = value;
    }
    return this;
  }

  /** A new target for every prop (animateProp with the same settings): it takes over from where it is (R6). */
  retarget(value: number): this {
    for (const target of this.targets) target.to = target.key === 'alpha' ? Math.max(0, Math.min(1, value)) : value;
    if (this.over || this.state === 'stopped') return this.begin(false);
    this.state = 'running';
    this.system.runs += this.targets.length;
    // The new legs start from the old ones' estimate, which needs the old clock.
    this.attachAll();
    this.leaveFlight();
    this.t0 = undefined;
    this.heldAt = undefined;
    return this;
  }

  /** The node went: the run ends, nothing is sent (R8). */
  remove(): void {
    for (let i = 0; i < this.legs.length; i++) this.system.drop(this.legs[i]!);
    this.legs = [];
    if (!this.over) this.end('stop');
  }

  /** Another run of `key` replaced this one's (Animator): this run lets go of that prop. */
  release(key?: MotionKey): void {
    for (let i = 0; i < this.legs.length; i++) {
      const leg = this.legs[i]!;
      if (key === undefined || leg.key === key) this.system.detach(leg);
    }
    if (key !== undefined && !this.over && !this.attachedLegs()) this.end('stop');
  }

  /** Nothing steps it: the render thread plays it. */
  tick(_delta: number): boolean {
    return !this.over;
  }

  waitUntilStopped(): Promise<void> {
    if (this.state === 'stopped') return Promise.resolve();
    return new Promise<void>((resolve) => (this.waiters ??= []).push(resolve));
  }

  // ---- the motion system's side ------------------------------------------------

  /** The flush sent a start of this run at `now`: the estimate runs from there, and the run is in flight. */
  launched(now: number): void {
    if (this.t0 !== undefined) return;
    this.t0 = now;
    this.enterFlight();
  }

  /** A leg's end was reported. */
  legLanded(leg: Leg): void {
    this.system.land(leg);
    if (!this.over && !this.attachedLegs()) this.end('finish');
  }

  /** Another run took a leg's channel (R6). */
  lostChannel(_leg: Leg): void {
    if (!this.over && !this.attachedLegs()) this.end('stop');
  }

  /** The end report never came: the run ends at its target, and the device is snapped there. */
  expire(): void {
    if (this.over || this.state !== 'running') return;
    this.inFlight = false;
    for (let i = 0; i < this.legs.length; i++) {
      const leg = this.legs[i]!;
      if (this.isAttached(leg)) {
        console.warn('ROKU_MOTION_LOST ' + leg.key);
        this.system.land(leg, true);
      }
    }
    this.end('finish');
  }

  /**
   * Holds the run, or lets it go on: `own` is the app's pause/resume, else the
   * renderer's (app in the background), which leaves `state` alone.
   */
  hold(on: boolean, own = false): void {
    if (!own) {
      if (this.suspended === on) return;
      this.suspended = on;
      // A run the app paused is already held.
      if (this.state === 'paused') return;
    } else if (this.suspended) {
      return;
    }
    const now = this.system.now();
    if (on) {
      if (this.t0 !== undefined) this.heldAt = now;
      this.leaveFlight();
      this.queueAll('pause');
    } else {
      if (this.t0 !== undefined && this.heldAt !== undefined) this.t0 += now - this.heldAt;
      this.heldAt = undefined;
      if (this.t0 !== undefined) this.enterFlight();
      this.queueAll('resume');
    }
  }

  // ---- internals ----------------------------------------------------------------

  private begin(replay: boolean): this {
    if (this.node.destroyed) return this.end('stop');
    this.over = false;
    this.state = 'running';
    this.t0 = undefined;
    this.heldAt = undefined;
    this.suspended = this.system.suspended;
    this.system.runs += this.targets.length;
    // A run of no length lands at once (R9).
    if (!(this.duration > 0)) {
      for (const { key, to } of this.targets) {
        const c = this.node.motion?.[key];
        if (c?.leg !== undefined) c.leg.run.release(key);
        this.node[key] = to;
      }
      return this.end('finish');
    }
    if (!replay) for (const { key } of this.targets) this.initial[key] = this.node[key];
    this.attachAll(replay);
    return this;
  }

  private attachAll(replay = false): void {
    const legs: Leg[] = [];
    for (const { key, to } of this.targets) legs.push(this.system.attach(this, key, to, replay ? this.initial[key] : undefined));
    this.legs = legs;
  }

  private queueAll(action: 'pause' | 'resume'): void {
    const motion = this.node.motion;
    if (motion === null || this.node.destroyed) return;
    for (let i = 0; i < this.legs.length; i++) {
      const leg = this.legs[i]!;
      const c = motion[leg.key];
      // A start that has not gone out stays queued: it goes when the run plays.
      if (c.leg === leg) this.system.queue(this.node, c, { action });
    }
  }

  private isAttached(leg: Leg): boolean {
    return this.node.motion?.[leg.key].leg === leg;
  }

  private attachedLegs(): boolean {
    for (let i = 0; i < this.legs.length; i++) if (this.isAttached(this.legs[i]!)) return true;
    return false;
  }

  private enterFlight(): void {
    if (this.t0 === undefined || this.state !== 'running' || this.suspended) return;
    this.inFlight = true;
    this.system.flight.add(this, this.system.deadline(this.t0, this.duration));
  }

  private leaveFlight(): void {
    if (!this.inFlight) return;
    this.inFlight = false;
    this.system.flight.remove(this);
  }

  /** The run is over: waiters resolve, then `event` (finish or stop) tells the AnimationController that holds it. */
  private end(event: 'finish' | 'stop'): this {
    this.over = true;
    this.state = 'stopped';
    this.heldAt = undefined;
    this.system.live.delete(this);
    this.leaveFlight();
    const waiters = this.waiters;
    this.waiters = null;
    if (waiters !== null) for (let i = 0; i < waiters.length; i++) waiters[i]!();
    this.emit(event);
    this.emit('stopped');
    return this;
  }
}
