import type { SpeechPort } from '@solid-multiplatform/platform/a11y';

/**
 * Announcements through VoiceOver (`UIAccessibilityAnnouncementNotification`),
 * on iOS and tvOS; nothing while VoiceOver is off. A phrase that does not
 * interrupt is queued after what VoiceOver is saying, and `lang` is its
 * speech language. VoiceOver has no way to stop an announcement: `cancel`
 * does nothing. Resolves once VoiceOver has the announcement.
 */
export function speech(): SpeechPort {
  return {
    speak(text, { lang, interrupt = true } = {}) {
      if (!UIAccessibilityIsVoiceOverRunning()) return Promise.resolve();
      const keys: string[] = [];
      const values: unknown[] = [];
      if (!interrupt) {
        keys.push(UIAccessibilitySpeechAttributeQueueAnnouncement);
        values.push(true);
      }
      if (lang !== undefined) {
        keys.push(UIAccessibilitySpeechAttributeLanguage);
        values.push(lang);
      }
      UIAccessibilityPostNotification(
        UIAccessibilityAnnouncementNotification,
        keys.length === 0
          ? text
          : NSAttributedString.alloc().initWithStringAttributes(
              text,
              NSDictionary.dictionaryWithObjectsForKeys(values, keys),
            ),
      );
      return Promise.resolve();
    },
    cancel() {},
    active: () => UIAccessibilityIsVoiceOverRunning(),
  };
}
