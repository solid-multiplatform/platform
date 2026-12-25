import { Show, createSignal, onCleanup, onMount, type JSX } from 'solid-js';
import { useRouter } from './router';

/**
 * Where the current route renders. It fills what the chrome leaves (it
 * starts as its frame's box and gives way to the chrome's share), takes the
 * shell's first focus and hands it to the route. Every navigation mounts the
 * route afresh.
 *
 * The outlet's box is set by its frame's layout, which runs once the frame
 * is in the scene; a route mounted before that pass would take the box the
 * outlet had before the chrome took its share (a route's size does not yet
 * follow its parent's: layout:constraints). So the first route mounts after
 * that pass, and every later one into the settled box. An outlet that goes
 * away with its chrome (Chrome.tsx swaps the rail for the tab bar) tells
 * the router, so the route comes back focused where it was.
 */
export function RouteOutlet(props: {
  /** Back from the content, before the screen history sees it. */
  onBack?: () => boolean;
}): JSX.Element {
  const router = useRouter();
  const [placed, setPlaced] = createSignal(false);
  onMount(() => queueMicrotask(() => setPlaced(true)));
  onCleanup(() => router.unmounted());
  return (
    <view
      id="outlet"
      flexShrink={1}
      forwardFocus={0}
      autofocus
      onBack={props.onBack}
    >
      <Show when={placed() && router.current()} keyed>
        {(match) => <match.def.component />}
      </Show>
    </view>
  );
}
