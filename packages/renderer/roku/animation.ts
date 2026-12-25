/**
 * Animation value + controller semantics matching the renderer contract used
 * by Solid's transitions: controllers are explicit, start on demand, retarget
 * while running, and resolve `waitUntilStopped()` exactly once per run.
 */

import { Events } from './events.js';
import { isMotionKey } from './motion/channel.js';
import type { MotionSystem } from './motion/channel.js';
import type { RokuMotionController } from './motion/controller.js';
import { Motion, carryOf } from './motion/curve.js';
import { resolveEasing } from './animation-easing.js';
import { Spring, restDelta } from '../common/spring.js';
import { carriedSpeed, hermiteSlope, type CarryCurve } from '../common/carry.js';
import { isColorKey, lerpColor } from './animation-color.js';
import type { Easing, AnimationControllerState, AnimationSettings, AnimationInit } from './animation-types.js';
export { resolveEasing } from './animation-easing.js';
export { isColorKey, lerpColor } from './animation-color.js';
export type { Easing, AnimationControllerState, AnimationSettings, AnimationInit } from './animation-types.js';

type AnimationEntry = Animation | RokuMotionController;

export class Animation extends Events {
  /** Stepped by the JavaScript clock. */
  readonly nativeClock = false;
  value: number;
  startValue: number;
  initialValue: number;
  target: number;
  duration: number;
  delay: number;
  easing: Easing;
  repeat: number;
  loop: boolean;
  repeatDelay: number;
  private onUpdate: ((value: number) => void) | undefined;
  private onWake: (() => void) | undefined;
  private onRun: (() => void) | undefined;
  private map: ((progress: number) => number) | undefined;
  private t = 0;
  private started = false;
  private active = false;
  private paused = false;
  private finished = false;
  private removed = false;
  private wait = 0;
  private reverses: boolean;
  /** The spring of a `spring` animation, which then eases by it. */
  private spring: Spring | null = null;
  /** The speed the leg began with: a spring's, or a carried leg's (common/carry.ts). */
  private springVelocity = 0;
  /** The `velocity` of the spring's settings: where a prop at rest starts. */
  private restVelocity = 0;
  /** How close to its target the value rests (common/spring.ts `restDelta`). */
  private rest: number;
  /** The easing as given, and its carry record once needed. */
  private easingSource: string | Easing | undefined;
  private curve: CarryCurve | null | undefined = undefined;
  /** The leg carries speed through the Hermite term (an eased leg only), and its `c`. */
  private carrying = false;
  private carryC = 0;
  /** On the way back of a `stopMethod: 'reverse'` run. */
  private backward = false;
  /** The plays after the first that a run has; `repeat` counts them down. */
  private plays: number;
  /** The next tick begins a play of a `repeat`, from the start value. */
  private rewound = false;

  constructor(init: AnimationInit) {
    super();
    this.value = init.value;
    this.startValue = init.value;
    this.initialValue = init.value;
    this.target = init.target;
    this.duration = Math.max(0, init.duration || 0);
    this.delay = Math.max(0, init.delay || 0);
    this.easing = resolveEasing(init.easing);
    this.easingSource = init.easing;
    this.rest = init.rest ?? 0.002;
    // `repeat` is the number of plays; this counts the ones after the first.
    this.repeat = Math.max(0, (init.repeat || 0) - 1);
    this.plays = this.repeat;
    this.reverses = !!init.reverse;
    this.loop = !!init.loop;
    this.repeatDelay = Math.max(0, init.repeatDelay || 0);
    this.onUpdate = init.onUpdate;
    this.onWake = init.onWake;
    this.onRun = init.onRun;
    this.map = init.map;
    this.wait = this.delay;
    if (init.spring) {
      this.spring = Spring.from(init.spring);
      // A colour runs on its 0..1 progress, which a velocity in colour units does not fit.
      this.restVelocity = init.map ? 0 : (init.spring.velocity ?? 0);
    }
    this.leg(NaN);
  }

  /**
   * Sets up a leg from `startValue` to `target`. `carried` is the speed of
   * the prop taken over (NaN for a prop at rest): a spring starts at it, an
   * eased leg carries it (common/carry.ts), capped toward the target; a
   * leg that loops, repeats, turns round or waits carries nothing. A spring
   * lasts until the value is within `rest` of its target.
   */
  private leg(carried: number) {
    const v = this.carries ? carried : NaN;
    this.carrying = false;
    const spring = this.spring;
    if (spring) {
      this.springVelocity = v === v ? v : this.restVelocity;
      spring.sample(0);
      const d = this.map ? (this.startValue === this.target ? 0 : 1) : this.startValue - this.target;
      this.duration = spring.restTime(d, this.springVelocity, this.rest);
      return;
    }
    this.springVelocity = 0;
    if (v !== v || this.duration <= 0) return;
    const curve = this.curveOf();
    if (!curve) return;
    this.carrying = true;
    this.carryC = curve.c;
    this.springVelocity = carriedSpeed(v, this.startValue, this.target, this.duration, curve);
  }

  private curveOf(): CarryCurve | null {
    if (this.curve === undefined) this.curve = carryOf(this.easingSource, this.easing);
    return this.curve;
  }

  /** A leg of this run may carry a speed: it does not loop, repeat, turn round or wait. */
  private get carries(): boolean {
    return !this.map && !this.loop && this.plays === 0 && !this.reverses && this.delay <= 0;
  }

  /**
   * Its first start took the prop from a run going at `carried` (NaN: from
   * none, or from one not under way): a leg that carries goes on from
   * `value`, where the prop is now, at that speed.
   */
  takeOver(carried: number, value: number): void {
    if (carried !== carried || !this.carries) return;
    this.value = this.startValue = this.initialValue = value;
    this.leg(carried);
  }

  start(): this {
    if (this.finished) return this;
    if (!this.active && this.onRun) this.onRun();
    this.active = true;
    if (this.onWake) this.onWake();
    return this;
  }
  pause(): this {
    this.paused = true;
    return this;
  }
  resume(): this {
    this.paused = false;
    if (this.onWake) this.onWake();
    return this;
  }
  stop(): this {
    if (this.finished) return this;
    this.finished = true;
    this.active = false;
    this.emit('stop');
    return this;
  }
  /** Plays the run again from its initial value, as a first `start()` does. */
  replay(): this {
    if (this.removed) return this;
    this.backward = false;
    this.startValue = this.initialValue;
    this.t = 0;
    this.repeat = this.plays;
    this.started = false;
    this.wait = this.delay;
    this.rewound = true;
    this.leg(NaN);
    this.paused = false;
    this.finished = false;
    this.active = true;
    if (this.onRun) this.onRun();
    if (this.onWake) this.onWake();
    return this;
  }
  /** Return to the initial value and stop. */
  restore(): this {
    this.backward = false;
    this.startValue = this.initialValue;
    this.value = this.at(0);
    this.t = 0;
    if (this.onUpdate) this.onUpdate(this.value);
    return this.stop();
  }
  /**
   * A new leg from the value now to `target`. It goes on at `carried`, the
   * speed of a run it took the prop from, or, while this one is under way,
   * at its own speed.
   */
  retarget(target: number, carried = NaN): this {
    const v = carried === carried ? carried : this.moving ? this.velocity : NaN;
    this.startValue = this.value;
    this.target = target;
    this.backward = false;
    this.t = 0;
    this.wait = 0;
    this.repeat = this.plays;
    this.leg(v);
    this.finished = false;
    this.active = true;
    if (this.onRun) this.onRun();
    if (this.onWake) this.onWake();
    return this;
  }

  tick(delta: number): boolean {
    if (this.removed) return false;
    if (!this.active) return !this.finished;
    if (this.paused) return true;
    if (!this.started) {
      this.started = true;
      this.wait = this.delay;
      this.emit('start');
      if (this.wait > 0) return true;
    }
    if (this.wait > 0) {
      this.wait -= delta;
      if (this.wait > 0) return true;
      delta = -this.wait;
      this.wait = 0;
    }
    if (this.duration <= 0) {
      this.t = 1;
    } else {
      this.t = Math.min(1, this.t + delta / this.duration);
    }
    this.rewound = false;
    const spring = this.spring;
    if (spring && this.t < 1) {
      spring.sample(this.t * this.duration);
      this.value = this.at(1 - spring.a) + spring.b * this.springVelocity;
    } else if (this.carrying && this.t < 1) {
      // The carried leg's Hermite term (common/carry.ts).
      const p = this.t;
      const h = p * (1 - p) * (1 - p);
      this.value = this.at(this.easing(p) - this.carryC * h) + this.springVelocity * (this.duration / 1000) * h;
    } else {
      this.value = this.at(spring ? 1 : this.easing(this.t));
    }
    if (this.onUpdate) this.onUpdate(this.value);
    if (this.t >= 1) {
      // `stopMethod: 'reverse'`: the way back follows the way out, once; a
      // loop turns round at every end.
      if (this.reverses && (this.loop || !this.backward)) {
        this.backward = !this.backward;
        this.t = 0;
        this.wait = this.delay;
        this.emit('loop');
        return true;
      }
      if (this.loop || this.repeat > 0) {
        this.t = 0;
        // A loop/repeat starts over from the animation's initial value, not
        // from the value it just reached (which would leave it pinned at the
        // target forever).
        this.backward = false;
        this.startValue = this.initialValue;
        if (this.loop) {
          // A lap waits `delay` at the start, as the first one does.
          this.wait = this.delay;
          this.value = this.at(0);
          if (this.onUpdate) this.onUpdate(this.value);
        } else {
          // The next play of a `repeat` waits `repeatDelay` where this one
          // ended.
          this.repeat--;
          this.wait = this.repeatDelay;
          this.rewound = true;
        }
        this.emit('loop');
        return true;
      }
      this.finished = true;
      this.active = false;
      this.emit('finish');
      return false;
    }
    return true;
  }

  /** The value at eased progress `p` of the current leg. */
  private at(p: number): number {
    if (this.backward) p = 1 - p;
    return this.map ? this.map(p) : this.startValue + (this.target - this.startValue) * p;
  }

  /** Ends the run for good (its node went): a run that had not finished stops, once. */
  remove() {
    if (this.removed) return;
    this.removed = true;
    this.active = false;
    if (this.finished) return;
    this.finished = true;
    this.emit('stop');
  }
  /** Needs the ticker: started, not paused, not over. */
  get running() { return this.active && !this.paused && !this.finished; }
  /** Under way: running and past its delay. */
  get moving() { return this.running && (this.started ? this.wait <= 0 : this.delay <= 0); }
  /** How much of the current play has run, from 0 to 1. */
  get progress() { return this.t; }
  /**
   * The speed of the value now, in its units per second, at the run's
   * progress: a spring's from its solver, an eased run's from its curve. 0
   * for a colour, which runs on a 0..1 progress, and unless the run is
   * under way. A run not yet ticked has the speed it starts with.
   */
  get velocity(): number {
    if (!this.moving || this.map) return 0;
    const d = (this.startValue - this.target) * (this.backward ? -1 : 1);
    if (this.spring) return this.spring.velocityOf(d, this.springVelocity);
    if (this.duration <= 0 || this.rewound) return 0;
    const curve = this.curveOf();
    if (!curve) return 0;
    // value = target + d * a + v * b, with a = 1 - E + c H and
    // b = (T / 1000) H (common/carry.ts).
    const p = this.t;
    let da = -curve.slope(p);
    let db = 0;
    if (this.carrying) {
      const h = hermiteSlope(p);
      da += this.carryC * h;
      db = h;
    }
    return (d * da * 1000) / this.duration + this.springVelocity * db;
  }
  get done() { return this.finished || this.removed; }
}

/**
 * Where a controller's entries live in the animator: the node, and per
 * entry the key it drives and whether it leaves the animator at its end.
 */
interface Claims {
  animator: Animator;
  node: any;
  keys: string[];
  remove: boolean[];
}

export class AnimationController extends Events {
  /** `'stopped'` until `start()`, and again once the run is over. */
  state: AnimationControllerState = 'stopped';
  /** The run ended; `retarget()` begins another. */
  private over = false;
  private entries: AnimationEntry[];
  private claims: Claims | null;
  /** Its props are its own: taken at the first `start()` (or `retarget()`). */
  private claimed = false;
  private stopPromise: Promise<void> | null = null;
  private resolveStop: (() => void) | null = null;

  constructor(entries: AnimationEntry[], claims: Claims | null = null) {
    super();
    this.entries = entries;
    this.claims = claims;
    for (let i = 0; i < entries.length; i++) {
      entries[i].on('finish', () => this.maybeDone());
      entries[i].on('stop', () => this.maybeDone());
    }
    if (entries.length === 0) this.finish();
  }

  start(): this {
    if (this.over) {
      // A run that has ended plays again from where it began, and takes its
      // props back from the runs that drive them (carrying nothing).
      this.over = false;
      this.state = 'running';
      const claims = this.claims;
      for (let i = 0; i < this.entries.length; i++) {
        if (claims) claims.animator.claim(claims.node, claims.keys[i], this.entries[i], claims.remove[i]);
        this.entries[i].replay();
      }
      if (this.entries.length === 0 || this.entries.every((entry) => entry.done)) this.finish();
      return this;
    }
    const paused = this.state === 'paused';
    this.state = 'running';
    const claims = this.claims;
    if (claims && !this.claimed) {
      // A leg takes its props when it starts: each from the run that drives
      // it, a JavaScript run at that run's speed.
      this.claimed = true;
      for (let i = 0; i < this.entries.length; i++) {
        const entry = this.entries[i];
        const key = claims.keys[i];
        const carried = claims.animator.claim(claims.node, key, entry, claims.remove[i]);
        if (entry instanceof Animation) {
          if (typeof claims.node[key] === 'number') entry.takeOver(carried, claims.node[key]);
        } else entry.takeOver(carried);
      }
    }
    for (let i = 0; i < this.entries.length; i++) { if (paused) this.entries[i].resume();else this.entries[i].start(); }
    if (this.entries.length === 0 || this.entries.every((entry) => entry.done)) this.finish();
    return this;
  }
  stop(): this {
    if (this.state === 'stopped') return this;
    for (let i = 0; i < this.entries.length; i++) this.entries[i].stop();
    this.finish();
    return this;
  }
  pause(): this {
    if (this.state === 'stopped') return this;
    this.state = 'paused';
    for (let i = 0; i < this.entries.length; i++) this.entries[i].pause();
    return this;
  }
  restore(): this {
    for (let i = 0; i < this.entries.length; i++) this.entries[i].restore();
    this.finish();
    return this;
  }
  /**
   * A new leg to `value` for every entry, each taking its prop back from
   * the run that drives it with the speed it has (common/carry.ts).
   */
  retarget(value: number): this {
    this.over = false;
    this.state = 'running';
    this.claimed = true;
    const claims = this.claims;
    for (let i = 0; i < this.entries.length; i++) {
      const entry = this.entries[i];
      const carried = claims ? claims.animator.claim(claims.node, claims.keys[i], entry, claims.remove[i]) : NaN;
      entry.retarget(value, carried);
    }
    return this;
  }
  waitUntilStopped(): Promise<void> {
    if (this.state === 'stopped') return Promise.resolve();
    if (this.stopPromise === null) {
      this.stopPromise = new Promise<void>((resolve) => {
        this.resolveStop = resolve;
      });
    }
    return this.stopPromise;
  }
  get nativeClock(): boolean { return this.entries.some(entry => entry.nativeClock); }
  /** Of the first animated prop; see the scene contract. */
  get progress(): number {
    return this.state === 'stopped' || this.entries.length === 0 ? 0 : this.entries[0].progress;
  }
  /** Of the first animated prop this run still drives; see the scene contract. */
  get velocity(): number {
    if (this.state !== 'running') return 0;
    for (let i = 0; i < this.entries.length; i++) if (!this.entries[i].done) return this.entries[i].velocity;
    return 0;
  }
  private maybeDone() {
    if (this.entries.every((entry) => entry.done)) this.finish();
  }
  private finish() {
    if (this.over) return;
    this.over = true;
    this.state = 'stopped';
    const resolve = this.resolveStop;
    this.resolveStop = null;
    this.stopPromise = null;
    if (resolve) resolve();
    this.emit('stopped');
  }
}

interface Track {
  animation: AnimationEntry;
  remove: boolean;
}

export class Animator {
  private tracks = new Map<any, Map<string, Track>>();
  /** The app is in the background: the JavaScript clock does not tick (native runs are held by the motion system). */
  paused = false;
  /** JavaScript-clock runs begun, one per prop (stats()). */
  runs = 0;
  private readonly countRun = () => {
    this.runs++;
  };
  /** `motion` plays x, y and alpha of SolidMotionGroup nodes on the render thread; null when the host has no such component. */
  constructor(private readonly motion: MotionSystem | null = null) {}

  /**
   * Makes `animation` the run of `node`'s `key` (a prop has one run): the run
   * that drove it stops. Returns that run's speed while it was under way, NaN
   * otherwise. On a node that is gone the run ends at once instead.
   */
  claim(node: any, key: string, animation: AnimationEntry, remove: boolean): number {
    if (node.destroyed) {
      animation.remove();
      return NaN;
    }
    let map = this.tracks.get(node);
    if (!map) this.tracks.set(node, (map = new Map<string, Track>()));
    const existing = map.get(key);
    let carried = NaN;
    if (existing && existing.animation !== animation) {
      const old = existing.animation;
      if (!old.done && (old as Animation).moving !== false && old.running) carried = old.velocity;
      old.stop();
    }
    map.set(key, { animation, remove });
    return carried;
  }

  /**
   * The runs of a leg: one per numeric prop. Its controller's `start()` takes
   * each prop from the run that drives it, with the value and the speed it
   * has. With the motion component, x, y and alpha of a motion root run on
   * the render thread, whatever their timing (motion/curve.ts bakes it).
   */
  create(node: any, props: any, settings: AnimationSettings, wake: () => void): AnimationController {
    // A node that is gone draws nothing, and its runs were stopped with it: a
    // run started on it now (the next step of a chain) ends at once, as
    // WebGL's does at its next frame, instead of holding idle.
    if (node.destroyed) return new AnimationController([]);
    const entries: AnimationEntry[] = [];
    const keys: string[] = [];
    const removes: boolean[] = [];
    const remove = !!settings.remove;
    const system = this.motion !== null && node.nativeMotionRoot ? this.motion : null;
    let motion: Motion | null = null;
    for (const key in props) {
      const target = props[key];
      if (typeof target !== 'number') continue;
      if (system !== null && isMotionKey(key) && Number.isFinite(target)) {
        const to = key === 'alpha' ? Math.max(0, Math.min(1, target)) : target;
        const entry = system.create(node, key, to, (motion ??= new Motion(settings)));
        // A run that leaves the animator at its end, as the JavaScript clock's does (and fading out, its node).
        if (remove) entry.on('finish', () => this.finished(node, key, entry, to));
        entries.push(entry);
        keys.push(key);
        removes.push(remove);
        continue;
      }
      const current = typeof node[key] === 'number' ? node[key] : 0;
      const isColor = isColorKey(key);
      const animation = new Animation({
        // Colours are interpolated channel-by-channel. Treating a packed
        // 0xRRGGBBAA value as one number produced random low bytes on the Roku
        // JS engine (large-number arithmetic), so the intermediate fills
        // flickered through unrelated colours.
        value: isColor ? 0 : current,
        target: isColor ? 1 : target,
        duration: settings.duration,
        delay: settings.delay,
        easing: settings.easing ?? settings.timingFunction,
        loop: settings.loop,
        repeat: settings.repeat,
        repeatDelay: settings.repeatDelay,
        reverse: settings.stopMethod === 'reverse',
        spring: settings.spring,
        rest: restDelta(key),
        onWake: wake,
        onRun: this.countRun,
        map: isColor ? (p: number) => lerpColor(current, target, p) : undefined,
        onUpdate: (value) => {
          node[key] = value;
          node.requestRender();
        },
      });
      entries.push(animation);
      keys.push(key);
      removes.push(remove);
    }
    const shaderTarget = props.shaderProps;
    if (shaderTarget && typeof shaderTarget === 'object' && typeof node.shaderPropsBlend === 'function') {
      // Shader props (a radius, a border width or colour) run on one 0..1
      // progress: the node blends from the values it has now.
      const blend = node.shaderPropsBlend(shaderTarget) as (progress: number) => void;
      const animation = new Animation({
        value: 0,
        target: 1,
        duration: settings.duration,
        delay: settings.delay,
        easing: settings.easing ?? settings.timingFunction,
        loop: settings.loop,
        repeat: settings.repeat,
        repeatDelay: settings.repeatDelay,
        reverse: settings.stopMethod === 'reverse',
        // The blend is a 0..1 progress: the spring shapes it, without its velocity.
        spring: settings.spring && { ...settings.spring, velocity: 0 },
        onWake: wake,
        onRun: this.countRun,
        onUpdate: (progress) => {
          blend(progress);
          node.requestRender();
        },
      });
      entries.push(animation);
      keys.push('shaderProps');
      removes.push(remove);
    } else if (Object.keys(props).every((key) => typeof props[key] !== 'number')) {
      // Other non-numeric props (textureOptions) still need a completion
      // signal; the visual values were already written by the caller.
      const animation = new Animation({
        value: 0,
        target: 0,
        duration: settings.duration,
        delay: settings.delay,
        easing: settings.easing ?? settings.timingFunction,
        onWake: wake,
      });
      entries.push(animation);
      keys.push('__wait__' + Math.random());
      removes.push(true);
    }
    return new AnimationController(entries, { animator: this, node, keys, remove: removes });
  }

  /** A native run with `remove` ended: it leaves the animator, and an alpha run to 0 takes its node. */
  private finished(node: any, key: string, entry: AnimationEntry, to: number) {
    const map = this.tracks.get(node);
    if (map === undefined || map.get(key)?.animation !== entry) return;
    map.delete(key);
    if (map.size === 0) this.tracks.delete(node);
    if (key === 'alpha' && to === 0) node.destroy();
  }

  tick(delta: number) {
    if (this.paused) return;
    this.tracks.forEach((map, node) => {
      map.forEach((track, key) => {
        const animation = track.animation;
        if (animation.done || animation.nativeClock) return;
        const alive = animation.tick(delta);
        if (!alive) {
          if (track.remove) {
            map.delete(key);
            if (map.size === 0) this.tracks.delete(node);
            if (key === 'alpha' && animation.target === 0) node.destroy();
          }
        }
      });
    });
  }

  removeFor(node: any) {
    const map = this.tracks.get(node);
    if (!map) return;
    // Out of the table first: a removed run stops, and a listener of that may animate again.
    this.tracks.delete(node);
    map.forEach((track) => track.animation.remove());
  }

  get running(): boolean {
    for (const map of this.tracks.values()) {
      for (const track of map.values()) {
        if (track.animation.running && !track.animation.nativeClock) return true;
      }
    }
    return false;
  }

  clear() {
    const tracks = this.tracks;
    this.tracks = new Map();
    tracks.forEach(map => map.forEach(track => track.animation.remove()));
  }
}
