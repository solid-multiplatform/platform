import { applySystemBarStyle } from '@solid-multiplatform/platform/device';
import type { FullscreenPort } from '../../../../src/sdk/media.js';

/**
 * Immersive mode for the whole window: a system bar style that hides both
 * bars, which come back for a moment on a swipe. The scene occupies the
 * whole window.
 *
 * It is one style on the stack `applySystemBarStyle` keeps, not a second
 * way to show and hide the bars: leaving fullscreen withdraws it, so a bar
 * another style hides (a player's status bar) stays hidden, and the
 * `systemBars` port stays the one writer of their visibility.
 */
export function fullscreen(): FullscreenPort {
  let withdraw: (() => void) | undefined;
  return {
    async enter() {
      withdraw ??= applySystemBarStyle({
        statusBar: { hidden: true },
        navigationBar: { hidden: true },
      });
    },
    async exit() {
      const style = withdraw;
      withdraw = undefined;
      style?.();
    },
  };
}
