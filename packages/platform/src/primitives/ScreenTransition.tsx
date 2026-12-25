import { splitProps, type JSX } from 'solid-js';
import type { ElementNode } from '../core/elementNode.js';
import type { NodeProps } from '../core/intrinsicTypes.js';
import {
  PresenceRuns,
  presenceMotion,
  type PresenceMotionOption,
} from '../core/motion/presence.js';

export interface ScreenTransitionProps extends NodeProps {
  /**
   * A presence kind of the host's family, or a motion of its own; `'fade'`
   * by default. Its `enter` runs when the view is created, its `exit` when
   * it leaves. False shows and removes the view at once.
   */
  motion?: PresenceMotionOption | false;
}

/**
 * Animate a route's root view when it mounts and leaves. It enters after
 * layout. The outgoing view leaves the element tree at once, then its
 * renderer node exits while the incoming route owns focus and input.
 */
export function ScreenTransition(props: ScreenTransitionProps): JSX.Element {
  const [local, view] = splitProps(props, ['motion', 'onCreate', 'onDestroy']);
  let runs: PresenceRuns | undefined;
  const spec = () =>
    presenceMotion(local.motion === false ? undefined : local.motion);

  function onCreate(node: ElementNode) {
    local.onCreate?.call(node, node);
    if (local.motion === false) return;
    runs = new PresenceRuns(node, spec);
    runs.enterAfterLayout();
  }

  function onDestroy(node: ElementNode): void | Promise<void> {
    const cleanup = local.onDestroy?.call(node, node);
    const leaving = runs;
    if (leaving === undefined || local.motion === false) return cleanup;
    const finished = new Promise<void>((resolve) => leaving.exit(resolve));
    return cleanup === undefined
      ? finished
      : Promise.all([finished, cleanup]).then(() => {});
  }

  return <view {...view} onCreate={onCreate} onDestroy={onDestroy} />;
}
