import type { PreferencesPort } from '@solid-multiplatform/platform/preferences';
import { observe } from './observe.js';

/** Body text's size in points at the default text size: the scale's unit. */
const BODY_POINTS = 17;

/**
 * Dynamic Type as a factor of the default size: what UIKit scales body text
 * by at the user's size (about 0.82 at the smallest, 3.12 at the largest
 * accessibility size). The system's own curve, not a table of sizes.
 */
function textScale(): number {
  const traits =
    UITraitCollection.traitCollectionWithPreferredContentSizeCategory(
      UIApplication.sharedApplication.preferredContentSizeCategory,
    );
  return (
    UIFontMetrics.metricsForTextStyle(
      UIFontTextStyleBody,
    ).scaledValueForValueCompatibleWithTraitCollection(BODY_POINTS, traits) /
    BODY_POINTS
  );
}

/**
 * The user's settings on iOS and tvOS (every API here exists on both):
 * Dynamic Type, Bold Text, Increase Contrast and Reduce Motion. Reading them
 * does nothing else; `subscribe` observes their four change notifications
 * only while a listener is subscribed.
 */
export function preferences(): PreferencesPort {
  return {
    get: () => ({
      textScale: textScale(),
      boldText: UIAccessibilityIsBoldTextEnabled(),
      highContrast: UIAccessibilityDarkerSystemColorsEnabled(),
      reducedMotion: UIAccessibilityIsReduceMotionEnabled(),
    }),
    subscribe(listener) {
      const stops = [
        UIContentSizeCategoryDidChangeNotification,
        UIAccessibilityBoldTextStatusDidChangeNotification,
        UIAccessibilityDarkerSystemColorsStatusDidChangeNotification,
        UIAccessibilityReduceMotionStatusDidChangeNotification,
      ].map((name) => observe(name, listener));
      return () => stops.forEach((stop) => stop());
    },
  };
}
