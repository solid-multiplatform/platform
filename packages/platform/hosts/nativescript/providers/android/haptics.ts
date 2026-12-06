import type { HapticsPort } from '../../../../src/sdk/device.js';
import { vibrator } from './features.js';
import { activityOf, sdk, type AndroidApp } from './runtime.js';

/**
 * `View.performHapticFeedback` for an impact, a selection tick and an outcome,
 * which follows the user's touch feedback setting and needs no permission, and
 * a one-shot `VibrationEffect` for a timed vibration (the `VIBRATE`
 * permission). Phone only.
 */
export function haptics(app: AndroidApp): HapticsPort {
  const constants = android.view.HapticFeedbackConstants;
  const perform = (constant: number) =>
    activityOf(app).getWindow().getDecorView().performHapticFeedback(constant);
  return {
    async impact(style) {
      perform(
        style === 'light'
          ? constants.KEYBOARD_TAP
          : style === 'heavy'
            ? constants.LONG_PRESS
            : constants.VIRTUAL_KEY,
      );
    },
    async selection() {
      perform(constants.CLOCK_TICK);
    },
    // CONFIRM and REJECT are API 30. Android has no warning feedback, so a
    // warning, and every outcome before API 30, is the medium (success) or
    // heavy impact.
    async notification(type) {
      perform(
        sdk() >= 30 && type === 'success'
          ? constants.CONFIRM
          : sdk() >= 30 && type === 'error'
            ? constants.REJECT
            : type === 'success'
              ? constants.VIRTUAL_KEY
              : constants.LONG_PRESS,
      );
    },
    async vibrate(milliseconds) {
      const device = vibrator(app.context);
      if (!device) return;
      if (sdk() >= 26)
        device.vibrate(
          android.os.VibrationEffect.createOneShot(
            milliseconds,
            android.os.VibrationEffect.DEFAULT_AMPLITUDE,
          ),
        );
      else device.vibrate(milliseconds);
    },
  };
}
