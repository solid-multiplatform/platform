import {
  createEffect,
  createSignal,
  on,
  onCleanup,
  type Accessor,
} from 'solid-js';
import type { SceneAnimationController } from '@solid-multiplatform/renderer/contracts';
import type { ElementNode } from '../core/elementNode.js';
import {
  captureTransitionPoses,
  playTransitionPose,
  writeTransitionPose,
  type SceneTransitionOptions,
} from '../core/sceneTransition.js';

export type { TransitionType } from '../core/sceneTransition.js';

export interface TransitionOptions extends SceneTransitionOptions {
  /** Controls whether the content is shown. */
  when: boolean | Accessor<boolean>;
  onExited?(): void;
}

export interface TransitionValues {
  /** True while entering, visible, or exiting. Render the subtree on this. */
  mounted: Accessor<boolean>;
  /** Pass to the scene element that should animate. */
  ref(node: ElementNode): void;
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
  let bound: ReturnType<typeof captureTransitionPoses> | undefined;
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
        bound = captureTransitionPoses(node, options);
        if (visible && pendingEnter) writeTransitionPose(node, bound.hidden);
      }
      if (visible ? !pendingEnter : !mounted()) return;

      stop();
      pendingEnter = false;
      const pose = visible ? bound.shown : bound.hidden;
      const current = playTransitionPose(node, pose, options.duration);
      if (current === undefined) {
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
