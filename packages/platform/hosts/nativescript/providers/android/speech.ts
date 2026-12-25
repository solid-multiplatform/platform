import type { SpeechPort } from '../../../../src/sdk/a11y.js';
import { sdk, type AndroidApp } from './runtime.js';

/**
 * Announcements through the screen reader (TalkBack): an accessibility event
 * of type `TYPE_ANNOUNCEMENT`, sent only while an accessibility service is
 * on, and nothing otherwise. `interrupt` and `cancel` ask the services to
 * stop what they are saying. TalkBack speaks in its own language: `lang` and
 * `voice` are not used. A spoken-feedback service enabled is `active`.
 */
export function speech(app: AndroidApp): SpeechPort {
  const manager = (): android.view.accessibility.AccessibilityManager =>
    app.context.getSystemService(android.content.Context.ACCESSIBILITY_SERVICE);
  const announcement = (): android.view.accessibility.AccessibilityEvent => {
    const type =
      android.view.accessibility.AccessibilityEvent.TYPE_ANNOUNCEMENT;
    return sdk() >= 30
      ? new android.view.accessibility.AccessibilityEvent(type)
      : android.view.accessibility.AccessibilityEvent.obtain(type);
  };
  return {
    speak(text, { interrupt = true } = {}) {
      const accessibility = manager();
      if (!accessibility.isEnabled()) return Promise.resolve();
      if (interrupt) accessibility.interrupt();
      const event = announcement();
      event.setPackageName(app.context.getPackageName());
      event.getText().add(text);
      accessibility.sendAccessibilityEvent(event);
      return Promise.resolve();
    },
    cancel() {
      const accessibility = manager();
      if (accessibility.isEnabled()) accessibility.interrupt();
    },
    active() {
      const accessibility = manager();
      return (
        accessibility.isEnabled() &&
        accessibility
          .getEnabledAccessibilityServiceList(
            android.accessibilityservice.AccessibilityServiceInfo
              .FEEDBACK_SPOKEN,
          )
          .size() > 0
      );
    },
  };
}
