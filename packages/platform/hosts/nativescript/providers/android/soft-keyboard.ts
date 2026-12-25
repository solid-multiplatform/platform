import type { SoftKeyboardPort } from '../../../../src/sdk/keyboard.js';
import { activityOf, type AndroidApp } from './runtime.js';

/**
 * Hides the input method through AndroidX's `WindowInsetsControllerCompat`
 * (`WindowInsetsController` from Android 11, `InputMethodManager` before
 * it) and clears the focused view, so the native field being edited fires
 * its blur. Synchronous: a tap dismisses at once.
 */
export function softKeyboard(app: AndroidApp): SoftKeyboardPort {
  return {
    dismiss() {
      const activity = activityOf(app);
      const window = activity.getWindow();
      androidx.core.view.WindowCompat.getInsetsController(
        window,
        window.getDecorView(),
      ).hide(androidx.core.view.WindowInsetsCompat.Type.ime());
      activity.getCurrentFocus()?.clearFocus();
    },
  };
}
