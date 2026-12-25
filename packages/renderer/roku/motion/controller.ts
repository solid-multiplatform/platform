/**
 * One native run: a prop of an `animate()` or `animateProp()` that the render
 * thread plays (motion/channel.ts has the rules, motion/curve.ts the curves).
 * The Animator makes one per native prop, and the call's AnimationController
 * holds it as an entry, as it holds a JavaScript-clock Animation (start,
 * resume, replay, stop, pause, restore, retarget, remove; 'finish' and 'stop'
 * events), and takes the prop from the run that drove it at its first
 * start(), with that run's speed.
 */
import { Events } from '../events.js';
import { restDelta } from '../../common/spring.js';
import type { RokuNode } from '../node.js';
import { LOST_REPORT_MARGIN_MS, type FlightRun } from './flight.js';
import type { Leg, MotionKey, MotionSystem } from './channel.js';
import { basesAt, totalMs, type Motion } from './curve.js';

type State = 'stopped' | 'running' | 'paused';

export class RokuMotionController extends Events implements FlightRun {
  readonly nativeClock = true;
  state: State = 'stopped';
  /** The run's leg while it plays; attached or not. */
  private leg: Leg | undefined = undefined;
  /** The value the prop had when the run began, for restore() and a replay. */
  private initial: number;
  /** The speed of the run the prop was taken from at start() (NaN: none), for the next begin. */
  private carried = NaN;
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
    readonly key: MotionKey,
    /** The target, in prop space. */
    private to: number,
    /** The call's settings. */
    private readonly motion: Motion,
  ) {
    super();
    this.initial = node[key];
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

  /** ms the run has played at `now` (the turn clock, or the read time): 0 until its start goes out, held while it is. */
  elapsed(now: number): number {
    if (this.t0 === undefined) return 0;
    const ms = (this.heldAt ?? now) - this.t0;
    return ms > 0 ? ms : 0;
  }

  get progress(): number {
    const leg = this.leg;
    if (this.state === 'stopped' || leg === undefined) return 0;
    return basesAt(leg.timing, this.elapsed(this.system.readTime())).p;
  }

  /** In a play now (not waiting, not paused, not over): its speed may be handed on. */
  get moving(): boolean {
    const leg = this.leg;
    if (this.state !== 'running' || this.suspended || leg === undefined) return false;
    return basesAt(leg.timing, this.elapsed(this.system.readTime())).moving;
  }

  /** In its units per second, from its curve: 0 unless the run is under way. A run not yet sent has the speed it starts with. */
  get velocity(): number {
    const leg = this.leg;
    if (this.state !== 'running' || this.suspended || leg === undefined) return 0;
    const at = basesAt(leg.timing, this.elapsed(this.system.readTime()));
    return at.moving ? (leg.from - leg.to) * at.da + leg.v * at.db : 0;
  }

  // ---- the controller ---------------------------------------------------------

  start(): this {
    if (this.state === 'paused') return this.resume();
    if (this.state === 'running') return this;
    return this.begin(this.over);
  }

  /** Its first start() took the prop from a run going at `carried` units per second (NaN: none). */
  takeOver(carried: number): void {
    this.carried = carried;
  }

  /** Plays the run again from the value it began at. */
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

  /** Ends the run and puts the prop back where it began. */
  restore(): this {
    this.stop();
    if (!this.node.destroyed) this.node[this.key] = this.initial;
    return this;
  }

  /**
   * A new target (animateProp with the same settings): it takes over from
   * where it is (R6), at `carried`, the speed of a run it took the prop from,
   * or, while this one is under way, at its own speed.
   */
  retarget(value: number, carried = NaN): this {
    this.to = this.key === 'alpha' ? Math.max(0, Math.min(1, value)) : value;
    if (this.over || this.state === 'stopped') {
      this.carried = carried;
      return this.begin(false);
    }
    const speed = carried === carried ? carried : this.moving ? this.velocity : NaN;
    this.state = 'running';
    // The new leg starts from the old one's estimate, which needs the old clock.
    if (!this.plan(this.node[this.key], speed, false)) return this.land();
    this.leaveFlight();
    this.t0 = undefined;
    this.heldAt = undefined;
    return this;
  }

  /** The node went: the run ends, nothing is sent (R8). */
  remove(): void {
    if (this.leg !== undefined) this.system.drop(this.leg);
    this.leg = undefined;
    if (!this.over) this.end('stop');
  }

  /** Lets go of its channel, keeping what is presented (R3). */
  private release(): void {
    if (this.leg !== undefined) this.system.detach(this.leg);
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

  /** The flush sent its leg again (it goes on in a new op): its end may now come another way. */
  fly(): void {
    this.enterFlight();
  }

  /** The leg's end was reported. */
  legLanded(leg: Leg): void {
    this.system.land(leg);
    if (!this.over && leg === this.leg) this.end('finish');
  }

  /** Another run took the leg's channel (R6). */
  lostChannel(leg: Leg): void {
    if (!this.over && leg === this.leg) this.end('stop');
  }

  /**
   * Its end time passed. A leg that ends before the other of its op ends here,
   * where the device holds it; a leg whose op reports and whose report never
   * came ends where its timeline does, and the device is set there.
   */
  expire(): void {
    if (this.over || this.state !== 'running') return;
    this.inFlight = false;
    const leg = this.leg;
    if (leg !== undefined && this.isAttached(leg)) {
      if (leg.reports) console.warn('ROKU_MOTION_LOST ' + leg.key);
      this.system.land(leg, leg.reports);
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
    // Held where a read has it, so a read before and after reads the same.
    const now = this.system.readTime();
    if (on) {
      if (this.t0 !== undefined) this.heldAt = now;
      this.leaveFlight();
      this.changed();
    } else {
      if (this.t0 !== undefined && this.heldAt !== undefined) this.t0 += now - this.heldAt;
      this.heldAt = undefined;
      if (this.t0 !== undefined) this.enterFlight();
      this.changed();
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
    const carried = replay ? NaN : this.carried;
    this.carried = NaN;
    if (!replay) this.initial = this.node[this.key];
    if (!this.plan(replay ? this.initial : this.node[this.key], carried, replay)) return this.land();
    return this;
  }

  /**
   * Plans a run from `from` and attaches its leg (R1, R6); false, attaching
   * nothing, when the run has no length.
   */
  private plan(from: number, carried: number, replay: boolean): boolean {
    this.system.runs++;
    const { timing, v } = this.motion.plan(from, this.to, carried, restDelta(this.key));
    const total = totalMs(timing);
    if (!(total > 0)) return false;
    this.leg = this.system.attach(this, this.key, this.to, timing, v, replay ? from : undefined);
    return true;
  }

  /** A run of no length lands at once (R9): the run that drives the prop lets go of it, and the prop is written. */
  private land(): this {
    const c = this.node.motion?.[this.key];
    if (c?.leg !== undefined) {
      if (c.leg.run === this) this.system.detach(c.leg);
      else c.leg.run.stop();
    }
    this.leg = undefined;
    this.node[this.key] = this.to;
    return this.end('finish');
  }

  /** It paused or goes on: its field is composed again in the next flush. */
  private changed(): void {
    if (this.leg !== undefined) this.system.changed(this.leg);
  }

  private isAttached(leg: Leg): boolean {
    return this.node.motion?.[leg.key].leg === leg;
  }

  /** In flight until its end, and while its op's report may still come, the margin after it. */
  private enterFlight(): void {
    const leg = this.leg;
    if (this.t0 === undefined || this.state !== 'running' || this.suspended || leg === undefined) return;
    this.inFlight = true;
    this.system.flight.add(this, this.t0 + totalMs(leg.timing) + (leg.reports ? LOST_REPORT_MARGIN_MS : 0));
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
