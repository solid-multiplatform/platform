import type {
  ColorScheme,
  ColorSchemePort,
} from '../../../../src/sdk/theme.jsx';
import { configurationOf, onConfigurationChanged } from './configuration.js';
import type { AndroidApp } from './runtime.js';

/**
 * The system's night mode, from `Configuration.uiMode`. `subscribe` follows
 * the application's configuration changes (configuration.ts) for as long as
 * it has listeners; the host's activity handles `uiMode` changes itself, so
 * it is not recreated.
 */
export function colorScheme(app: AndroidApp): ColorSchemePort {
  const configuration = android.content.res.Configuration;
  const read = (config: android.content.res.Configuration): ColorScheme =>
    (config.uiMode & configuration.UI_MODE_NIGHT_MASK) ===
    configuration.UI_MODE_NIGHT_YES
      ? 'dark'
      : 'light';
  const current = (): ColorScheme => read(configurationOf(app));
  const listeners = new Set<(scheme: ColorScheme) => void>();
  let stop: (() => void) | undefined;
  let last: ColorScheme | undefined;
  return {
    current,
    subscribe(listener) {
      if (!stop) {
        last = current();
        stop = onConfigurationChanged(app, (config) => {
          const next = read(config);
          if (next === last) return;
          last = next;
          for (const each of Array.from(listeners)) each(next);
        });
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size || !stop) return;
        stop();
        stop = undefined;
      };
    },
  };
}
