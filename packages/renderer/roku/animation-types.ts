import type { SpringSpec } from '../common/spring.js';

export type Easing = (t: number) => number;
export type AnimationControllerState = 'scheduled' | 'running' | 'paused' | 'stopped';

export interface AnimationSettings {
  duration?: number;
  delay?: number;
  easing?: string | Easing;
  timingFunction?: string | Easing;
  loop?: boolean;
  repeat?: number;
  repeatDelay?: number;
  stopMethod?: 'reverse' | false;
  /** Move as a spring does; `duration` and `easing` are then not used. */
  spring?: SpringSpec;
  remove?: boolean;
}

export interface AnimationInit {
  value: number;
  target: number;
  duration?: number;
  delay?: number;
  easing?: string | Easing;
  loop?: boolean;
  repeat?: number;
  repeatDelay?: number;
  /** Play back to the start once the target is reached (`stopMethod: 'reverse'`). */
  reverse?: boolean;
  /** A spring replaces `duration` and `easing` (common/spring.ts). */
  spring?: SpringSpec;
  /**
   * The speed, in units per second, of the run this one took the value
   * from; NaN or absent for a value at rest (common/carry.ts).
   */
  velocity?: number;
  /** How close to its target a spring's value rests (common/spring.ts `restDelta`). */
  rest?: number;
  onUpdate?: (value: number) => void;
  onWake?: () => void;
  /** Optional eased-progress -> value map (color interpolation). */
  map?: (progress: number) => number;
}
