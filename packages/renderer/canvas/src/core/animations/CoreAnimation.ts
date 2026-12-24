import type { CoreNode, CoreNodeAnimateProps } from '../CoreNode.js';
import { getTimingFunction, type TimingFunction } from '../utils.js';
import { Spring, type SpringSettings } from '../../../../common/spring.js';
import type {
  AnimationConfig,
  AnimationManager,
  PropValues,
} from './AnimationManager.js';

export interface AnimationSettings {
  duration: number;
  adaptiveDuration: boolean;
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
  spring: Partial<SpringSettings>;
}

export function createAnimation(
  manager: AnimationManager,
  node: CoreNode,
  props: Partial<CoreNodeAnimateProps>,
  settings: Partial<AnimationSettings>,
): AnimationConfig {
  const easing = settings.easing || 'linear';
  const delay = settings.delay ?? 0;
  let propValues: Record<string, PropValues> | null = null;
  let shaderPropValues: Record<string, PropValues> | null = null;
  // Flattened, index-aligned views of the two records above. `applyValues`
  // walks these every frame instead of `for...in`-ing a dictionary-mode
  // object. Entries are shared by reference with the records, so in-place
  // mutation (`reverseValues`) is visible through both.
  let propKeys: string[] | null = null;
  let propList: PropValues[] | null = null;
  let shaderPropKeys: string[] | null = null;
  let shaderPropList: PropValues[] | null = null;

  for (const key in props) {
    if (key !== 'shaderProps') {
      if (!propValues) {
        propValues = {};
        propKeys = [];
        propList = [];
      }
      const value: PropValues = {
        start:
          node[key as keyof Omit<CoreNodeAnimateProps, 'shaderProps'>] || 0,
        target: props[
          key as keyof Omit<CoreNodeAnimateProps, 'shaderProps'>
        ] as number,
        isColor: key.indexOf('color') !== -1,
      };
      propValues[key] = value;
      propKeys!.push(key);
      propList!.push(value);
    } else if (key === 'shaderProps' && node.shader !== null) {
      if (!shaderPropValues) {
        shaderPropValues = {};
        shaderPropKeys = [];
        shaderPropList = [];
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
        };
        shaderPropValues[shaderKey] = value;
        shaderPropKeys!.push(shaderKey);
        shaderPropList!.push(value);
      }
    }
  }

  const timingFunction =
    typeof easing === 'string' ? getTimingFunction(easing) : easing;
  const springSettings = settings.spring;
  const spring =
    springSettings !== undefined && springSettings !== null
      ? new Spring(
          springSettings.stiffness,
          springSettings.damping,
          springSettings.mass,
        )
      : null;

  const config: AnimationConfig = {
    manager,
    node,
    duration: spring !== null ? spring.duration : (settings.duration ?? 0),
    delay,
    delayFor: delay,
    waitEnd: -Infinity,
    anchorWait: false,
    progress: 0,
    loop: settings.loop ?? false,
    repeat: settings.repeat ?? 0,
    repeatDelay: settings.repeatDelay ?? 0,
    // Plays after the first.
    repeatsLeft: Math.max(1, settings.repeat ?? 0) - 1,
    stopMethod: settings.stopMethod ?? false,
    reverses: settings.stopMethod === 'reverse',
    timingFunction,
    spring,
    springVelocity: springSettings?.velocity ?? 0,
    eased: 0,
    easedBefore: 0,
    lastStep: 0,
    state: 'stopped',
    props: propValues,
    shaderProps: shaderPropValues,
    propKeys,
    propList,
    shaderPropKeys,
    shaderPropList,
    stoppedResolve: null,
    stoppedPromise: null,
    lastRunTime: settings.adaptiveDuration ? performance.now() : 0,

    start() {
      if (this.state !== 'running' && this.state !== 'scheduled') {
        // Before the registration, which wakes the loop: its tick reads it.
        const delayFor = this.delayFor;
        this.waitEnd =
          delayFor > 0 ? this.manager.waitClock() + delayFor : -Infinity;
        this.anchorWait = delayFor > 0;
        this.manager.registerAnimation(this);
        this.state = 'scheduled';
      }
      return this;
    },

    stop() {
      this.manager.unregisterAnimation(this);
      // A run's promise ends with the run: a later run gets its own.
      const resolve = this.stoppedResolve;
      this.stoppedResolve = null;
      this.stoppedPromise = null;
      // Reset values
      this.progress = 0;
      this.eased = 0;
      this.delayFor = this.delay;
      this.waitEnd = -Infinity;
      this.anchorWait = false;
      this.repeatsLeft = Math.max(1, this.repeat) - 1;
      this.state = 'stopped';
      if (resolve) {
        resolve();
      }
      return this;
    },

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
    },

    restore() {
      this.stop();
      if (this.props) {
        const entries = Object.entries(this.props);
        for (let i = 0; i < entries.length; i++) {
          const [k, v] = entries[i]!;
          (this.node as unknown as Record<string, number>)[k] = v.start;
        }
      }
      if (this.shaderProps && this.node.shader) {
        const entries = Object.entries(this.shaderProps);
        for (let i = 0; i < entries.length; i++) {
          const [k, v] = entries[i]!;
          (this.node.shader.props as Record<string, number>)[k] = v.start;
        }
      }
      return this;
    },

    /**
     * The speed of the first prop now, in its units per second: a spring's
     * from its solver as of the last frame, an eased run's from its last
     * step. 0 when stopped or paused. A run not yet stepped reports the
     * speed it starts with, so that one replaced within a frame hands that
     * speed on.
     */
    get velocity() {
      const first = this.propList !== null ? this.propList[0] : undefined;
      if (
        (this.state !== 'running' && this.state !== 'scheduled') ||
        first === undefined
      ) {
        return 0;
      }
      const distance = first.target - first.start;
      if (this.spring !== null) {
        return this.spring.velocityOf(-distance, this.springVelocity);
      }
      const slope = this.eased - this.easedBefore;
      return this.lastStep > 0 && slope > 0
        ? (distance * slope * 1000) / this.lastStep
        : 0;
    },

    waitUntilStopped() {
      if (this.state === 'stopped') {
        return Promise.resolve();
      }
      if (!this.stoppedPromise) {
        this.stoppedPromise = new Promise((resolve) => {
          this.stoppedResolve = resolve;
        });
      }
      return this.stoppedPromise;
    },
  };

  return config;
}
