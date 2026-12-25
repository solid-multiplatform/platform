import {
  EASE_CUSTOM,
  EASE_LINEAR,
  EASE_SPRING,
  EASE_STEP_END,
  EASE_STEP_START,
  resolveEasing,
  type TimingFunction,
} from '../../common/easing.js';
import { mergeColorProgress } from '../../common/color.js';
import { Spring, restDelta } from '../../../../common/spring.js';
import {
  carriedSpeed,
  carryCurve,
  hermiteSlope,
  type CarryCurve,
} from '../../../../common/carry.js';
import type {
  AnimationControllerState,
  AnimationSettings,
  IAnimationController,
} from '../../common/types.js';
import type { NodeStore } from '../nodes/NodeStore.js';
import {
  DIRTY_ALPHA,
  DIRTY_COLOR,
  DIRTY_LOCAL,
  DIRTY_SHADER,
  NULL,
  ST_TEXT,
} from '../nodes/NodeFlags.js';
import type { AnimationManager } from './AnimationManager.js';
import {
  F_ALPHA,
  F_H,
  F_MOUNT_X,
  F_MOUNT_Y,
  F_PIVOT_X,
  F_PIVOT_Y,
  F_ROTATION,
  F_SCALE_X,
  F_SCALE_Y,
  F_STRIDE,
  F_TRANSLATE_X,
  F_TRANSLATE_Y,
  F_W,
  F_X,
  F_Y,
  I_COLOR_BL,
  I_COLOR_BR,
  I_COLOR_TL,
  I_COLOR_TR,
  I_STATE,
  I_STRIDE,
} from '../nodes/NodeLayout.js';

/**
 * What `animate` takes: a number per node prop, and under `shaderProps` a
 * value per shader prop (a number interpolates; anything else, such as a
 * radius array, is written when the run ends).
 */
export type AnimateProps = Record<string, number | Record<string, unknown>>;

/** The shape of a node an animation needs; `Node` satisfies it. */
export interface AnimatedNode {
  id: number;
  readonly renderer: { readonly nodes: NodeStore };
  shader: object | null;
}

/**
 * A node's runs, in `NodeStore.animations[id]`: the run that drives each
 * prop (by track key), and `animateProp`'s controller per prop name, kept
 * for the next call with the same settings object.
 */
export interface NodeMotion {
  readonly owners: Map<string, Animation>;
  slots: Map<string, Animation> | null;
}

/** The node's runs, made on first use; null for a destroyed node. */
export function motionOf(node: AnimatedNode): NodeMotion | null {
  const id = node.id;
  if (id === NULL) {
    return null;
  }
  const animations = node.renderer.nodes.animations;
  let motion = animations[id] as NodeMotion | null;
  if (motion === null || motion === undefined) {
    motion = { owners: new Map(), slots: null };
    animations[id] = motion;
  }
  return motion;
}

interface FastTrack {
  /** The store buffer the prop lives in, and its stride. */
  array: 'f64' | 'u32';
  stride: number;
  /** The prop's offset in the node's record (NodeLayout.ts). */
  field: number;
  bits: number;
}

const f64Track = (field: number, bits: number): FastTrack => ({
  array: 'f64',
  stride: F_STRIDE,
  field,
  bits,
});
const colorTrack = (field: number): FastTrack => ({
  array: 'u32',
  stride: I_STRIDE,
  field,
  bits: DIRTY_COLOR,
});

const FAST: Record<string, FastTrack | undefined> = {
  x: f64Track(F_X, DIRTY_LOCAL),
  y: f64Track(F_Y, DIRTY_LOCAL),
  w: f64Track(F_W, DIRTY_LOCAL | DIRTY_SHADER),
  h: f64Track(F_H, DIRTY_LOCAL | DIRTY_SHADER),
  alpha: f64Track(F_ALPHA, DIRTY_ALPHA),
  scaleX: f64Track(F_SCALE_X, DIRTY_LOCAL),
  scaleY: f64Track(F_SCALE_Y, DIRTY_LOCAL),
  rotation: f64Track(F_ROTATION, DIRTY_LOCAL),
  mountX: f64Track(F_MOUNT_X, DIRTY_LOCAL),
  mountY: f64Track(F_MOUNT_Y, DIRTY_LOCAL),
  pivotX: f64Track(F_PIVOT_X, DIRTY_LOCAL),
  pivotY: f64Track(F_PIVOT_Y, DIRTY_LOCAL),
  translateX: f64Track(F_TRANSLATE_X, DIRTY_LOCAL),
  translateY: f64Track(F_TRANSLATE_Y, DIRTY_LOCAL),
  colorTl: colorTrack(I_COLOR_TL),
  colorTr: colorTrack(I_COLOR_TR),
  colorBl: colorTrack(I_COLOR_BL),
  colorBr: colorTrack(I_COLOR_BR),
};

const GROUPS: Record<string, string[] | undefined> = {
  scale: ['scaleX', 'scaleY'],
  mount: ['mountX', 'mountY'],
  pivot: ['pivotX', 'pivotY'],
  color: ['colorTl', 'colorTr', 'colorBl', 'colorBr'],
  colorTop: ['colorTl', 'colorTr'],
  colorBottom: ['colorBl', 'colorBr'],
  colorLeft: ['colorTl', 'colorBl'],
  colorRight: ['colorTr', 'colorBr'],
};

type Arr = Float64Array | Uint32Array;

/**
 * A track's entries in `Animation.ints` and in `Animation.refs`, TRACK of
 * each from `i * TRACK`. In `ints`: a fast track's dirty bits, its buffer's
 * stride and its field (its slot is `id * stride + field`), and 1 when the
 * track blends as a colour. In `refs`: a fast track's store buffer and the
 * buffer's name in the store (`rebind` re-reads it), null for the others;
 * a setter track's object (null for a shaderProps track) and key, null for
 * a fast track.
 */
const TRACK = 4;
const T_BITS = 0;
const T_STRIDE = 1;
const T_FIELD = 2;
const T_COLOR = 3;
const R_ARRAY = 0;
const R_NAME = 1;
const R_OBJECT = 2;
const R_KEY = 3;

/**
 * `Animation.stoppedResolve` from `start()` until a `waitUntilStopped()`
 * call makes the run's promise: a run is under way, nobody waits on it.
 */
const noWaiter = (): void => {};

/** `Animation.shaderTracks` values. */
const SHADER_TRACK = 1;
const RAW_TRACK = 2;

/**
 * The props of the node's shader, or null: without a shader, or with an
 * object in `node.shader` that is no shader (no `props`), which the scene
 * pass draws with Default and whose tracks skip their writes.
 */
function shaderPropsOf(node: AnimatedNode): Record<string, unknown> | null {
  const shader = node.shader as {
    props?: Record<string, unknown> | null;
  } | null;
  if (shader === null) {
    return null;
  }
  const props = shader.props;
  return props === undefined || props === null ? null : props;
}

/** The keys of `sp` that hold a value: an undefined one makes no track. */
function definedCount(sp: Record<string, unknown>): number {
  let n = 0;
  for (const k in sp) {
    if (sp[k] !== undefined) {
      n++;
    }
  }
  return n;
}

/**
 * The props a shader's type declares colours (AdvancedProp `color`), from
 * the registry's record on the shader; null for an object that has none.
 */
function colorPropsOf(shader: object): string[] | null {
  const rec = (shader as { _rec?: { colors?: string[] } | null })._rec;
  if (rec === undefined || rec === null) {
    return null;
  }
  const colors = rec.colors;
  return colors === undefined ? null : colors;
}

/**
 * One animation: the controller object plus its tracks. Tracks are parallel
 * arrays so `step` allocates nothing, four of them (`starts`, `targets`,
 * `ints` and `refs`) so that starting an animation allocates little. A
 * "fast" track writes the prop's slot
 * in a store buffer (`id * stride + field`) and marks dirty bits; a "setter" track writes `object[key]` through a
 * setter (zIndex, text w/h); a shaderProps track writes through the
 * accessors of the node's current shader.
 *
 * A prop has one run (contracts.ts): `keys` names each track's prop, and the
 * node's `NodeMotion.owners` the run that drives it. A leg that starts takes
 * each of its props from the run driving it, with the value and the speed
 * the prop has; that run drops the track (`live`), and stops when it has
 * none left.
 */
export class Animation implements IAnimationController {
  state: AnimationControllerState = 'stopped';
  progress = 0;
  duration: number;
  readonly delay: number;
  /**
   * The wait the next `start()` begins with, in ms: `delay` after `stop()`,
   * what was left of a wait at `pause()`.
   */
  delayFor: number;
  /**
   * While active: when the current wait (`delay`, `repeatDelay`) ends, on
   * the manager's clock; -Infinity once the animation runs. A wait is a
   * deadline, not steps: the loop sleeps through it (no frame while every
   * active animation waits) and wakes for the earliest one
   * (`AnimationManager.wakeAt`), and the first step after it ends advances
   * by the time since it ended.
   */
  waitEnd = -Infinity;
  /**
   * `start()` began a wait that the first step anchors: it counts from one
   * step before that frame, as the run does (`firstStep`), so animations
   * started between the same two frames end their delays together.
   * `waitEnd` until then is the clock's estimate.
   */
  private anchorWait = false;
  loop: boolean;
  readonly repeat: number;
  readonly repeatDelay: number;
  /** `repeatsLeft` is reset to this by `stop()`; see the constructor. */
  private readonly repeatsTotal: number;
  repeatsLeft: number;
  stopMethod: 'reverse' | false;
  /**
   * Whether this animation was constructed with `stopMethod: 'reverse'`.
   * `stopMethod` itself is mutated during a run (cleared after a one-shot
   * reverse, see `reverse()`), so a repeat that should play forward-then-back
   * again needs the original intent preserved separately.
   */
  private readonly reverses: boolean;
  /**
   * Whether `starts`/`targets` are currently swapped relative to their
   * construction-time orientation (toggled by `reverse()`). `stop()` uses
   * this to always leave a stopped animation resting in its original,
   * forward orientation.
   */
  private reversed = false;
  /** The settings it was made with: `animateProp` reuses it for the same object. */
  readonly settings: Partial<AnimationSettings>;
  /** The easing as given, for the slope a velocity read needs. */
  private readonly easing: string | TimingFunction;
  /** A custom easing function; null for a built-in easing (a name). */
  private readonly timing: TimingFunction | null;
  /**
   * How `ease` evaluates the easing (EASE_*, common/easing.ts): a built-in
   * one in place, a custom TimingFunction through `timing`.
   */
  private easeKind = EASE_CUSTOM;
  /** A cubic bezier's coefficients, x(t) and y(t) (`EasingCurve`). */
  private xa = 0;
  private xb = 0;
  private xc = 0;
  private ya = 0;
  private yb = 0;
  private yc = 0;
  /**
   * `1 - a` of the sampling form (contracts.ts) the next `write` applies:
   * the eased progress, less the carried leg's Hermite term. `ease` writes
   * it and `write` reads it, and `progress`, from the instance: a double
   * passed to or returned from a call V8 does not inline is boxed, a heap
   * number per animation per frame each.
   */
  private eased = 0;
  /**
   * `b` of the sampling form: what a track's `vel` adds per unit of speed.
   * A spring's from its solver, a carried leg's from the Hermite term; 0
   * otherwise.
   */
  private basis = 0;
  /**
   * The spring of a `spring` animation, null for an eased one. `ease`
   * samples it once a frame for all tracks.
   */
  private readonly spring: Spring | null;
  /** A spring's starting speed for a prop at rest, in units per second. */
  private readonly restVelocity: number;
  /**
   * Per track, the speed the leg began with, in units per second: what a
   * spring starts at, or what a carried leg carries. Null while no leg has
   * needed one.
   */
  private vel: Float64Array | null = null;
  /** The leg carries speed through the Hermite term (an eased leg only). */
  private carrying = false;
  /** The carried leg's `c` (common/carry.ts). */
  private carryC = 0;
  /** The curve's carry record, null for a step or before it is needed. */
  private curve: CarryCurve | null = null;
  /** Has played: a later `start()` plays again from the values it began at. */
  private played = false;
  /** Position in the manager's active list, -1 when inactive. */
  index = -1;
  /**
   * The manager's frame counter as of this animation's last `step()` this
   * frame, -1 when never stepped. Lets the manager's loop skip an animation
   * a re-entrant unregister already moved into an index it has not visited
   * yet this frame, so it is never stepped twice in one frame.
   */
  stepFrame = -1;
  /**
   * The next step is the run's first: `start()` (from stopped or paused)
   * or `retarget()` armed it, and `step` limits it to one frame.
   */
  private firstStep = false;

  readonly manager: AnimationManager;
  readonly node: AnimatedNode;

  readonly count: number;
  private readonly starts: Float64Array;
  private readonly targets: Float64Array;
  /**
   * TRACK entries per track (T_*). Uint16, not Int32: eight tracks' entries
   * fit in 64 bytes, as their `starts` and `targets` do, V8's limit for a
   * typed array kept on its heap; a larger one is allocated off the heap,
   * at about six times the cost.
   */
  private readonly ints: Uint16Array;
  /** TRACK entries per track (R_*). */
  private readonly refs: unknown[];
  /** The prop each track drives, the key of `NodeMotion.owners`. */
  private readonly keys: string[];
  /** 1 while the track is this run's, 0 once another run took its prop. */
  private readonly live: Uint8Array;
  private liveCount: number;
  /** `NodeStore.generation` when the arrays were last bound; see `rebind`. */
  private gen: number;
  /**
   * Per track: 0, or SHADER_TRACK or RAW_TRACK for a shaderProps track; null
   * without one. A shaderProps track writes into the node's shader as of
   * the write, not the one it had when the animation was made (1.10 read
   * `node.shader` every frame): a shader replaced mid-run is animated in
   * its place, and a node without one skips the write.
   */
  private readonly shaderTracks: Uint8Array | null;
  /**
   * A RAW_TRACK's target is not a number (a radius array, a string) and
   * cannot be interpolated: the track writes its raw target when the run
   * ends and its raw start at progress 0 (restore()), nothing in between
   * (1.10 wrote NaN in between). Null without such a track.
   */
  private rawStarts: unknown[] | null = null;
  private rawTargets: unknown[] | null = null;

  /**
   * Null while stopped; from `start()` until `stop()`, `noWaiter` or the
   * resolve of the run's promise. The promise is made at the run's first
   * `waitUntilStopped()` call, not at `start()`: most runs have no waiter.
   */
  private stoppedResolve: (() => void) | null = null;
  private stoppedPromise: Promise<void> | null = null;

  constructor(
    manager: AnimationManager,
    node: AnimatedNode,
    props: AnimateProps,
    settings: Partial<AnimationSettings>,
  ) {
    this.manager = manager;
    this.node = node;
    this.settings = settings;
    this.duration = settings.duration ?? 0;
    this.delay = settings.delay ?? 0;
    this.delayFor = this.delay;
    this.loop = settings.loop ?? false;
    this.repeat = settings.repeat ?? 0;
    this.repeatDelay = settings.repeatDelay ?? 0;
    // `repeat` is the TOTAL number of plays (0, 1 or unset all play once;
    // matches 1.10's own type doc, "Number of times to play", and Solid's
    // DOM renderer). `repeatsLeft` counts additional plays beyond the first.
    this.repeatsTotal = (this.repeat > 1 ? this.repeat : 1) - 1;
    this.repeatsLeft = this.repeatsTotal;
    this.stopMethod = settings.stopMethod ?? false;
    this.reverses = this.stopMethod === 'reverse';
    const easing = settings.easing ?? 'linear';
    this.easing = easing;
    const spring = settings.spring;
    if (spring !== undefined && spring !== null) {
      // A spring gives its own duration and easing.
      this.spring = Spring.from(spring);
      this.restVelocity = spring.velocity ?? 0;
      this.timing = null;
      this.easeKind = EASE_SPRING;
    } else {
      this.spring = null;
      this.restVelocity = 0;
      if (typeof easing === 'string') {
        this.timing = null;
        this.setBuiltInEasing(easing);
      } else {
        this.timing = easing;
      }
    }

    // Pass 1: count tracks. The shaderProps tracks start from the node's
    // shader props as the animation is made; without any, there are none.
    const current = shaderPropsOf(node);
    let count = 0;
    let shaderCount = 0;
    for (const key in props) {
      if (key === 'shaderProps') {
        if (current !== null) {
          shaderCount = definedCount(props[key] as Record<string, unknown>);
        }
        count += shaderCount;
        continue;
      }
      const group = GROUPS[key];
      count += group === undefined ? 1 : group.length;
    }
    this.count = count;
    this.starts = new Float64Array(count);
    this.targets = new Float64Array(count);
    this.ints = new Uint16Array(count * TRACK);
    this.refs = new Array<unknown>(count * TRACK);
    this.keys = new Array<string>(count);
    this.live = new Uint8Array(count);
    this.liveCount = count;
    this.shaderTracks = shaderCount === 0 ? null : new Uint8Array(count);

    // Pass 2: fill tracks.
    let i = 0;
    const store = node.renderer.nodes;
    this.gen = store.generation;
    const isText =
      node.id !== NULL &&
      (store.u32[node.id * I_STRIDE + I_STATE]! & ST_TEXT) !== 0;
    for (const key in props) {
      if (key === 'shaderProps') {
        if (current !== null) {
          i = this.fillShaderTracks(
            i,
            current,
            props[key] as Record<string, unknown>,
            colorPropsOf(node.shader!),
          );
        }
        continue;
      }
      const value = props[key] as number;
      const group = GROUPS[key];
      if (group === undefined) {
        this.fillTrack(i++, store, key, value, isText);
      } else {
        for (let g = 0; g < group.length; g++) {
          this.fillTrack(i++, store, group[g]!, value, isText);
        }
      }
    }
    this.live.fill(1);
  }

  /**
   * A built-in easing by name, for `ease` to evaluate in place: its kind
   * and a cubic bezier's coefficients, resolved as getTimingFunction
   * resolves them (common/easing.ts: a built-in name from its table, a
   * cubic-bezier string from a bounded cache, parsed on a miss). A name
   * that resolves to nothing (warned there) eases linearly, as
   * getTimingFunction falls back.
   */
  private setBuiltInEasing(name: string): void {
    const curve = resolveEasing(name);
    if (curve === null) {
      this.easeKind = EASE_LINEAR;
      return;
    }
    this.easeKind = curve.kind;
    this.xa = curve.xa;
    this.xb = curve.xb;
    this.xc = curve.xc;
    this.ya = curve.ya;
    this.yb = curve.yb;
    this.yc = curve.yc;
  }

  private fillTrack(
    i: number,
    store: NodeStore,
    key: string,
    value: number,
    isText: boolean,
  ): void {
    this.keys[i] = key;
    const fast = FAST[key];
    const useFast =
      fast !== undefined && !(isText === true && (key === 'w' || key === 'h'));
    if (useFast === true) {
      const arr = store[fast!.array];
      const o = i * TRACK;
      const ints = this.ints;
      const refs = this.refs;
      refs[o + R_ARRAY] = arr;
      refs[o + R_NAME] = fast!.array;
      refs[o + R_OBJECT] = null;
      refs[o + R_KEY] = null;
      ints[o + T_STRIDE] = fast!.stride;
      ints[o + T_FIELD] = fast!.field;
      ints[o + T_BITS] = fast!.bits;
      ints[o + T_COLOR] = key.indexOf('color') !== -1 ? 1 : 0;
      this.starts[i] = arr[this.node.id * fast!.stride + fast!.field]! || 0;
      this.targets[i] = value;
      return;
    }
    const target = this.node as unknown as Record<string, number>;
    this.setSetterTrack(i, target, key, target[key] || 0, value);
  }

  /**
   * The shaderProps tracks `sp`, from index `i`, starting from `current`
   * (the node's shader props as the animation is made); returns the next
   * index. A number interpolates, as a colour when the prop's name holds
   * `color` (1.10) or its type declares it one (`colorProps`).
   */
  private fillShaderTracks(
    i: number,
    current: Record<string, unknown>,
    sp: Record<string, unknown>,
    colorProps: string[] | null,
  ): number {
    let at = i;
    for (const k in sp) {
      const value = sp[k];
      if (value === undefined) {
        continue;
      }
      this.keys[at] = 'shader.' + k;
      const start = current[k];
      if (typeof value !== 'number') {
        this.shaderTracks![at] = RAW_TRACK;
        this.setRawTrack(at++, k, start, value);
        continue;
      }
      this.shaderTracks![at] = SHADER_TRACK;
      // 1.10: an array start (a radius) animates from its first element.
      this.setSetterTrack(
        at,
        null,
        k,
        ((Array.isArray(start) === true
          ? (start as number[])[0]
          : start) as number) || 0,
        value,
      );
      if (colorProps !== null && colorProps.indexOf(k) !== -1) {
        this.ints[at * TRACK + T_COLOR] = 1;
      }
      at++;
    }
    return at;
  }

  /**
   * A shaderProps track whose target is not a number. An array start is
   * copied: it is the shader's own array, which an alias write such as
   * `top-left` changes in place.
   */
  private setRawTrack(
    i: number,
    key: string,
    start: unknown,
    target: unknown,
  ): void {
    if (this.rawStarts === null) {
      this.rawStarts = new Array<unknown>(this.count);
      this.rawTargets = new Array<unknown>(this.count);
    }
    this.rawStarts[i] =
      Array.isArray(start) === true ? (start as unknown[]).slice() : start;
    this.rawTargets![i] = target;
    this.setSetterTrack(i, null, key, 0, 0);
  }

  /** `target` is null for a shaderProps track (see `shaderTracks`). */
  private setSetterTrack(
    i: number,
    target: Record<string, number> | null,
    key: string,
    start: number,
    value: number,
  ): void {
    const o = i * TRACK;
    const refs = this.refs;
    refs[o + R_ARRAY] = null;
    refs[o + R_NAME] = null;
    refs[o + R_OBJECT] = target;
    refs[o + R_KEY] = key;
    this.ints[o + T_BITS] = 0;
    this.ints[o + T_COLOR] = key.indexOf('color') !== -1 ? 1 : 0;
    this.starts[i] = start;
    this.targets[i] = value;
  }

  start(): Animation {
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

  /** Registers the run: its next step is its first. */
  private arm(): void {
    if (this.stoppedResolve === null) {
      this.stoppedResolve = noWaiter;
    }
    // The wait left (`delayFor`) begins now, unless one is under way (a
    // retarget inside a delay goes on with it). Before register(): the loop
    // reads it to decide whether the frame the registration asks for is
    // followed by another.
    if (this.index === -1) {
      const delayFor = this.delayFor;
      this.waitEnd =
        delayFor > 0 ? this.manager.waitClock() + delayFor : -Infinity;
      this.anchorWait = delayFor > 0;
    }
    this.manager.register(this);
    this.state = 'scheduled';
    this.firstStep = true;
  }

  stop(): Animation {
    this.manager.unregister(this);
    this.release();
    const resolve = this.stoppedResolve;
    this.stoppedResolve = null;
    this.stoppedPromise = null;
    this.progress = 0;
    this.eased = 0;
    this.basis = 0;
    this.delayFor = this.delay;
    this.waitEnd = -Infinity;
    this.anchorWait = false;
    this.repeatsLeft = this.repeatsTotal;
    // Always rest in the forward orientation: mid-reverse-leg or after an
    // odd number of ping-pong laps, starts/targets are currently swapped
    // (`reversed`), which would otherwise make restore() write the current
    // target instead of the original start, and a later start() replay the
    // reversed leg instead of the forward one. Restoring stopMethod from
    // `reverses` (not just leaving it alone) matters too: a one-shot
    // reverse run's forward leg clears stopMethod when it swaps, so without
    // this an animateProp controller reused (retarget(), never stop()) with
    // a reverse settings object would silently stop reversing.
    if (this.reversed === true) {
      this.reverse();
    }
    this.stopMethod = this.reverses === true ? 'reverse' : false;
    this.state = 'stopped';
    if (resolve !== null) {
      resolve();
    }
    return this;
  }

  pause(): Animation {
    // Inside a wait, what is left of it is what start() waits.
    const waitEnd = this.waitEnd;
    if (this.index !== -1 && waitEnd > -Infinity) {
      const left = waitEnd - this.manager.waitClock();
      this.delayFor = left > 0 ? left : 0;
    }
    this.waitEnd = -Infinity;
    this.manager.unregister(this);
    this.state = 'paused';
    return this;
  }

  restore(): Animation {
    this.stop();
    this.eased = 0;
    this.write();
    return this;
  }

  waitUntilStopped(): Promise<void> {
    if (this.stoppedResolve === null) {
      return Promise.resolve();
    }
    if (this.stoppedPromise === null) {
      this.stoppedPromise = new Promise<void>((resolve) => {
        this.stoppedResolve = resolve;
      });
    }
    return this.stoppedPromise;
  }

  /**
   * Re-read every fast track's array from the store by name, when the store
   * has grown (and replaced every typed array) since the last bind. Setter
   * tracks have no array to rebind (a null R_NAME). Called at the start of
   * `write` and `retarget`, the only places that touch the arrays.
   */
  private rebind(store: NodeStore): void {
    if (store.generation === this.gen) {
      return;
    }
    const end = this.count * TRACK;
    const refs = this.refs;
    for (let o = 0; o < end; o += TRACK) {
      const name = refs[o + R_NAME] as 'f64' | 'u32' | null;
      if (name !== null) {
        refs[o + R_ARRAY] = store[name];
      }
    }
    this.gen = store.generation;
  }

  /**
   * The speed of the first prop this run still drives, in its units per
   * second, at the run's progress: 0 unless the run is under way (not
   * stopped, paused or waiting out a delay). A run not yet stepped reports
   * the speed it starts with, so that one replaced within a frame hands
   * that speed on.
   */
  get velocity(): number {
    const n = this.count;
    for (let i = 0; i < n; i++) {
      if (this.live[i] === 1) {
        return this.trackVelocity(i);
      }
    }
    return 0;
  }

  /** Under way: running or scheduled, and past its delay. */
  private moving(): boolean {
    return (
      (this.state === 'running' || this.state === 'scheduled') &&
      this.delayFor <= 0
    );
  }

  /** The speed of track `i` now, in units per second; see `velocity`. */
  private trackVelocity(i: number): number {
    if (this.moving() === false) {
      return 0;
    }
    if (
      this.ints[i * TRACK + T_COLOR] === 1 ||
      (this.shaderTracks !== null && this.shaderTracks[i] === RAW_TRACK)
    ) {
      return 0;
    }
    const d = this.starts[i]! - this.targets[i]!;
    const v = this.vel === null ? 0 : this.vel[i]!;
    const spring = this.spring;
    if (spring !== null) {
      return spring.velocityOf(d, v);
    }
    const duration = this.duration;
    if (duration <= 0) {
      return 0;
    }
    const curve = this.curveOf();
    if (curve === null) {
      return 0;
    }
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
    return (d * da * 1000) / duration + v * db;
  }

  /** The easing's carry record (null for a step); found once per run. */
  private curveOf(): CarryCurve | null {
    if (this.curve === null && this.easeKind !== EASE_STEP_START && this.easeKind !== EASE_STEP_END) {
      this.curve = carryCurve(this.easing);
    }
    return this.curve;
  }

  /** This run's track for prop `key`, -1 when it has none. */
  private trackOf(key: string): number {
    const keys = this.keys;
    const n = this.count;
    for (let i = 0; i < n; i++) {
      if (keys[i] === key && this.live[i] === 1) {
        return i;
      }
    }
    return -1;
  }

  /** Another run took track `i`'s prop: a run left with none stops. */
  private drop(i: number): void {
    if (this.live[i] === 0) {
      return;
    }
    this.live[i] = 0;
    this.liveCount--;
    if (this.liveCount === 0) {
      this.stop();
    }
  }

  /** Gives up the props this run drives, at its end. */
  private release(): void {
    const id = this.node.id;
    if (id === NULL) {
      return;
    }
    const motion = this.node.renderer.nodes.animations[id] as NodeMotion | null;
    if (motion === null || motion === undefined) {
      return;
    }
    const owners = motion.owners;
    const keys = this.keys;
    const n = this.count;
    for (let i = 0; i < n; i++) {
      if (this.live[i] === 1 && owners.get(keys[i]!) === this) {
        owners.delete(keys[i]!);
      }
    }
  }

  /**
   * Begins a leg: every prop becomes this run's, taken from the run that
   * drives it. With `fromHere`, a prop another run (or this one) moves goes
   * on from its value and at its speed (a carried leg); without, the leg
   * starts from the values it began at and carries nothing. With
   * `retarget`, every track starts from its prop's value now and heads for
   * `target`.
   */
  private begin(fromHere: boolean, retarget: boolean, target: number): void {
    const motion = motionOf(this.node);
    if (motion === null) {
      return;
    }
    const n = this.count;
    const owners = motion.owners;
    const keys = this.keys;
    const spring = this.spring;
    // A leg that loops, repeats, turns round or waits carries nothing: the
    // speed would come back on a later lap, or after the wait.
    const mayCarry =
      fromHere === true &&
      this.loop === false &&
      this.repeatsTotal === 0 &&
      this.reverses === false &&
      this.delay <= 0 &&
      (spring !== null || (this.duration > 0 && this.curveOf() !== null));
    let vel = this.vel;
    let carried = false;
    for (let i = 0; i < n; i++) {
      const key = keys[i]!;
      const owner = owners.get(key);
      let v = NaN;
      if (owner !== undefined) {
        const j = owner === this ? i : owner.trackOf(key);
        if (j !== -1) {
          if (mayCarry === true && owner.moving() === true) {
            v = owner.trackVelocity(j);
          }
          if (owner !== this) {
            owner.drop(j);
          }
        }
      }
      if (v === v) {
        carried = true;
        if (vel === null) {
          vel = this.vel = new Float64Array(n);
        }
        vel[i] = v;
      } else if (vel !== null) {
        vel[i] = NaN;
      }
      owners.set(key, this);
    }
    // Every track is this run's again; the speeds are read, so the run may
    // reset.
    this.live.fill(1);
    this.liveCount = n;
    this.progress = 0;
    this.eased = 0;
    this.basis = 0;
    if (retarget === true) {
      this.retargetTracks(target);
    } else if (carried === true) {
      // A carried prop goes on from where it is.
      this.readStarts(vel!);
    }
    this.played = true;
    if (spring !== null) {
      this.springLeg(vel);
      return;
    }
    this.carrying = carried === true && mayCarry === true;
    if (this.carrying === false) {
      if (vel !== null) {
        vel.fill(0);
      }
      return;
    }
    // The carried speeds, capped toward each target (common/carry.ts).
    const curve = this.curve!;
    this.carryC = curve.c;
    const ints = this.ints;
    for (let i = 0; i < n; i++) {
      const v = vel![i]!;
      vel![i] =
        v !== v || ints[i * TRACK + T_COLOR] === 1
          ? 0
          : carriedSpeed(v, this.starts[i]!, this.targets[i]!, this.duration, curve);
    }
  }

  /**
   * A spring leg: each prop starts at its carried speed or, at rest, at the
   * spring's `velocity` (a colour at none), and the run lasts until every
   * prop is within its rest delta of its target (common/spring.ts).
   */
  private springLeg(vel: Float64Array | null): void {
    const spring = this.spring!;
    const n = this.count;
    const ints = this.ints;
    const shaderTracks = this.shaderTracks;
    if (vel === null && this.restVelocity !== 0) {
      vel = this.vel = new Float64Array(n).fill(NaN);
    }
    let longest = 0;
    for (let i = 0; i < n; i++) {
      const raw = shaderTracks !== null && shaderTracks[i] === RAW_TRACK;
      const color = ints[i * TRACK + T_COLOR] === 1;
      let v = 0;
      if (vel !== null) {
        v = vel[i]!;
        if (v !== v) {
          v = this.restVelocity;
        }
        if (raw === true || color === true) {
          v = 0;
        }
        vel[i] = v;
      }
      let d = this.starts[i]! - this.targets[i]!;
      if (raw === true) {
        d = 0;
      } else if (color === true) {
        // A colour blends on a 0..1 progress.
        d = d === 0 ? 0 : 1;
      }
      // A colour rests on its blend, also one a shader flags without
      // 'color' in its name (`border-fill`).
      const ms = spring.restTime(
        d,
        v,
        restDelta(color === true ? 'color' : this.keys[i]!),
      );
      if (ms > longest) {
        longest = ms;
      }
    }
    this.duration = longest;
    spring.sample(0);
  }

  /** Every track's start is its prop's value now; `targets` stay. */
  private readStarts(vel: Float64Array): void {
    this.rebind(this.node.renderer.nodes);
    const n = this.count;
    for (let i = 0; i < n; i++) {
      const v = vel[i]!;
      if (v === v) {
        this.starts[i] = this.valueOf(i);
      }
    }
  }

  /** The value track `i`'s prop has now. */
  private valueOf(i: number): number {
    const o = i * TRACK;
    const refs = this.refs;
    const arr = refs[o + R_ARRAY] as Arr | null;
    if (arr !== null) {
      const ints = this.ints;
      return arr[this.node.id * ints[o + T_STRIDE]! + ints[o + T_FIELD]!]! || 0;
    }
    const key = refs[o + R_KEY] as string;
    const object = refs[o + R_OBJECT] as Record<string, number> | null;
    if (object !== null) {
      return object[key] || 0;
    }
    // A shaderProps track reads the node's shader as of now; one whose
    // target is no number keeps its start.
    const shaderProps = shaderPropsOf(this.node);
    if (this.shaderTracks![i] === RAW_TRACK || shaderProps === null) {
      return this.starts[i]!;
    }
    const value = shaderProps[key];
    return (
      ((Array.isArray(value) === true
        ? (value as number[])[0]
        : value) as number) || 0
    );
  }

  /**
   * animateProp with the same settings object: a new leg from where every
   * prop is to `target`, taken over from the run that drives it (this one,
   * while it runs) with the speed it has.
   */
  retarget(target: number): Animation {
    if (this.node.id === NULL) {
      return this;
    }
    this.begin(true, true, target);
    // A new leg: armed again, also when the run is under way.
    this.arm();
    return this;
  }

  /** Re-read every track's start from the current value and set a new target. */
  private retargetTracks(target: number): void {
    this.rebind(this.node.renderer.nodes);
    const n = this.count;
    for (let i = 0; i < n; i++) {
      // A shaderProps track keeps its start. The test is defensive only:
      // retarget serves animateProp, whose one track is a node prop.
      this.starts[i] = this.valueOf(i);
      this.targets[i] = target;
    }
    // A reused controller (animateProp with the same settings object) must
    // resume in its forward orientation, exactly like stop() guarantees:
    // reused mid-reverse-leg or after an odd number of ping-pong laps,
    // `reversed` and `stopMethod` are left over from BEFORE this retarget
    // and no longer describe the freshly-read starts/targets above. Left
    // alone, a one-shot reverse run would finish this leg and call stop()
    // instead of entering the reverse leg (stopMethod already cleared by
    // the earlier leg), and stop()'s own reversed-swap would then corrupt
    // the very pair just set here, so restore() writes the new target
    // instead of the value at retarget time. Reset all three the same way
    // stop() does.
    this.reversed = false;
    this.stopMethod = this.reverses === true ? 'reverse' : false;
    this.repeatsLeft = this.repeatsTotal;
  }

  /** Advance by `dt` ms. Called by the manager. */
  step(dt: number): void {
    let remaining = dt;
    // A run's first step advances one frame at most (`maxFirstStep`). The
    // frame delta runs from the last drawn frame, so it holds the work that
    // started the run: a 46 ms key handler would open a 200 ms animation
    // 23% of the way in. A resume after pause() and a restart after stop()
    // are limited too, for the same reason. The delay counts from the start
    // as the run does: from one such step before this frame. Laps and
    // repeats are not limited.
    if (this.firstStep === true) {
      this.firstStep = false;
      const max = this.manager.maxFirstStep;
      if (remaining > max) {
        remaining = max;
      }
      if (this.anchorWait === true) {
        this.anchorWait = false;
        this.waitEnd = this.manager.now - remaining + this.delayFor;
      }
    }
    const waitEnd = this.waitEnd;
    if (waitEnd > -Infinity) {
      const late = this.manager.now - waitEnd;
      if (late < 0) {
        return;
      }
      // The run began `late` ms ago, within this frame's step when a frame
      // came by the end of the delay. A wake that came later (a timer held
      // up) begins one step in, as a run's first step does.
      if (late < remaining) {
        remaining = late;
      }
      this.waitEnd = -Infinity;
      this.delayFor = 0;
    }
    if (this.state === 'scheduled') {
      this.state = 'running';
    }
    const duration = this.duration;
    if (duration === 0) {
      this.progress = 1;
    } else {
      this.progress += remaining / duration;
    }
    let finished = false;
    if (this.progress >= 1) {
      if (this.loop === true) {
        this.progress = this.progress % 1;
        this.waitFor(this.delay);
        // Ping-pong: a looping animation with stopMethod 'reverse' swaps
        // direction at every wrap instead of always playing forward.
        // `reverse()` never clears `stopMethod` here because `this.loop` is
        // true, so this keeps firing on every lap.
        if (this.stopMethod === 'reverse') {
          this.reverse();
        }
      } else {
        this.progress = 1;
        finished = true;
      }
    }
    // Linear, the default, here: a lone animation's step is optimized long
    // before a method it calls once a frame, which boxes the doubles it
    // reads until it is.
    if (this.easeKind === EASE_LINEAR) {
      this.eased = this.progress;
    } else {
      this.ease();
    }
    if (this.carrying === true) {
      // The carried leg's Hermite term (common/carry.ts): one cubic a run.
      const p = this.progress;
      const h = p * (1 - p) * (1 - p);
      this.eased -= this.carryC * h;
      this.basis = (this.duration / 1000) * h;
    }
    this.write();
    if (finished === false) {
      return;
    }
    if (this.stopMethod === 'reverse') {
      this.reverse();
      this.progress = 0;
      this.waitFor(this.delay);
      return;
    }
    if (this.repeatsLeft > 0) {
      this.repeatsLeft--;
      this.progress = 0;
      this.waitFor(this.repeatDelay);
      if (this.reverses === true) {
        // The forward leg's reverse() above cleared stopMethod (loop is
        // false in this branch); swap the tracks back and restore it so the
        // repeat plays forward then back again, instead of replaying just
        // the reversed leg.
        this.reverse();
        this.stopMethod = 'reverse';
      }
      return;
    }
    this.stop();
  }

  /** A wait of `ms` from this frame: before a lap, a repeat, the way back. */
  private waitFor(ms: number): void {
    this.delayFor = ms;
    this.waitEnd = ms > 0 ? this.manager.now + ms : -Infinity;
  }

  /**
   * `eased` from `progress`, for every easing but linear (`step` applies
   * it): a built-in easing in place, its doubles in locals and fields; a
   * custom TimingFunction through its call, which boxes the progress it
   * takes and the value it returns unless V8 inlines it (an app's own
   * function).
   */
  private ease(): void {
    const kind = this.easeKind;
    const time = this.progress;
    if (kind === EASE_SPRING) {
      const spring = this.spring!;
      spring.sample(time * this.duration);
      this.eased = 1 - spring.a;
      this.basis = spring.b;
      return;
    }
    if (kind === EASE_CUSTOM) {
      this.eased = this.timing!(time);
      return;
    }
    if (kind === EASE_STEP_START) {
      this.eased = 1;
      return;
    }
    if (kind === EASE_STEP_END) {
      this.eased = time === 1 ? 1 : 0;
      return;
    }
    // A cubic bezier, solved as getTimingFunction's solves it (bezierTiming,
    // common/easing.ts): Newton's method on x(t) = time, bisection where
    // the slope vanishes, then y(t).
    if (time >= 1.0) {
      this.eased = 1;
      return;
    }
    if (time <= 0) {
      this.eased = 0;
      return;
    }
    const xa = this.xa;
    const xb = this.xb;
    const xc = this.xc;
    let t = 0.5;
    let solved = false;
    for (let it = 0; it < 20; it++) {
      const dx = time - t * (t * (t * xa + xb) + xc);
      if (dx > -1e-8 && dx < 1e-8) {
        solved = true;
        break;
      }
      const slope = t * (t * (3 * xa) + 2 * xb) + xc;
      if (slope > -1e-10 && slope < 1e-10) {
        break;
      }
      t += dx / slope;
    }
    if (solved === false) {
      let lo = 0;
      let hi = 1;
      for (let it = 0; it < 20; it++) {
        t = 0.5 * (lo + hi);
        const dx = time - t * (t * (t * xa + xb) + xc);
        if (dx > -1e-8 && dx < 1e-8) {
          break;
        }
        if (dx < 0) {
          hi = t;
        } else {
          lo = t;
        }
      }
    }
    this.eased = t * (t * (t * this.ya + this.yb) + this.yc);
  }

  /** Apply `progress`, `eased` and `basis` to every track this run drives. */
  private write(): void {
    // Nothing to write for a destroyed node (e.g. restore() called late): a
    // fast-track write to index -1 and a markDirty(NULL) call are no-ops, a
    // zIndex/w/h setter track guards itself against a NULL id, and a
    // destroyed handle's `shader` reads null. A destroyed handle's id never
    // changes back, so this guard is permanent once tripped.
    if (this.node.id === NULL) {
      return;
    }
    const store = this.node.renderer.nodes;
    this.rebind(store);
    const progress = this.progress;
    const eased = this.eased;
    // Null for every animation but a spring or a carried leg begun with a
    // speed; its tracks' speeds times `basis` are what they add.
    const vel = this.vel;
    const basis = this.basis;
    const id = this.node.id;
    const n = this.count;
    const starts = this.starts;
    const targets = this.targets;
    const ints = this.ints;
    const refs = this.refs;
    const live = this.live;
    const shaderTracks = this.shaderTracks;
    // Read once per write: the node's current shader (see shaderTracks).
    const shaderProps = shaderTracks === null ? null : shaderPropsOf(this.node);
    // Every fast track of this animation targets the same node (`id`), so
    // OR their dirty bits together and mark dirty once instead of once per
    // track.
    let bitsOr = 0;
    for (let i = 0; i < n; i++) {
      if (live[i] === 0) {
        continue;
      }
      const o = i * TRACK;
      const shaderTrack = shaderTracks === null ? 0 : shaderTracks[i]!;
      if (shaderTrack === RAW_TRACK) {
        // Its ends only.
        if (shaderProps !== null && (progress === 1 || progress === 0)) {
          shaderProps[refs[o + R_KEY] as string] =
            progress === 1 ? this.rawTargets![i] : this.rawStarts![i];
        }
        continue;
      }
      const start = starts[i]!;
      const target = targets[i]!;
      let v: number;
      if (progress === 1) {
        v = target;
      } else if (progress === 0) {
        v = start;
      } else if (ints[o + T_COLOR] === 1) {
        v = mergeColorProgress(start, target, eased);
      } else {
        v = start + (target - start) * eased;
        if (vel !== null) {
          v += vel[i]! * basis;
        }
      }
      const arr = refs[o + R_ARRAY] as Arr | null;
      if (arr !== null) {
        arr[id * ints[o + T_STRIDE]! + ints[o + T_FIELD]!] = v;
        bitsOr |= ints[o + T_BITS]!;
      } else if (shaderTrack === SHADER_TRACK) {
        if (shaderProps !== null) {
          shaderProps[refs[o + R_KEY] as string] = v;
        }
      } else {
        (refs[o + R_OBJECT] as Record<string, number>)[
          refs[o + R_KEY] as string
        ] = v;
      }
    }
    if (bitsOr !== 0) {
      store.markDirty(id, bitsOr);
    }
  }

  private reverse(): void {
    const n = this.count;
    for (let i = 0; i < n; i++) {
      const t = this.starts[i]!;
      this.starts[i] = this.targets[i]!;
      this.targets[i] = t;
    }
    const rawStarts = this.rawStarts;
    if (rawStarts !== null) {
      const rawTargets = this.rawTargets!;
      for (let i = 0; i < n; i++) {
        const t = rawStarts[i];
        rawStarts[i] = rawTargets[i];
        rawTargets[i] = t;
      }
    }
    this.reversed = !this.reversed;
    if (this.loop === false) {
      this.stopMethod = false;
    }
  }
}
