/**
 * Animation value + controller semantics matching the renderer contract used
 * by Solid's transitions: controllers are explicit, start on demand, retarget
 * while running, and resolve `waitUntilStopped()` exactly once per run.
 */

import { Events } from './events.js';
import { compositorEasing } from './compositor-animation.js';
import { isMotionKey } from './motion/channel.js';
import type { MotionKey, MotionSystem } from './motion/channel.js';
import type { RokuMotionController } from './motion/controller.js';
import { resolveEasing } from './animation-easing.js';
import { Spring } from '../common/spring.js';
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
  private springVelocity = 0;
  /** The `velocity` of the spring's settings: where a prop at rest starts. */
  private restVelocity = 0;
  /** The value before the last tick and the ms that tick advanced, for `velocity`. */
  private valueBefore = 0;
  private lastStep = 0;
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
    if (init.spring) {
      this.spring = new Spring(init.spring.stiffness, init.spring.damping, init.spring.mass);
      // A colour runs on its 0..1 progress, which a velocity in colour units does not fit.
      this.restVelocity = init.map ? 0 : (init.spring.velocity ?? 0);
      this.springVelocity = this.restVelocity;
      this.duration = this.spring.duration;
    }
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
    this.lastStep = 0;
    this.rewound = true;
    if (this.spring) {
      this.springVelocity = this.restVelocity;
      this.spring.sample(0);
    }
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
  retarget(target: number): this {
    // A spring goes on at the speed the prop has; its own `velocity` is for
    // a prop at rest.
    if (this.spring && !this.map) {
      this.springVelocity = this.velocity || this.restVelocity;
      this.spring.sample(0);
    }
    this.lastStep = 0;
    this.startValue = this.value;
    this.target = target;
    this.backward = false;
    this.t = 0;
    this.wait = 0;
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
    // A play that begins while the prop still rests at the last one's end
    // is measured from its own start.
    this.valueBefore = this.rewound ? this.at(0) : this.value;
    this.rewound = false;
    this.lastStep = delta;
    const spring = this.spring;
    if (spring && this.t < 1) {
      spring.sample(this.t * this.duration);
      this.value = this.at(1 - spring.a) + spring.b * this.springVelocity;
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
  /** How much of the current play has run, from 0 to 1. */
  get progress() { return this.t; }
  /**
   * The speed of the value now, in its units per second: a spring's from its
   * solver as of the last tick, an eased run's from that tick. 0 for a
   * colour, which runs on a 0..1 progress, and unless the run is under way.
   */
  get velocity(): number {
    if (!this.running || this.map) return 0;
    if (this.spring) {
      const displacement = (this.startValue - this.target) * (this.backward ? -1 : 1);
      return this.spring.velocityOf(displacement, this.springVelocity);
    }
    return this.lastStep > 0 ? ((this.value - this.valueBefore) * 1000) / this.lastStep : 0;
  }
  get done() { return this.finished || this.removed; }
}

export class AnimationController extends Events {
  /** `'stopped'` until `start()`, and again once the run is over. */
  state: AnimationControllerState = 'stopped';
  /** The run ended; `retarget()` begins another. */
  private over = false;
  private entries: AnimationEntry[];
  private stopPromise: Promise<void> | null = null;
  private resolveStop: (() => void) | null = null;

  constructor(entries: AnimationEntry[]) {
    super();
    this.entries = entries;
    for (let i = 0; i < entries.length; i++) {
      entries[i].on('finish', () => this.maybeDone());
      entries[i].on('stop', () => this.maybeDone());
    }
    if (entries.length === 0) this.finish();
  }

  start(): this {
    if (this.over) {
      // A run that has ended plays again from where it began.
      this.over = false;
      this.state = 'running';
      for (let i = 0; i < this.entries.length; i++) this.entries[i].replay();
      if (this.entries.length === 0 || this.entries.every((entry) => entry.done)) this.finish();
      return this;
    }
    const paused = this.state === 'paused';
    this.state = 'running';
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
  retarget(value: number): this {
    this.over = false;
    this.state = 'running';
    for (let i = 0; i < this.entries.length; i++) this.entries[i].retarget(value);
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
  get velocity(): number {
    return this.state !== 'running' || this.entries.length === 0 ? 0 : this.entries[0].velocity;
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

  /** `carried` is the speed of the animation this one replaces, for a spring to go on at. */
  create(node: any, props: any, settings: AnimationSettings, wake: () => void, carried = 0): AnimationController {
    // A node that is gone draws nothing, and its runs were stopped with it: a
    // run started on it now (the next step of a chain) ends at once, as
    // WebGL's does at its next frame, instead of holding idle.
    if (node.destroyed) return new AnimationController([]);
    const map = this.tracks.get(node) || new Map<string, Track>();
    this.tracks.set(node, map);
    const entries: AnimationEntry[] = [];
    // x, y and alpha of a motion root run on the render thread when the device has the curve.
    const motion = this.motion;
    const easing = motion !== null && node.nativeMotionRoot ? compositorEasing(settings) : undefined;
    let native: { key: MotionKey; to: number }[] | null = null;
    let nativeAt = -1;
    for (const key in props) {
      const target = props[key];
      if (typeof target !== 'number') continue;
      const existing = map.get(key);
      if (existing) {
        // A native run lets go of this prop only; its others go on.
        if (existing.animation.nativeClock) (existing.animation as RokuMotionController).release(key as MotionKey);
        else existing.animation.stop();
      }
      if (easing !== undefined && isMotionKey(key) && Number.isFinite(target)) {
        if (native === null) {
          native = [];
          nativeAt = entries.length;
        }
        native.push({ key, to: key === 'alpha' ? Math.max(0, Math.min(1, target)) : target });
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
        spring: carried !== 0 && settings.spring ? { ...settings.spring, velocity: carried } : settings.spring,
        onWake: wake,
        onRun: this.countRun,
        map: isColor ? (p: number) => lerpColor(current, target, p) : undefined,
        onUpdate: (value) => {
          node[key] = value;
          node.requestRender();
        },
      });
      map.set(key, { animation, remove: !!settings.remove });
      entries.push(animation);
    }
    if (native !== null) {
      // One run for the call's native props, in the place of the first.
      const run = motion!.create(node, native, Number(settings.duration ?? 0), easing!);
      for (let i = 0; i < native.length; i++) map.set(native[i]!.key, { animation: run, remove: false });
      entries.splice(nativeAt, 0, run);
    }
    const shaderTarget = props.shaderProps;
    if (shaderTarget && typeof shaderTarget === 'object' && typeof node.shaderPropsBlend === 'function') {
      // Shader props (a radius, a border width or colour) run on one 0..1
      // progress: the node blends from the values it has now.
      const existing = map.get('shaderProps');
      if (existing) existing.animation.stop();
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
      map.set('shaderProps', { animation, remove: !!settings.remove });
      entries.push(animation);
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
      const key = '__wait__' + Math.random();
      map.set(key, { animation, remove: true });
      entries.push(animation);
    }
    return new AnimationController(entries);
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
