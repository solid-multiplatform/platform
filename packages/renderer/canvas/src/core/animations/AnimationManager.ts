import type { CoreNode } from '../CoreNode.js';
import type {
  IAnimationController,
  AnimationControllerState,
} from '../../common/IAnimationController.js';
import { type TimingFunction } from '../utils.js';
import { mergeColorProgress } from '../../utils.js';
import type { Spring } from '../../../../common/spring.js';

export interface PropValues {
  start: number;
  target: number;
  isColor: boolean;
  /** The prop's key among the node's runs: its name, or `shader.` and one. */
  key: string;
  /** The speed the leg began with, in units per second. */
  velocity: number;
  /** Still this run's: no other run has taken the prop. */
  live: boolean;
}

export interface AnimationConfig extends IAnimationController {
  manager: AnimationManager;
  node: CoreNode;
  duration: number;
  /**
   * The wait the next `start()` begins with, in ms: `delay` after `stop()`,
   * what was left of a wait at `pause()`.
   */
  delayFor: number;
  /**
   * While active: when the current wait (`delay`, `repeatDelay`) ends, on
   * the manager's clock; -Infinity once the animation runs. A wait is a
   * deadline, not steps: the loop sleeps through it and wakes for the
   * earliest one (`AnimationManager.wakeAt`).
   */
  waitEnd: number;
  /**
   * `start()` began a wait that the first update anchors: it counts from one
   * step before that tick, so animations started between the same two ticks
   * end their delays together. `waitEnd` until then is the clock's estimate.
   */
  anchorWait: boolean;
  delay: number;
  progress: number;
  loop: boolean;
  repeat: number;
  repeatDelay: number;
  /** Plays still to come after the current one. */
  repeatsLeft: number;
  stopMethod: 'reverse' | false;
  /** Made with `stopMethod: 'reverse'`; a one-shot reverse clears `stopMethod`. */
  reverses: boolean;
  timingFunction: TimingFunction;
  /** The spring of a `spring` animation, which then eases by it; else null. */
  spring: Spring | null;
  /**
   * `1 - a` and `b` of the sampling form (contracts.ts) as of the last
   * frame: the eased progress less a carried leg's Hermite term, and what a
   * prop's starting speed adds per unit.
   */
  eased: number;
  basis: number;
  /** A carried leg (common/carry.ts), and its `c`. */
  carrying: boolean;
  carryC: number;
  state: AnimationControllerState;
  props: Record<string, PropValues> | null;
  shaderProps: Record<string, PropValues> | null;
  // Flattened views of `props` / `shaderProps`, built once in
  // `createAnimation` and index-aligned with each other. `applyValues` runs
  // per animation per frame and both records are dictionary-mode objects
  // (they are built key by key from user input), so a `for...in` there
  // re-enumerates their keys every frame instead of hitting an enum cache.
  // The entries are the same `PropValues` objects the records hold, by
  // reference, so `reverseValues` and `restore()` keep working through
  // either view. Nothing adds or removes keys after creation.
  propKeys: string[] | null;
  propList: PropValues[] | null;
  shaderPropKeys: string[] | null;
  shaderPropList: PropValues[] | null;
  stoppedResolve: (() => void) | null;
  stoppedPromise: Promise<void> | null;
  /** animateProp with the same settings object: a new leg to `target`. */
  retarget(target: number): AnimationConfig;
}

export class AnimationManager {
  activeAnimations: AnimationConfig[] = [];

  /** The time of the frame being stepped: the Stage writes it before `update`. */
  now = 0;

  /**
   * The current time, on the frames' clock: where `start()` and `pause()`
   * read it. The Stage points it at the platform's; by hand, it is `now`.
   */
  clock: () => number = () => this.now;

  /**
   * Called when an animation joins the active list. The Stage points it at
   * its loop wake: the loop runs while an animation is active and sleeps
   * otherwise, and a started animation writes no prop until it is stepped, so
   * nothing else would ask for the tick that steps it.
   */
  onActive: (() => void) | null = null;

  /**
   * Called when an animation leaves the active list (stop(), pause(), its
   * end). The Stage points it at the loop, whose wake timer then follows
   * the delays that are left.
   */
  onInactive: (() => void) | null = null;

  /**
   * An active animation needs a tick by `until`, on the manager's clock:
   * it runs, or its delay ends by then. One that waits longer needs none:
   * the loop sleeps and wakes for it at `wakeAt()`.
   */
  dueBy(until: number): boolean {
    const active = this.activeAnimations;
    for (let i = 0; i < active.length; i++) {
      if (active[i]!.waitEnd <= until) {
        return true;
      }
    }
    return false;
  }

  /** When the earliest delay of an active animation ends; Infinity when none waits. */
  wakeAt(): number {
    const active = this.activeAnimations;
    let at = Infinity;
    for (let i = 0; i < active.length; i++) {
      const end = active[i]!.waitEnd;
      if (end > -Infinity && end < at) {
        at = end;
      }
    }
    return at;
  }

  /** A loop pause holds the waits (`hold`), at `heldAt` on the clock. */
  private held = false;
  private heldAt = 0;

  /**
   * The time waits are measured against (`start()`, `pause()`): the clock,
   * or the time a loop pause holds them at (`hold`).
   */
  waitClock(): number {
    return this.held === true ? this.heldAt : this.clock();
  }

  /**
   * The loop paused at `now`: delays stand still from here until `release`,
   * as running animations do. A run paused or started in the meantime
   * measures its wait from `now` too.
   */
  hold(now: number) {
    this.held = true;
    this.heldAt = now;
  }

  /** The loop resumed at `now`: every delay moves on by the time it was held. */
  release(now: number) {
    this.held = false;
    const ms = now - this.heldAt;
    const active = this.activeAnimations;
    for (let i = 0; i < active.length; i++) {
      active[i]!.waitEnd += ms;
    }
  }

  registerAnimation(animation: AnimationConfig) {
    if (!this.activeAnimations.includes(animation)) {
      this.activeAnimations.push(animation);
      if (this.onActive !== null) {
        this.onActive();
      }
    }
  }

  unregisterAnimation(animation: AnimationConfig) {
    const idx = this.activeAnimations.indexOf(animation);
    if (idx !== -1) {
      this.activeAnimations.splice(idx, 1);
      if (this.onInactive !== null) {
        this.onInactive();
      }
    }
  }

  update(dt: number) {
    for (let i = this.activeAnimations.length - 1; i >= 0; i--) {
      const anim = this.activeAnimations[i];
      if (!anim) continue;

      if (anim.node.destroyed) {
        anim.stop();
        continue;
      }

      const { duration, loop } = anim;
      let remainingDt = dt;

      if (anim.anchorWait === true) {
        anim.anchorWait = false;
        anim.waitEnd = this.now - remainingDt + anim.delayFor;
      }
      const waitEnd = anim.waitEnd;
      if (waitEnd > -Infinity) {
        const late = this.now - waitEnd;
        if (late < 0) {
          continue;
        }
        // The run began `late` ms ago, within this frame's step when a
        // frame came by the end of the delay; a wake that came later begins
        // one step in.
        if (late < remainingDt) {
          remainingDt = late;
        }
        anim.waitEnd = -Infinity;
        anim.delayFor = 0;
      }

      if (anim.state === 'scheduled') {
        anim.state = 'running';
      }

      if (duration === 0) {
        anim.progress = 1;
      } else {
        anim.progress += remainingDt / duration;
      }

      let isFinished = false;
      if (anim.progress >= 1) {
        if (loop) {
          anim.progress = anim.progress % 1;
          this.waitFor(anim, anim.delay);
        } else {
          anim.progress = 1;
          isFinished = true;
        }
      }

      this.applyValues(anim);

      if (isFinished) {
        if (anim.stopMethod === 'reverse') {
          this.reverseValues(anim);
          anim.progress = 0;
          this.waitFor(anim, anim.delay);
        } else if (anim.repeatsLeft > 0) {
          anim.repeatsLeft--;
          anim.progress = 0;
          this.waitFor(anim, anim.repeatDelay);
          if (anim.reverses) {
            // Back to the forward leg, to play out and back again.
            this.reverseValues(anim);
            anim.stopMethod = 'reverse';
          }
        } else {
          anim.stop();
        }
      }
    }
  }

  /** A wait of `ms` from this frame: before a lap, a repeat, the way back. */
  private waitFor(anim: AnimationConfig, ms: number) {
    anim.delayFor = ms;
    anim.waitEnd = ms > 0 ? this.now + ms : -Infinity;
  }

  private applyValues(anim: AnimationConfig) {
    const progress = anim.progress;
    let easedProgress: number;
    // What a prop's starting speed adds, per unit of it.
    let basis = 0;
    const spring = anim.spring;
    if (spring !== null) {
      spring.sample(progress * anim.duration);
      easedProgress = 1 - spring.a;
      basis = spring.b;
    } else {
      easedProgress = anim.timingFunction(progress);
      if (anim.carrying === true) {
        // The carried leg's Hermite term (common/carry.ts).
        const h = progress * (1 - progress) * (1 - progress);
        easedProgress -= anim.carryC * h;
        basis = (anim.duration / 1000) * h;
      }
    }
    anim.eased = easedProgress;
    anim.basis = basis;

    const propKeys = anim.propKeys;
    if (propKeys !== null) {
      this.writeValues(
        anim.node as unknown as Record<string, number>,
        propKeys,
        anim.propList!,
        progress,
        easedProgress,
        basis,
      );
    }

    const shaderPropKeys = anim.shaderPropKeys;
    if (shaderPropKeys !== null && anim.node.shader !== null) {
      // No update flag is raised here: `shader.props` is the defineProperty
      // facade, whose setter already raises RecalcUniforms on the owning node
      // (or requests a render when the shader has no updater).
      this.writeValues(
        anim.node.shader.props as unknown as Record<string, number>,
        shaderPropKeys,
        anim.shaderPropList!,
        progress,
        easedProgress,
        basis,
      );
    }
  }

  /**
   * Interpolate one flattened prop set onto `target`.
   *
   * @remarks
   * `progress` is loop-invariant, so the two endpoint cases are resolved once
   * outside the loop rather than re-tested per key. They snap to the exact
   * `start` / `target` values instead of trusting the easing to land on 0 and
   * 1, which is why they cannot be folded into the interpolation below.
   *
   * `keys` and `values` are index-aligned (see `createAnimation`).
   */
  private writeValues(
    target: Record<string, number>,
    keys: string[],
    values: PropValues[],
    progress: number,
    easedProgress: number,
    basis: number,
  ) {
    const len = keys.length;

    if (progress === 1) {
      for (let i = 0; i < len; i++) {
        if (values[i]!.live === true) target[keys[i]!] = values[i]!.target;
      }
      return;
    }

    if (progress === 0) {
      for (let i = 0; i < len; i++) {
        if (values[i]!.live === true) target[keys[i]!] = values[i]!.start;
      }
      return;
    }

    for (let i = 0; i < len; i++) {
      const value = values[i]!;
      // Another run took the prop.
      if (value.live === false) continue;
      const start = value.start;
      if (value.isColor === true) {
        target[keys[i]!] = mergeColorProgress(
          start,
          value.target,
          easedProgress,
        );
      } else {
        target[keys[i]!] =
          start + (value.target - start) * easedProgress +
          value.velocity * basis;
      }
    }
  }

  private reverseValues(anim: AnimationConfig) {
    if (anim.props) {
      for (const key in anim.props) {
        const v = anim.props[key]!;
        const t = v.start;
        v.start = v.target;
        v.target = t;
      }
    }
    if (anim.shaderProps) {
      for (const key in anim.shaderProps) {
        const v = anim.shaderProps[key]!;
        const t = v.start;
        v.start = v.target;
        v.target = t;
      }
    }
    if (!anim.loop) {
      anim.stopMethod = false;
    }
  }
}
