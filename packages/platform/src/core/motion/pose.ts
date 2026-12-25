// Poses: how a view looks before it enters or after it exits, as offsets
// from its rest. A pose never names x, y, w or h: those are layout's, and a
// layout pass during an enter or exit must not be lost (design 2.3,
// invariant 1). It moves the render offset (`translateX`/`translateY`),
// which layout never touches, and scales the view's own alpha and scale.
import type { ElementNode } from '../elementNode.js';
import type { Pose, PoseValue } from './tokens.js';

/** A view at rest: its own alpha and scale, no render offset. */
export interface Rest {
  alpha: number;
  scale: number;
}

/** The props a pose resolves to for one node. */
export type PoseProps = {
  alpha?: number;
  translateX?: number;
  translateY?: number;
  scale?: number;
};

/** What the app gave the view: its alpha and scale before motion wrote any. */
export function restOf(node: ElementNode): Rest {
  return { alpha: node.alpha ?? 1, scale: node.scale ?? 1 };
}

/** `value` in scene units: as given, or a percentage of `size`. */
function length(value: PoseValue, size: number): number {
  return typeof value === 'number'
    ? value
    : (parseFloat(value) / 100) * (size || 0);
}

/**
 * The props `pose` gives `node`, against its laid-out size: read it after
 * layout (`onAfterLayout`) when the pose has a percentage.
 */
export function resolvePose(
  node: ElementNode,
  pose: Pose,
  rest: Rest,
): PoseProps {
  const props: PoseProps = {};
  if (pose.alpha !== undefined) props.alpha = pose.alpha * rest.alpha;
  if (pose.translateX !== undefined)
    props.translateX = length(pose.translateX, node.width);
  if (pose.translateY !== undefined)
    props.translateY = length(pose.translateY, node.height);
  if (pose.scale !== undefined) props.scale = pose.scale * rest.scale;
  return props;
}

/** The rest values of every prop `poses` name. */
export function restProps(
  rest: Rest,
  ...poses: (Pose | undefined)[]
): PoseProps {
  const props: PoseProps = {};
  for (const pose of poses) {
    if (pose === undefined) continue;
    if (pose.alpha !== undefined) props.alpha = rest.alpha;
    if (pose.translateX !== undefined) props.translateX = 0;
    if (pose.translateY !== undefined) props.translateY = 0;
    if (pose.scale !== undefined) props.scale = rest.scale;
  }
  return props;
}

/** Writes `props` at once, without a transition. */
export function writePose(node: ElementNode, props: PoseProps): void {
  for (const key in props)
    node.setImmediate(
      key as keyof PoseProps,
      props[key as keyof PoseProps] as number,
    );
}
