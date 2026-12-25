/**
 * The software keyboard: its state, dismissing it, and keeping the focused
 * element above it.
 */
import type { SceneAnimationController } from '@solid-multiplatform/renderer/contracts';
import { createEffect, untrack, type Accessor } from 'solid-js';
import { activeElement } from '../core/activeElement.js';
import type { ElementNode } from '../core/elementNode.js';
import type { AnimationSettings } from '../core/intrinsicTypes.js';
import { layoutRect } from '../core/utils.js';
import { motionDefaults } from './motion.js';
import { withService } from './registry.js';
import {
  insets,
  keyboard,
  keyboardAnimation,
  windowSize,
  type KeyboardAnimation,
} from './viewport.js';

/**
 * Ends editing on the host, which hides its software keyboard. The service
 * is `softKeyboard`: `keyboard` is an input kind (hardware keys).
 */
export interface SoftKeyboardPort {
  /**
   * Hide the software keyboard and take focus from the native field being
   * edited, so the field's blur fires and the scene's editor closes.
   */
  dismiss(): void;
}

declare module './registry.js' {
  interface ServiceProviders {
    softKeyboard: SoftKeyboardPort;
  }
}

/** What {@link useKeyboard} returns. */
export interface SoftKeyboard {
  /** The keyboard covers part of the window, or will once its animation ends. */
  visible: Accessor<boolean>;
  /** The scene units it covers at the bottom of the window once its animation ends. */
  height: Accessor<number>;
  /** Its animation still running now, with what is left of it; else undefined. */
  animation: Accessor<KeyboardAnimation | undefined>;
}

/**
 * The software keyboard, over `keyboard()`, which the host publishes from
 * Android's `WindowInsetsAnimationCompat`, iOS keyboard notifications, or
 * the web's VirtualKeyboard API and `visualViewport`.
 */
export function useKeyboard(): SoftKeyboard {
  return {
    visible: () => keyboard().height > 0,
    height: () => keyboard().height,
    animation: keyboardAnimation,
  };
}

/**
 * Hides the software keyboard and ends editing in the focused field, as
 * React Native's `Keyboard.dismiss()`. Does nothing on a host without the
 * `softKeyboard` service (TVs, desktop).
 */
export function dismissKeyboard(): void {
  withService('softKeyboard', (port) => port.dismiss()).catch(() => {});
}

export interface AvoidKeyboardOptions {
  /**
   * The node that moves: an unscaled layer at `y` 0 in an unscaled parent,
   * holding the content the keyboard may cover. Avoidance is the only
   * writer of its `y`.
   */
  layer: () => ElementNode | undefined;
  /** Space kept between the focused element and the keyboard, in scene units. Default 16. */
  margin?: number;
  /** Default: always on. Off moves the layer back. */
  enabled?: () => boolean;
}

/**
 * Keeps the focused element inside `layer` above the software keyboard by
 * moving the layer up just enough, with the keyboard: Android's `adjustPan`
 * for a fixed layout, animated as UIKit apps animate alongside the
 * keyboard. Each keyboard change is one renderer animation of the layer's
 * `y` with the host's duration and curve, and no JavaScript runs during it.
 * A focus change while the keyboard is up moves with the motion defaults.
 *
 * The element is kept between the safe area's top and the keyboard, with
 * `margin` on both sides; one too tall for that keeps its top in view.
 *
 * While the keyboard is down and nothing is moved, it reads `keyboard()`
 * only: a TV pays one run at mount, a phone nothing per focus move.
 *
 * Framework-internal (`Screen`); not in the package index.
 */
export function avoidKeyboard(options: AvoidKeyboardOptions): void {
  const margin = options.margin ?? 16;
  /** Scene units the layer is moved up by, once its animation ends. */
  let applied = 0;
  let target: ElementNode | undefined;
  /** The keyboard height of the last run, to tell a focus change from a keyboard one. */
  let covered = 0;
  let run: SceneAnimationController | undefined;
  createEffect(() => {
    const height = keyboard().height;
    if (height === 0 && applied === 0) {
      target = undefined;
      covered = 0;
      return;
    }
    const layer = options.layer();
    const focused = activeElement();
    const enabled = options.enabled?.() ?? true;
    const windowHeight = windowSize().height;
    const safeTop = insets('safeArea').top;
    untrack(() => {
      if (layer === undefined) return;
      const previous = target;
      const focusMoved = height === covered;
      covered = height;
      target =
        enabled && height > 0 && focused !== undefined && within(layer, focused)
          ? focused
          : undefined;
      let offset = 0;
      // insets-u06: the nearest scroller of the target reveals it first;
      // this layer then moves only for what the scroller cannot show.
      if (target !== undefined) {
        // From the props as they are now, not the last drawn frame: a move
        // set at once, a layout or a field mounted since then counts already.
        const rect = layoutRect(target);
        // Where it rests: the layer's current `y` (mid-animation too) taken
        // back out, so a second change does not compound the first.
        const top = rect.y - (layer.y || 0);
        const need = top + rect.height + margin - (windowHeight - height);
        const room = top - safeTop - margin;
        offset = Math.min(Math.max(need, 0), Math.max(room, 0));
      }
      if (offset === applied) return;
      applied = offset;
      const settings =
        keyboardAnimation() ??
        (focusMoved && target !== previous ? focusMotion() : undefined);
      const y = 0 - offset;
      if (settings !== undefined) {
        // Takes `y` over from a run still under way, at its speed.
        run = layer.animate({ y }, settings).start();
      } else {
        run?.stop();
        run = undefined;
        layer.setImmediate('y', y);
      }
    });
  });
}

function within(ancestor: ElementNode, node: ElementNode): boolean {
  for (let n: ElementNode | undefined = node; n; n = n.parent)
    if (n === ancestor) return true;
  return false;
}

/**
 * The move for a focus change while the keyboard is up. Under Reduce Motion
 * `animate` lands it at once.
 * TODO(motion-u02): `motion().scroll` with `role: 'scroll'`.
 */
function focusMotion(): AnimationSettings {
  const { duration, easing, spring } = motionDefaults();
  return {
    duration: duration ?? 220,
    easing: easing ?? 'ease-out',
    ...(spring && { spring }),
  };
}
