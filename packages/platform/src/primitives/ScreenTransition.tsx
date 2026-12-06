import { splitProps, type JSX } from 'solid-js';
import type { ElementNode } from '../core/elementNode.js';
import type { NodeProps } from '../core/intrinsicTypes.js';
import {
  captureTransitionPoses,
  playTransitionPose,
  writeTransitionPose,
  type SceneTransitionOptions,
} from '../core/sceneTransition.js';

export interface ScreenTransitionProps extends NodeProps {
  /** Defaults to a fade. Set false to show and remove the view immediately. */
  motion?: SceneTransitionOptions | false;
}

/**
 * Animate a route's root view when it mounts and leaves. The outgoing
 * view leaves the element tree immediately, then its renderer node fades
 * or slides out while the incoming route owns focus and input.
 */
export function ScreenTransition(props: ScreenTransitionProps): JSX.Element {
  const [local, view] = splitProps(props, ['motion', 'onCreate', 'onDestroy']);
  let enter: ReturnType<typeof playTransitionPose>;
  let poses: ReturnType<typeof captureTransitionPoses> | undefined;

  function onCreate(node: ElementNode) {
    local.onCreate?.call(node, node);
    const motion = local.motion;
    if (motion === false) return;
    poses = captureTransitionPoses(node, motion ?? {});
    writeTransitionPose(node, poses.hidden);
    enter = playTransitionPose(node, poses.shown, motion?.duration);
  }

  function onDestroy(node: ElementNode): void | Promise<void> {
    enter?.stop();
    const cleanup = local.onDestroy?.call(node, node);
    const motion = local.motion;
    if (poses === undefined || motion === false) return cleanup;
    const exit = playTransitionPose(node, poses.hidden, motion?.duration);
    if (exit === undefined) return cleanup;
    const finished = exit.waitUntilStopped();
    return cleanup === undefined
      ? finished
      : Promise.all([finished, cleanup]).then(() => {});
  }

  return <view {...view} onCreate={onCreate} onDestroy={onDestroy} />;
}
