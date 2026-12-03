import {
  createEffect,
  createSignal,
  on,
  onCleanup,
  type Accessor,
} from 'solid-js';
import type { SceneAnimationController } from '@solid-multiplatform/renderer/contracts';
import type { ElementNode } from '../core/elementNode.js';

export type TransitionType = 'fade' | 'slide-up' | 'slide-down' | 'scale';

export interface TransitionOptions {
  /** Controls whether the content is shown. */
  when: boolean | Accessor<boolean>;
  type?: TransitionType;
  /** Milliseconds. Defaults to 220. */
  duration?: number;
  /** Slide distance in logical units. Defaults to 24. */
  distance?: number;
  onExited?(): void;
}

export interface TransitionValues {
  /** True while entering, visible, or exiting. Render the subtree on this. */
  mounted: Accessor<boolean>;
  /** Pass to the scene element that should animate. */
  ref(node: ElementNode): void;
}

type Pose = {
  alpha: number;
  y?: number;
  scale?: number;
};

interface TransitionElement {
  node: ElementNode;
  shown: Pose;
  hidden: Pose;
}

// With x(t) = t, the bezier describes the original 1 - (1 - t)^3 curve.
// Its string form lets the Roku backend match it to the native outCubic.
const easeOutCubic = 'cubic-bezier(0.3333333333, 1, 0.6666666667, 1)';

function bindElement(
  node: ElementNode,
  options: TransitionOptions,
): TransitionElement {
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

/** Apply the initial pose without triggering a transition on an element prop. */
function writePose(node: ElementNode, pose: Pose) {
  const transition = node.transition;
  node.transition = undefined;
  try {
    node.alpha = pose.alpha;
    if (pose.y !== undefined) node.y = pose.y;
    if (pose.scale !== undefined) node.scale = pose.scale;
  } finally {
    node.transition = transition;
  }
}

/**
 * Enter or exit a scene subtree with the renderer's animation driver. An
 * initially visible subtree renders in its shown pose. Reduced motion lands
 * on the destination at once through `ElementNode.animate()`.
 *
 * ```tsx
 * const t = useTransition({ when: open, type: 'slide-up' });
 * <Show when={t.mounted()}>
 *   <view ref={t.ref} ... />
 * </Show>
 * ```
 */
export function useTransition(options: TransitionOptions): TransitionValues {
  const when = () =>
    typeof options.when === 'function' ? options.when() : options.when;
  let requested = when();
  let pendingEnter = false;
  const [mounted, setMounted] = createSignal(requested);
  const [element, setElement] = createSignal<ElementNode>();
  let bound: TransitionElement | undefined;
  let animation: SceneAnimationController | undefined;

  function stop() {
    const previous = animation;
    animation = undefined;
    previous?.stop();
  }

  function exited() {
    setMounted(false);
    options.onExited?.();
  }

  createEffect(
    on([when, element], ([visible, node]) => {
      if (visible !== requested) {
        requested = visible;
        pendingEnter = visible;
      }
      if (visible) setMounted(true);

      if (!node) {
        stop();
        bound = undefined;
        if (!visible && mounted()) exited();
        return;
      }
      if (bound?.node !== node) {
        stop();
        bound = bindElement(node, options);
        if (visible && pendingEnter) writePose(node, bound.hidden);
      }
      if (visible ? !pendingEnter : !mounted()) return;

      stop();
      pendingEnter = false;
      const pose = visible ? bound.shown : bound.hidden;
      const duration = options.duration ?? 220;
      if (!(duration > 0) || !Number.isFinite(duration)) {
        writePose(node, pose);
        if (!visible) exited();
        return;
      }
      const current = node
        .animate(pose, { duration, easing: easeOutCubic })
        .start();
      if (current.state === 'stopped') {
        if (!visible) exited();
        return;
      }
      animation = current;
      void current.waitUntilStopped().then(() => {
        if (animation !== current) return;
        animation = undefined;
        if (!visible) exited();
      });
    }),
  );

  onCleanup(stop);

  return {
    mounted,
    ref(node) {
      setElement(node);
      onCleanup(() =>
        setElement((current) => (current === node ? undefined : current)),
      );
    },
  };
}
