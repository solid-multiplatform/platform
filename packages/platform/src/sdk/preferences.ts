/**
 * The user's accessibility settings as the system has them: text size, bold
 * text, contrast and reduced motion. A host reads them through its
 * `preferences` service; `bindPreferences` puts them in the framework's
 * signals (`useTextScale`, `useBoldText`, `useHighContrast`,
 * `wantsReducedMotion`) and keeps them there while an app is mounted.
 * `mountApp` (so `startApp`) binds them for every app.
 */
import { batch } from 'solid-js';
import {
  setMotionPreference,
  wantsReducedMotion,
} from '../core/motionPreference.js';
import { setBoldText, setHighContrast, setTextScale } from './i18n.js';
import { loadService, peekService, serviceAvailable } from './registry.js';

export { wantsReducedMotion };

/**
 * What the host can read of the user's settings. A field the host cannot
 * read is left out, and the signal it sets keeps its value (an app may set
 * it itself).
 */
export interface Preferences {
  /**
   * The text size as a factor of the default: Android's
   * `Configuration.fontScale`, iOS Dynamic Type (UIKit's scale for body
   * text). `useTextScale` clamps it to 0.5 to 3.
   */
  textScale?: number;
  /** iOS Bold Text; Android 12 and later's font weight adjustment. */
  boldText?: boolean;
  /**
   * iOS Increase Contrast; Android's contrast level (14 and later) or
   * high-contrast text; the browser's `prefers-contrast: more`.
   */
  highContrast?: boolean;
  /**
   * iOS Reduce Motion; Android's animator duration scale 0 (Remove
   * animations); the browser's `prefers-reduced-motion: reduce`; the
   * desktop's animation setting.
   */
  reducedMotion?: boolean;
}

export interface PreferencesPort {
  /** The settings now. */
  get(): Preferences;
  /**
   * Calls `listener` when one of the settings may have changed (`get()`
   * then has the new values), until the returned function is called. The
   * provider listens to the system only while it has listeners. A host that
   * cannot tell leaves it out.
   */
  subscribe?(listener: () => void): () => void;
}

declare module './registry.js' {
  interface ServiceProviders {
    preferences: PreferencesPort;
  }
}

function apply(preferences: Preferences): void {
  const { textScale, boldText, highContrast, reducedMotion } = preferences;
  if (textScale !== undefined) setTextScale(textScale);
  if (boldText !== undefined) setBoldText(boldText);
  if (highContrast !== undefined) setHighContrast(highContrast);
  if (reducedMotion !== undefined) setMotionPreference(reducedMotion);
}

/**
 * Applies the host's `preferences` now and on every change, until the
 * returned function is called: the one writer of `wantsReducedMotion`, and
 * the host's writer of `useTextScale`, `useBoldText` and `useHighContrast`.
 * Values stay as they were when it stops. Does nothing on a host without the
 * service. `mountApp` calls it; an app that builds its renderer itself
 * calls it once.
 */
export function bindPreferences(): () => void {
  let stopped = false;
  let unsubscribe: (() => void) | undefined;
  const bind = (port: PreferencesPort) => {
    if (stopped) return;
    // Together: a change of several settings lays the scene out once.
    const update = () => batch(() => apply(port.get()));
    update();
    unsubscribe = port.subscribe?.(update);
  };
  const port = peekService('preferences');
  if (port !== undefined) bind(port);
  else if (serviceAvailable('preferences') === 'available')
    // A provider that loads its module: applied once it has.
    loadService('preferences').then(bind, () => {});
  return () => {
    stopped = true;
    unsubscribe?.();
    unsubscribe = undefined;
  };
}
