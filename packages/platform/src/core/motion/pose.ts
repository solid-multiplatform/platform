// Poses: how a view looks before it enters or after it exits, as offsets
// from its rest. A pose never names x, y, w or h: those are layout's, and a
// layout pass during an enter or exit must not be lost (design 2.3,
// invariant 1). It moves the render offset (`translateX`/`translateY`),
// which layout never touches, and scales the view's own alpha and scale.
import type { SceneAnimationController } from '@solid-multiplatform/renderer/contracts';
import type { ElementNode } from '../elementNode.js';
import { isElementNode, isElementText } from '../utils.js';
import type { MotionSpec, Pose, PoseValue } from './tokens.js';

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
 * When `pose` takes a percentage of a size `node` does not have yet because
 * a text it is sized by is not measured: the pose split into what resolves
 * now and the percentages that wait. Flex sizes a container from its texts
 * once they are measured, and the text's `loaded` lays it out again.
 */
export function awaitingSize(
  node: ElementNode,
  pose: Pose,
): { now: Pose; later: Pose } | undefined {
  const x = typeof pose.translateX === 'string' && !node.width;
  const y = typeof pose.translateY === 'string' && !node.height;
  if (!(x || y) || !measuring(node)) return undefined;
  return {
    now: {
      ...pose,
      translateX: x ? undefined : pose.translateX,
      translateY: y ? undefined : pose.translateY,
    },
    later: {
      translateX: x ? pose.translateX : undefined,
      translateY: y ? pose.translateY : undefined,
    },
  };
}

/** A text with a string and no size in flex container `node`, or in a flex container in it. */
function measuring(node: ElementNode): boolean {
  if (node.display !== 'flex') return false;
  for (const child of node.children) {
    if (isElementText(child)) {
      if (child.text && !(child.width || child.height)) return true;
    } else if (isElementNode(child) && measuring(child)) return true;
  }
  return false;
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

/**
 * Runs `props` on `node` with `spec`, alpha with `fade` when there is one,
 * and adds what it started to `runs`. A run takes its props over from the one
 * under way with their speed. A spec that takes no time writes them.
 */
export function runPose(
  node: ElementNode,
  props: PoseProps,
  spec: MotionSpec,
  fade: MotionSpec | undefined,
  runs: SceneAnimationController[],
): void {
  if (fade !== undefined && props.alpha !== undefined) {
    const { alpha, ...others } = props;
    runPose(node, { alpha }, fade, undefined, runs);
    props = others;
  }
  if (Object.keys(props).length === 0) return;
  if (spec.spring === undefined && !(spec.duration > 0)) writePose(node, props);
  else runs.push(node.animate(props, spec).start());
}

/** Calls `done` when every run has stopped: now, when none is under way. */
export function onSettled(
  runs: readonly SceneAnimationController[],
  done: () => void,
): void {
  if (runs.every((run) => run.state === 'stopped')) {
    done();
    return;
  }
  // One run, the common case, is waited on directly: done before anyone who
  // waits on the run after it was started.
  const settled =
    runs.length === 1
      ? runs[0]!.waitUntilStopped()
      : Promise.all(runs.map((run) => run.waitUntilStopped()));
  void settled.then(done);
}
