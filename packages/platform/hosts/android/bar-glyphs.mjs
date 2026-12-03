import { systemBarStyle } from '@solid-multiplatform/platform/device';

/**
 * NativeScript's dark-mode question for one bar: `true` gives the bar light
 * glyphs, `false` dark ones. NativeScript restyles both bars for the system's
 * light or dark mode at start and every time that mode changes, and asks
 * this first. The answer is the glyphs the app asked for with
 * `applySystemBarStyle`, so they outlast a theme change; a bar the app has
 * not styled follows the system, as it does without a handler.
 */
export function lightBarGlyphs(bar, resources) {
  const content =
    systemBarStyle()[bar === 'status' ? 'statusBar' : 'navigationBar']?.content;
  if (content !== undefined) return content === 'light';
  const configuration = android.content.res.Configuration;
  return (
    (resources.getConfiguration().uiMode & configuration.UI_MODE_NIGHT_MASK) ===
    configuration.UI_MODE_NIGHT_YES
  );
}
