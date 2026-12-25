import type {
  Preferences,
  PreferencesPort,
} from '../../../../src/sdk/preferences.js';
import { configurationOf, onConfigurationChanged } from './configuration.js';
import { mainHandler, sdk, type AndroidApp } from './runtime.js';

/** `Configuration.FONT_WEIGHT_ADJUSTMENT_UNDEFINED`. */
const WEIGHT_UNDEFINED = 2147483647;
/** Settings.Secure's high-contrast text switch (hidden before API 36's getter). */
const HIGH_TEXT_CONTRAST = 'high_text_contrast_enabled';

let Observer:
  | (new (handler: android.os.Handler) => android.database.ContentObserver)
  | undefined;
// The one live port's handler. A Java subclass made by `extend` keeps the
// functions it was first given, so they reach the port through here.
let settingChanged: (() => void) | undefined;

const same = (a: Preferences, b: Preferences): boolean =>
  a.textScale === b.textScale &&
  a.boldText === b.boldText &&
  a.highContrast === b.highContrast &&
  a.reducedMotion === b.reducedMotion;

/**
 * The user's text and motion settings: `Configuration.fontScale`, bold text
 * as the font weight adjustment (API 31 and later), contrast as the
 * system's contrast level above standard (API 34 and later) or high-contrast
 * text, and reduced motion as an animator duration scale of 0 (Remove
 * animations).
 *
 * `subscribe` holds, only while it has listeners, the application's shared
 * configuration callback (`configuration.ts`: font scale and weight), a
 * content observer on the animator scale, one on high-contrast text (its own
 * listener on API 36 and later) and, on API 34 and later, a contrast
 * listener; a listener is called when a value changed. The host's
 * activity handles `fontScale` changes itself, so a text size change
 * reaches the scene in place; a bold text change, and on a phone a change of
 * the contrast level (it changes the system's colours too), recreates the
 * activity and the app's next mount reads it.
 */
export function preferences(app: AndroidApp): PreferencesPort {
  const context = app.context;
  const resolver = () => context.getContentResolver();
  const uiMode = (): android.app.UiModeManager =>
    context.getSystemService(android.content.Context.UI_MODE_SERVICE);
  const accessibility = (): android.view.accessibility.AccessibilityManager =>
    context.getSystemService(android.content.Context.ACCESSIBILITY_SERVICE);
  const highTextContrast = (): boolean => {
    if (sdk() >= 36) return accessibility().isHighContrastTextEnabled();
    try {
      return (
        android.provider.Settings.Secure.getInt(
          resolver(),
          HIGH_TEXT_CONTRAST,
          0,
        ) === 1
      );
    } catch {
      // A device that does not let apps read it.
      return false;
    }
  };
  const get = (): Preferences => {
    const config = configurationOf(app);
    const result: Preferences = {
      // A Java float: 1.3 arrives as 1.2999999523162842.
      textScale: Math.round(config.fontScale * 1000) / 1000,
      highContrast:
        (sdk() >= 34 && uiMode().getContrast() > 0) || highTextContrast(),
      reducedMotion:
        android.provider.Settings.Global.getFloat(
          resolver(),
          android.provider.Settings.Global.ANIMATOR_DURATION_SCALE,
          1,
        ) === 0,
    };
    if (sdk() >= 31) {
      const weight = config.fontWeightAdjustment;
      result.boldText = weight !== WEIGHT_UNDEFINED && weight > 0;
    }
    return result;
  };

  const listeners = new Set<() => void>();
  let stop: (() => void) | undefined;
  let last: Preferences = {};
  const changed = () => {
    const next = get();
    if (same(next, last)) return;
    last = next;
    for (const listener of Array.from(listeners)) listener();
  };
  const start = (): (() => void) => {
    last = get();
    const stopConfiguration = onConfigurationChanged(app, changed);
    Observer ??= android.database.ContentObserver.extend({
      onChange: () => settingChanged?.(),
    });
    settingChanged = changed;
    const observer = new Observer(mainHandler());
    const observe = (uri: android.net.Uri) =>
      resolver().registerContentObserver(uri, false, observer);
    observe(
      android.provider.Settings.Global.getUriFor(
        android.provider.Settings.Global.ANIMATOR_DURATION_SCALE,
      ),
    );
    let contrast: android.app.UiModeManager.ContrastChangeListener | undefined;
    if (sdk() >= 34) {
      contrast = new android.app.UiModeManager.ContrastChangeListener({
        onContrastChanged: changed,
      });
      uiMode().addContrastChangeListener(context.getMainExecutor(), contrast);
    }
    let highText:
      | android.view.accessibility.AccessibilityManager.HighContrastTextStateChangeListener
      | undefined;
    if (sdk() >= 36) {
      // `isHighContrastTextEnabled` follows the setting a moment later than
      // an observer of it hears: the listener is told once it has.
      highText =
        new android.view.accessibility.AccessibilityManager.HighContrastTextStateChangeListener(
          { onHighContrastTextStateChanged: changed },
        );
      accessibility().addHighContrastTextStateChangeListener(
        context.getMainExecutor(),
        highText,
      );
    } else
      observe(android.provider.Settings.Secure.getUriFor(HIGH_TEXT_CONTRAST));
    return () => {
      if (settingChanged === changed) settingChanged = undefined;
      stopConfiguration();
      resolver().unregisterContentObserver(observer);
      if (contrast) uiMode().removeContrastChangeListener(contrast);
      if (highText)
        accessibility().removeHighContrastTextStateChangeListener(highText);
    };
  };
  return {
    get,
    subscribe(listener) {
      listeners.add(listener);
      stop ??= start();
      return () => {
        if (!listeners.delete(listener) || listeners.size) return;
        stop?.();
        stop = undefined;
      };
    },
  };
}
