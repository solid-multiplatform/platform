import { Show, splitProps, type JSX } from 'solid-js';
import type { NodeProps } from '../core/intrinsicTypes.js';
import {
  createPresence,
  type PresenceMotionOption,
} from '../core/motion/presence.js';
import { chainRefs } from './utils/chainFunctions.js';

export interface PresenceProps extends NodeProps {
  when: boolean;
  /** A kind of the host's family (`'fade'` by default), or a motion of its own. */
  motion?: PresenceMotionOption;
  onExited?(): void;
}

/**
 * A scene view that enters after layout and keeps its children mounted
 * through its exit.
 */
export function Presence(props: PresenceProps): JSX.Element {
  const [local, view] = splitProps(props, [
    'when',
    'motion',
    'onExited',
    'ref',
  ]);
  const presence = createPresence({
    when: () => local.when,
    motion: () => local.motion,
    onExited: () => local.onExited?.(),
  });

  return (
    <Show when={presence.mounted()}>
      <view {...view} ref={/* @once */ chainRefs(presence.ref, local.ref)} />
    </Show>
  );
}
