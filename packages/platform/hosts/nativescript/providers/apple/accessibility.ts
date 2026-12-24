import {
  setHighContrast,
  setTextScale,
} from '@solid-multiplatform/platform/i18n';
import { observe } from './observe.js';

/** Body text's size in points at the default text size: the scale's unit. */
const BODY_POINTS = 17;

/**
 * The user's text settings on iOS and tvOS (every API here exists on both).
 * Reading them does nothing else; `subscribe` observes the system only while
 * a listener is subscribed.
 */
export interface AppleTextPreferences {
  /**
   * Dynamic Type as a factor of the default size: what UIKit scales body
   * text by at the user's size (about 0.82 at the smallest, 3.12 at the
   * largest accessibility size).
   */
  textScale(): number;
  /** Increase Contrast. */
  highContrast(): boolean;
  /** Bold Text. */
  boldText(): boolean;
  /**
   * Calls `listener` when one of them changed (read them again then), until
   * the returned function is called.
   */
  subscribe(listener: () => void): () => void;
}

export function appleTextPreferences(): AppleTextPreferences {
  return {
    textScale() {
      // The system's own curve for body text, not a table of sizes.
      const traits =
        UITraitCollection.traitCollectionWithPreferredContentSizeCategory(
          UIApplication.sharedApplication.preferredContentSizeCategory,
        );
      return (
        UIFontMetrics.metricsForTextStyle(
          UIFontTextStyleBody,
        ).scaledValueForValueCompatibleWithTraitCollection(
          BODY_POINTS,
          traits,
        ) / BODY_POINTS
      );
    },
    highContrast: () => UIAccessibilityDarkerSystemColorsEnabled(),
    boldText: () => UIAccessibilityIsBoldTextEnabled(),
    subscribe(listener) {
      const stops = [
        UIContentSizeCategoryDidChangeNotification,
        UIAccessibilityDarkerSystemColorsStatusDidChangeNotification,
        UIAccessibilityBoldTextStatusDidChangeNotification,
      ].map((name) => observe(name, listener));
      return () => stops.forEach((stop) => stop());
    },
  };
}

/**
 * Sets `useTextScale` from Dynamic Type and `useHighContrast` from Increase
 * Contrast, now and on every change, until the returned function is called.
 * Bold Text has no SDK signal yet, so it is not applied.
 */
export function bindAppleTextPreferences(
  preferences: AppleTextPreferences = appleTextPreferences(),
): () => void {
  const apply = () => {
    setTextScale(preferences.textScale());
    setHighContrast(preferences.highContrast());
  };
  apply();
  return preferences.subscribe(apply);
}
