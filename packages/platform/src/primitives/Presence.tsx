import { Show, splitProps, type JSX } from 'solid-js';
import type { NodeProps } from '../core/intrinsicTypes.js';
import { useTransition, type TransitionOptions } from '../sdk/transition.js';
import { chainRefs } from './utils/chainFunctions.js';

export interface PresenceProps extends NodeProps {
  when: boolean;
  motion?: Pick<TransitionOptions, 'type' | 'duration' | 'distance'>;
  onExited?(): void;
}

/** A scene view that keeps its children mounted through its exit. */
export function Presence(props: PresenceProps): JSX.Element {
  const [local, view] = splitProps(props, [
    'when',
    'motion',
    'onExited',
    'ref',
  ]);
  const transition = useTransition({
    when: () => local.when,
    get type() {
      return local.motion?.type;
    },
    get duration() {
      return local.motion?.duration;
    },
    get distance() {
      return local.motion?.distance;
    },
    onExited: () => local.onExited?.(),
  });

  return (
    <Show when={transition.mounted()}>
      <view {...view} ref={/* @once */ chainRefs(transition.ref, local.ref)} />
    </Show>
  );
}
