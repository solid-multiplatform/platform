import type { ColorSchemePort } from '@solid-multiplatform/platform/theme';
import { appWindow } from './scene.js';

const UIUserInterfaceStyleDark = 2;

/**
 * The system appearance, read from the screen. Never from the host's views:
 * the iOS host pins its root view dark for the native controls it overlays.
 */
const system = () =>
  UIScreen.mainScreen.traitCollection.userInterfaceStyle ===
  UIUserInterfaceStyleDark
    ? 'dark'
    : 'light';

/**
 * The system's light or dark appearance. `subscribe` observes the app's
 * window, which follows the system: on iOS and tvOS 17 and later through a
 * trait registration, before that through a view in the window that hears
 * every trait change. Either exists only while subscribed.
 */
export function colorScheme(): ColorSchemePort {
  return {
    current: system,
    subscribe(listener) {
      const window = appWindow();
      if (!window) return () => {};
      let last = system();
      const changed = () => {
        const scheme = system();
        if (scheme === last) return;
        last = scheme;
        listener(scheme);
      };
      if (typeof window.registerForTraitChangesWithHandler === 'function') {
        const registration = window.registerForTraitChangesWithHandler(
          [UITraitUserInterfaceStyle],
          changed,
        );
        return () => window.unregisterForTraitChanges(registration);
      }
      return observeTraits(window, changed);
    },
  };
}

interface TraitObserver {
  onChange?: () => void;
  traitCollectionDidChange(previous: UITraitCollection | null): void;
}

// The Objective-C class is defined once, on the first subscription.
let TraitObserverView: (new () => UIView & TraitObserver) | undefined;

/**
 * Inserts a view into `window` that calls `changed` on every trait change
 * the window passes down, until the returned function removes it. It has no
 * size, takes no touches and is hidden from accessibility.
 */
function observeTraits(window: UIWindow, changed: () => void): () => void {
  TraitObserverView ??= UIView.extend<TraitObserver>(
    {
      // One parameter: the runtime matches an override by its arity.
      traitCollectionDidChange(previous) {
        UIView.prototype.traitCollectionDidChange.call(this, previous);
        this.onChange?.();
      },
    },
    { name: 'SolidColorSchemeObserver' },
  );
  const view = new TraitObserverView();
  view.userInteractionEnabled = false;
  view.accessibilityElementsHidden = true;
  view.onChange = changed;
  window.addSubview(view);
  return () => {
    view.onChange = undefined;
    view.removeFromSuperview();
  };
}
