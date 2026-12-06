import type { HapticsPort } from '@solid-multiplatform/platform/device';

// UIImpactFeedbackStyle
const styles = { light: 0, medium: 1, heavy: 2 } as const;
// UINotificationFeedbackType
const outcomes = { success: 0, warning: 1, error: 2 } as const;
const kSystemSoundID_Vibrate = 4095;

/** iOS only: the Taptic Engine. */
export function haptics(): HapticsPort {
  return {
    async impact(style) {
      UIImpactFeedbackGenerator.alloc()
        .initWithStyle(styles[style])
        .impactOccurred();
    },
    async selection() {
      UISelectionFeedbackGenerator.new().selectionChanged();
    },
    async notification(type) {
      UINotificationFeedbackGenerator.new().notificationOccurred(
        outcomes[type],
      );
    },
    // iOS has one system vibration of fixed length: the duration is not used.
    async vibrate() {
      AudioServicesPlaySystemSound(kSystemSoundID_Vibrate);
    },
  };
}
