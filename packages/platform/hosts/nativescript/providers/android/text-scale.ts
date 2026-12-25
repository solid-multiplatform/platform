import { setTextScale } from '@solid-multiplatform/platform/i18n';
import { configurationOf, onConfigurationChanged } from './configuration.js';
import type { AndroidApp } from './runtime.js';

/**
 * Sets `useTextScale` from the system font size (`Configuration.fontScale`)
 * now and on every change, until the returned function is called. The
 * host's activity handles `fontScale` changes itself, so the scene's text
 * grows in place: the theme multiplies its type sizes by the scale.
 * `fontScale` is a Java float, so 1.3 arrives as 1.2999999523162842; it is
 * rounded to three places so the scene sees the value the user picked.
 */
export function bindAndroidTextScale(app: AndroidApp): () => void {
  const apply = (configuration: android.content.res.Configuration) =>
    setTextScale(Math.round(configuration.fontScale * 1000) / 1000);
  apply(configurationOf(app));
  return onConfigurationChanged(app, apply);
}
