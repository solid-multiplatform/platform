// Screens: how the two screens of a change move past each other (design 2.6).
// `ScreenStack` mounts them and orders them; this file decides the motion and
// runs each screen's half of it, as renderer runs of its render offset, alpha
// and dimming. A screen that is taken over mid-run goes on from where it is
// at its speed.
import type { SceneAnimationController } from '@solid-multiplatform/renderer/contracts';
import { dir } from '../../sdk/i18n.js';
import type { ElementNode } from '../elementNode.js';
import { transitionsSuspended } from '../transitionScope.js';
import { motionPolicy } from './policy.js';
import {
  resolvePose,
  restProps,
  runPose,
  writePose,
  type PoseProps,
  type Rest,
} from './pose.js';
import {
  crossfade,
  motion,
  type ScreenMotion,
  type ScreenMotionKind,
  type ScreenPose,
} from './tokens.js';

/** An app's own motions, by kind; the others are the family's. */
export type ScreenMotions = Partial<Record<ScreenMotionKind, ScreenMotion>>;

/**
 * What a change of this kind plays, undefined when the new screen simply
 * takes the old one's place: animations are off, or inside
 * `withoutTransitions`. Under Reduced Motion every kind, the app's own too,
 * is a crossfade on the `reducedFade` token, which takes no time on Android
 * phones.
 */
export function screenMotion(
  kind: ScreenMotionKind,
  own: ScreenMotions | undefined,
): ScreenMotion | undefined {
  if (transitionsSuspended()) return undefined;
  const policy = motionPolicy();
  if (policy === 'off') return undefined;
  if (policy === 'reduced') return crossfade(motion().reducedFade);
  return own?.[kind] ?? motion().screen[kind];
}

/** A screen's layer is the stack's own node: at rest it is opaque and unscaled. */
const REST: Rest = { alpha: 1, scale: 1 };

/**
 * The props `pose` gives a screen. Horizontal moves are mirrored for a
 * right-to-left locale, as UINavigationController and Android's
 * res/anim-ldrtl do.
 */
function screenProps(node: ElementNode, pose: ScreenPose): PoseProps {
  const props = resolvePose(node, pose, REST);
  if (props.translateX && dir() === 'rtl') props.translateX = -props.translateX;
  return props;
}

/** One screen's part in the changes it goes through while it is mounted. */
export class ScreenRuns {
  /**
   * Where it came in from, or goes out to; undefined at rest. A change that
   * turns round takes the screen back there.
   */
  away: ScreenPose | undefined;

  /** `dim` is the black over the screen, while there is one. */
  constructor(
    private readonly node: ElementNode,
    private readonly dim: () => ElementNode | undefined,
  ) {}

  /** Puts the screen where it comes in from (the dim is created there). */
  place(from: ScreenPose): void {
    this.away = from;
    writePose(this.node, screenProps(this.node, from));
  }

  /** Runs to rest from where the screen is. */
  arrive(
    { spec, fade }: ScreenMotion['incoming'],
    runs: SceneAnimationController[],
  ): void {
    if (this.away === undefined) return;
    runPose(this.node, restProps(REST, this.away), spec, fade, runs);
    this.runDim(this.away.dim && 0, spec, runs);
  }

  /** Runs from where the screen is to `to`. */
  leave(
    to: ScreenPose,
    { spec, fade }: ScreenMotion['outgoing'],
    runs: SceneAnimationController[],
  ): void {
    this.away = to;
    runPose(this.node, screenProps(this.node, to), spec, fade, runs);
    this.runDim(to.dim, spec, runs);
  }

  private runDim(
    alpha: number | undefined,
    spec: ScreenMotion['incoming']['spec'],
    runs: SceneAnimationController[],
  ): void {
    const dim = this.dim();
    if (alpha !== undefined && dim !== undefined)
      runPose(dim, { alpha }, spec, undefined, runs);
  }
}
