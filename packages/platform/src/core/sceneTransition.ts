import type { ElementNode } from './elementNode.js';
import type { AnimationSettings } from './intrinsicTypes.js';

export type TransitionType = 'fade' | 'slide-up' | 'slide-down' | 'scale';

type Timing = Pick<AnimationSettings, 'duration' | 'easing' | 'spring'>;

export interface SceneTransitionOptions extends Timing {
  type?: TransitionType;
  /** Slide distance in logical units. Defaults to 24. */
  distance?: number;
}

type Pose = { alpha: number; y?: number; scale?: number };

// With x(t) = t, the bezier describes 1 - (1 - t)^3. The string form lets
// a backend run it on its compositor (Roku bakes it into keyframes).
const easeOutCubic = 'cubic-bezier(0.3333333333, 1, 0.6666666667, 1)';

export function captureTransitionPoses(
  node: ElementNode,
  options: SceneTransitionOptions,
) {
  const shown: Pose = { alpha: node.alpha ?? 1 };
  const hidden: Pose = { alpha: 0 };
  if (options.type === 'slide-up' || options.type === 'slide-down') {
    const direction = options.type === 'slide-up' ? 1 : -1;
    shown.y = node.y ?? 0;
    hidden.y = shown.y + (options.distance ?? 24) * direction;
  } else if (options.type === 'scale') {
    shown.scale = node.scale ?? 1;
    hidden.scale = shown.scale * 0.96;
  }
  return { node, shown, hidden };
}

export function writeTransitionPose(node: ElementNode, pose: Pose): void {
  node.setImmediate('alpha', pose.alpha);
  if (pose.y !== undefined) node.setImmediate('y', pose.y);
  if (pose.scale !== undefined) node.setImmediate('scale', pose.scale);
}

export function playTransitionPose(
  node: ElementNode,
  pose: Pose,
  { duration = 220, easing = easeOutCubic, spring }: Timing = {},
) {
  if (!(duration > 0) || !Number.isFinite(duration)) {
    writeTransitionPose(node, pose);
    return;
  }
  const run = node.animate(pose, { duration, easing, spring }).start();
  return run.state === 'stopped' ? undefined : run;
}
