import type { FullscreenPort } from '../../../../src/sdk/media.js';
import { activityOf, sdk, type AndroidApp } from './runtime.js';

/**
 * Immersive mode for the whole window: the system bars are hidden and come
 * back for a moment on a swipe. The scene occupies the whole window.
 */
export function fullscreen(app: AndroidApp): FullscreenPort {
  const show = (visible: boolean): void => {
    const window = activityOf(app).getWindow();
    const controller = sdk() >= 30 ? window.getInsetsController() : null;
    if (controller) {
      const bars = android.view.WindowInsets.Type.systemBars();
      if (visible) return controller.show(bars);
      controller.setSystemBarsBehavior(
        android.view.WindowInsetsController
          .BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE,
      );
      return controller.hide(bars);
    }
    const View = android.view.View;
    const flags =
      View.SYSTEM_UI_FLAG_FULLSCREEN |
      View.SYSTEM_UI_FLAG_HIDE_NAVIGATION |
      View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY;
    const decor = window.getDecorView();
    const current = decor.getSystemUiVisibility();
    decor.setSystemUiVisibility(visible ? current & ~flags : current | flags);
  };
  return {
    async enter() {
      show(false);
    },
    async exit() {
      show(true);
    },
  };
}
