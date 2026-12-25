import type { LocalePort } from '../../../../src/sdk/i18n.js';
import { configurationOf, onConfigurationChanged } from './configuration.js';
import { sdk, type AndroidApp } from './runtime.js';

/**
 * The user's first preferred locale, from the app's `Configuration`. The
 * host's activity handles `locale` and `layoutDirection` changes itself (the
 * system's language or the app's own, from Android 13), so it is not
 * recreated: `subscribe` tells the scene instead, following the
 * application's configuration changes (configuration.ts) while it has
 * listeners.
 */
export function locale(app: AndroidApp): LocalePort {
  const tag = (configuration: android.content.res.Configuration): string =>
    (sdk() >= 24
      ? configuration.getLocales().get(0)
      : configuration.locale
    ).toLanguageTag();
  // What a listener is told about: the locale and the direction it lays out
  // in, which the developer option to force right-to-left changes alone.
  const read = (configuration: android.content.res.Configuration): string =>
    tag(configuration) + ' ' + configuration.getLayoutDirection();
  return {
    current: () => tag(configurationOf(app)),
    subscribe(listener) {
      let last = read(configurationOf(app));
      return onConfigurationChanged(app, (configuration) => {
        const next = read(configuration);
        if (next === last) return;
        last = next;
        listener();
      });
    },
  };
}
