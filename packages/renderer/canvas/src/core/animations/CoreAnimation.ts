import type { CoreNode, CoreNodeAnimateProps } from '../CoreNode.js';
import { getTimingFunction, type TimingFunction } from '../utils.js';
import {
  Spring,
  restDelta,
  type SpringSpec,
} from '../../../../common/spring.js';
import {
  carriedSpeed,
  carryCurve,
  hermiteSlope,
  type CarryCurve,
} from '../../../../common/carry.js';
import type { AnimationControllerState } from '../../common/IAnimationController.js';
import type {
  AnimationConfig,
  AnimationManager,
  PropValues,
} from './AnimationManager.js';

export interface AnimationSettings {
  duration: number;
  delay: number;
  easing: string | TimingFunction;
  loop: boolean;
  /** Number of times to play; 0, 1 or unset play once. */
  repeat: number;
  /** ms between two plays of a `repeat`. */
  repeatDelay: number;
  stopMethod: 'reverse' | false;
  /**
   * Move as a spring does (common/spring.ts): the spring gives the duration
   * and the easing, and `duration` and `easing` are not used.
   */
  spring: SpringSpec;
}

/**
 * The run that drives each prop of a node (contracts.ts: a prop has one
 * run), by the prop's key: its name, or `shader.` and a shader prop's name.
 */
const owners = new WeakMap<CoreNode, Map<string, CoreAnimation>>();

function ownersOf(node: CoreNode): Map<string, CoreAnimation> {
  let map = owners.get(node);
  if (map === undefined) {
    map = new Map();
    owners.set(node, map);
  }
  return map;
}

export function createAnimation(
  manager: AnimationManager,
  node: CoreNode,
  props: Partial<CoreNodeAnimateProps>,
  settings: Partial<AnimationSettings>,
): AnimationConfig {
  return new CoreAnimation(manager, node, props, settings);
}

/**
 * One run. A leg that starts takes each of its props from the run that
 * drives it, with the value and the speed the prop has; that run drops the
 * prop (`live`), and stops when it has none left.
 */
class CoreAnimation implements AnimationConfig {
  readonly manager: AnimationManager;
  readonly node: CoreNode;
  readonly settings: Partial<AnimationSettings>;
  duration: number;
  delay: number;
  delayFor: number;
  waitEnd = -Infinity;
  anchorWait = false;
  progress = 0;
  loop: boolean;
  repeat: number;
  repeatDelay: number;
  repeatsLeft: number;
  stopMethod: 'reverse' | false;
  reverses: boolean;
  timingFunction: TimingFunction;
  spring: Spring | null;
  eased = 0;
  basis = 0;
  carrying = false;
  carryC = 0;
  state: AnimationControllerState = 'stopped';
  props: Record<string, PropValues> | null = null;
  shaderProps: Record<string, PropValues> | null = null;
  propKeys: string[] | null = null;
  propList: PropValues[] | null = null;
  shaderPropKeys: string[] | null = null;
  shaderPropList: PropValues[] | null = null;
  stoppedResolve: (() => void) | null = null;
  stoppedPromise: Promise<void> | null = null;
  /** The easing as given, for the slope a velocity read needs. */
  private readonly easing: string | TimingFunction;
  private curve: CarryCurve | null = null;
  /** A spring's starting speed for a prop at rest. */
  private readonly restVelocity: number;
  /** Has played: a later `start()` plays again from the values it began at. */
  private played = false;
  /** Every prop, node and shader, in one list. */
  private readonly all: PropValues[] = [];
  private liveCount = 0;

  constructor(
    manager: AnimationManager,
    node: CoreNode,
    props: Partial<CoreNodeAnimateProps>,
    settings: Partial<AnimationSettings>,
  ) {
    this.manager = manager;
    this.node = node;
    this.settings = settings;
    const easing = settings.easing || 'linear';
    this.easing = easing;
    this.delay = settings.delay ?? 0;
    this.delayFor = this.delay;
    this.loop = settings.loop ?? false;
    this.repeat = settings.repeat ?? 0;
    this.repeatDelay = settings.repeatDelay ?? 0;
    // Plays after the first.
    this.repeatsLeft = Math.max(1, this.repeat) - 1;
    this.stopMethod = settings.stopMethod ?? false;
    this.reverses = settings.stopMethod === 'reverse';
    this.timingFunction =
      typeof easing === 'string' ? getTimingFunction(easing) : easing;
    const spring = settings.spring;
    this.spring =
      spring !== undefined && spring !== null ? Spring.from(spring) : null;
    this.restVelocity = this.spring !== null ? (spring!.velocity ?? 0) : 0;
    this.duration = this.spring !== null ? 0 : (settings.duration ?? 0);

    // Flattened, index-aligned views of the two records. `applyValues`
    // walks these every frame instead of `for...in`-ing a dictionary-mode
    // object. Entries are shared by reference with the records, so in-place
    // mutation (`reverseValues`) is visible through both.
    for (const key in props) {
      if (key !== 'shaderProps') {
        if (!this.props) {
          this.props = {};
          this.propKeys = [];
          this.propList = [];
        }
        const value: PropValues = {
          start:
            node[key as keyof Omit<CoreNodeAnimateProps, 'shaderProps'>] || 0,
          target: props[
            key as keyof Omit<CoreNodeAnimateProps, 'shaderProps'>
          ] as number,
          isColor: key.indexOf('color') !== -1,
          key,
          velocity: 0,
          live: true,
        };
        this.props[key] = value;
        this.propKeys!.push(key);
        this.propList!.push(value);
        this.all.push(value);
      } else if (key === 'shaderProps' && node.shader !== null) {
        if (!this.shaderProps) {
          this.shaderProps = {};
          this.shaderPropKeys = [];
          this.shaderPropList = [];
        }
        for (const shaderKey in props.shaderProps) {
          let start = node.shader.props![shaderKey];
          if (Array.isArray(start)) {
            start = start[0];
          }
          const value: PropValues = {
            start: start as number,
            target: props.shaderProps[shaderKey] as number,
            isColor: shaderKey.indexOf('color') !== -1,
            key: 'shader.' + shaderKey,
            velocity: 0,
            live: true,
          };
          this.shaderProps[shaderKey] = value;
          this.shaderPropKeys!.push(shaderKey);
          this.shaderPropList!.push(value);
          this.all.push(value);
        }
      }
    }
    this.liveCount = this.all.length;
  }

  start() {
    if (this.state !== 'running' && this.state !== 'scheduled') {
      if (this.state !== 'paused') {
        // A new leg. The first play goes on from where a moving prop is; a
        // later one plays again from the values it began at.
        this.begin(this.played === false, false, 0);
      }
      this.arm();
    }
    return this;
  }

  /** Registers the run: the wait left (`delayFor`) begins now. */
  private arm(): void {
    // A wait under way goes on (a retarget inside the delay). Before the
    // registration, which wakes the loop: its tick reads it.
    if (this.state !== 'running' && this.state !== 'scheduled') {
      const delayFor = this.delayFor;
      this.waitEnd =
        delayFor > 0 ? this.manager.waitClock() + delayFor : -Infinity;
      this.anchorWait = delayFor > 0;
    }
    this.manager.registerAnimation(this);
    this.state = 'scheduled';
  }

  stop() {
    this.manager.unregisterAnimation(this);
    this.release();
    // A run's promise ends with the run: a later run gets its own.
    const resolve = this.stoppedResolve;
    this.stoppedResolve = null;
    this.stoppedPromise = null;
    // Reset values
    this.progress = 0;
    this.eased = 0;
    this.basis = 0;
    this.delayFor = this.delay;
    this.waitEnd = -Infinity;
    this.anchorWait = false;
    this.repeatsLeft = Math.max(1, this.repeat) - 1;
    this.state = 'stopped';
    if (resolve) {
      resolve();
    }
    return this;
  }

  pause() {
    // Inside a wait, what is left of it is what start() waits.
    if (
      this.waitEnd > -Infinity &&
      (this.state === 'running' || this.state === 'scheduled')
    ) {
      const left = this.waitEnd - this.manager.waitClock();
      this.delayFor = left > 0 ? left : 0;
    }
    this.waitEnd = -Infinity;
    this.manager.unregisterAnimation(this);
    this.state = 'paused';
    return this;
  }

  restore() {
    this.stop();
    const target = this.node as unknown as Record<string, number>;
    const list = this.propList;
    const keys = this.propKeys;
    if (list !== null) {
      for (let i = 0; i < list.length; i++) {
        if (list[i]!.live === true) target[keys![i]!] = list[i]!.start;
      }
    }
    const shaderList = this.shaderPropList;
    if (shaderList !== null && this.node.shader) {
      const shaderTarget = this.node.shader.props as Record<string, number>;
      for (let i = 0; i < shaderList.length; i++) {
        if (shaderList[i]!.live === true)
          shaderTarget[this.shaderPropKeys![i]!] = shaderList[i]!.start;
      }
    }
    return this;
  }

  /**
   * The speed of the first prop this run still drives, in its units per
   * second, at the run's progress: 0 unless the run is under way (not
   * stopped, paused or waiting out a delay). A run not yet stepped reports
   * the speed it starts with, so that one replaced within a frame hands
   * that speed on.
   */
  get velocity() {
    const all = this.all;
    for (let i = 0; i < all.length; i++) {
      if (all[i]!.live === true) return this.speedOf(all[i]!);
    }
    return 0;
  }

  waitUntilStopped() {
    if (this.state === 'stopped') {
      return Promise.resolve();
    }
    if (!this.stoppedPromise) {
      this.stoppedPromise = new Promise<void>((resolve) => {
        this.stoppedResolve = resolve;
      });
    }
    return this.stoppedPromise;
  }

  /**
   * animateProp with the same settings object: a new leg from where the
   * prop is to `target`, taken over from the run that drives it (this one,
   * while it runs) with the speed it has.
   */
  retarget(target: number) {
    this.begin(true, true, target);
    this.arm();
    return this;
  }

  /** Under way: running or scheduled, and past its delay. */
  private moving(): boolean {
    return (
      (this.state === 'running' || this.state === 'scheduled') &&
      this.delayFor <= 0
    );
  }

  /** The speed of one of this run's props now, in units per second. */
  private speedOf(value: PropValues): number {
    if (this.moving() === false || value.isColor === true) return 0;
    const d = value.start - value.target;
    const spring = this.spring;
    if (spring !== null) return spring.velocityOf(d, value.velocity);
    if (this.duration <= 0) return 0;
    const curve = this.curveOf();
    if (curve === null) return 0;
    // value = target + d * a + v * b, with a = 1 - E + c H and
    // b = (T / 1000) H (common/carry.ts).
    const p = this.progress;
    let da = -curve.slope(p);
    let db = 0;
    if (this.carrying === true) {
      const h = hermiteSlope(p);
      da += this.carryC * h;
      db = h;
    }
    return (d * da * 1000) / this.duration + value.velocity * db;
  }

  /** The easing's carry record (null for a step); found once per run. */
  private curveOf(): CarryCurve | null {
    if (this.curve === null) this.curve = carryCurve(this.easing);
    return this.curve;
  }

  /** This run's live prop `key`, undefined when it has none. */
  private valueFor(key: string): PropValues | undefined {
    const all = this.all;
    for (let i = 0; i < all.length; i++) {
      if (all[i]!.key === key && all[i]!.live === true) return all[i];
    }
    return undefined;
  }

  /** Another run took a prop: a run left with none stops. */
  private drop(value: PropValues): void {
    if (value.live === false) return;
    value.live = false;
    this.liveCount--;
    if (this.liveCount === 0) this.stop();
  }

  /** Gives up the props this run drives, at its end. */
  private release(): void {
    const map = owners.get(this.node);
    if (map === undefined) return;
    const all = this.all;
    for (let i = 0; i < all.length; i++) {
      const value = all[i]!;
      if (value.live === true && map.get(value.key) === this)
        map.delete(value.key);
    }
  }

  /** The value of a prop now: the node's, or its shader's. */
  private current(value: PropValues): number {
    const key = value.key;
    if (key.startsWith('shader.')) {
      const props = this.node.shader?.props as
        | Record<string, unknown>
        | undefined;
      if (props === undefined) return value.start;
      const now = props[key.slice(7)];
      return ((Array.isArray(now) ? now[0] : now) as number) || 0;
    }
    return (this.node as unknown as Record<string, number>)[key] || 0;
  }

  /**
   * Begins a leg: every prop becomes this run's, taken from the run that
   * drives it. With `fromHere`, a prop another run (or this one) moves goes
   * on from its value and at its speed (a carried leg); without, the leg
   * starts from the values it began at and carries nothing. With
   * `retarget`, every prop starts from its value now and heads for
   * `target`.
   */
  private begin(fromHere: boolean, retarget: boolean, target: number): void {
    const map = ownersOf(this.node);
    const spring = this.spring;
    // A leg that loops, repeats, turns round or waits carries nothing: the
    // speed would come back on a later lap, or after the wait.
    const mayCarry =
      fromHere === true &&
      this.loop === false &&
      this.repeat <= 1 &&
      this.reverses === false &&
      this.delay <= 0 &&
      (spring !== null || (this.duration > 0 && this.curveOf() !== null));
    const all = this.all;
    let carried = false;
    for (let i = 0; i < all.length; i++) {
      const value = all[i]!;
      const owner = map.get(value.key);
      let v = NaN;
      if (owner !== undefined) {
        const theirs = owner === this ? value : owner.valueFor(value.key);
        if (theirs !== undefined) {
          if (mayCarry === true && owner.moving() === true) {
            v = owner.speedOf(theirs);
          }
          if (owner !== this) owner.drop(theirs);
        }
      }
      if (v === v) carried = true;
      value.velocity = v;
      map.set(value.key, this);
    }
    // Every prop is this run's again; the speeds are read, so the run may
    // reset.
    for (let i = 0; i < all.length; i++) {
      const value = all[i]!;
      value.live = true;
      if (retarget === true) {
        value.start = this.current(value);
        value.target = target;
      } else if (value.velocity === value.velocity) {
        // A carried prop goes on from where it is.
        value.start = this.current(value);
      }
    }
    this.liveCount = all.length;
    this.progress = 0;
    this.eased = 0;
    this.basis = 0;
    if (retarget === true) {
      // A reused controller plays forward, as from a stop.
      if (this.reverses === true && this.stopMethod !== 'reverse')
        this.stopMethod = 'reverse';
      this.repeatsLeft = Math.max(1, this.repeat) - 1;
    }
    this.played = true;
    if (spring !== null) {
      // Each prop starts at its carried speed or, at rest, at the spring's
      // `velocity` (a colour at none), and the run lasts until every prop
      // is within its rest delta of its target (common/spring.ts).
      let longest = 0;
      for (let i = 0; i < all.length; i++) {
        const value = all[i]!;
        let v = value.velocity;
        if (v !== v) v = this.restVelocity;
        if (value.isColor === true) v = 0;
        value.velocity = v;
        let d = value.start - value.target;
        if (value.isColor === true) d = d === 0 ? 0 : 1;
        const ms = spring.restTime(d, v, restDelta(value.key));
        if (ms > longest) longest = ms;
      }
      this.duration = longest;
      spring.sample(0);
      return;
    }
    this.carrying = carried === true && mayCarry === true;
    const curve = this.curve;
    if (this.carrying === true) this.carryC = curve!.c;
    for (let i = 0; i < all.length; i++) {
      const value = all[i]!;
      const v = value.velocity;
      // The carried speeds, capped toward each target (common/carry.ts).
      value.velocity =
        this.carrying === false || v !== v || value.isColor === true
          ? 0
          : carriedSpeed(v, value.start, value.target, this.duration, curve!);
    }
  }
}
