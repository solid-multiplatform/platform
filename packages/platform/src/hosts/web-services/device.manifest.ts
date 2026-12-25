// Browser providers for: clipboard, share, haptics, device info, battery, memory, connectivity, keep-awake, orientation, system bars, external links, locale, colour scheme, accessibility preferences, speech, key events, lifecycle, deep links, notifications, network requests.
//
// Lazy entries load ./device.ts on first use. Eager entries are the plain
// objects of ./device.sync.ts, for two reasons:
//
// - Browsers allow clipboard access, the share sheet, a new tab, the
//   notification prompt and orientation and wake locks only while handling a
//   user gesture. An `import()` between the app's call and the browser's
//   would lose the gesture on the first use, so these must already be loaded.
// - `deviceMemory`, `connectionQuality`, `applySystemBarStyle`, `createI18n`,
//   `bindColorScheme`, `bindPreferences`, `createShortcuts`, `bindMediaKeys`
//   and the announcer are synchronous.
//
// Not here: app review and secure storage (a browser has neither); settings,
// push and background jobs, which need the application's namespace or its
// service worker (`webAppServices` in ./index.ts).
import type { PlatformTarget } from '../../sdk/capabilities.js';
import type { ProviderMap } from '../../sdk/registry.js';
import {
  clipboard,
  colorScheme,
  connectivity,
  keepAwake,
  keyEvents,
  locale,
  memory,
  notifications,
  openExternal,
  orientation,
  preferences,
  share,
  speech,
  speechSynthesisApi,
  systemBars,
  tizenAppCommon,
  tizenKeepAwake,
  wakeLockApi,
} from './device.sync.js';

const load = () => import('./device.js');

export const deviceServices: ProviderMap = {
  // Eager: needs the user's gesture.
  clipboard,
  share,
  openExternal,
  orientation,
  keepAwake,
  notifications,
  // Eager: read by synchronous SDK functions.
  memory,
  connectivity,
  systemBars,
  locale,
  colorScheme,
  preferences,
  speech,
  keyEvents,
  // Lazy.
  haptics: () => load().then((m) => m.haptics),
  deviceInfo: () => load().then((m) => m.deviceInfo),
  battery: () => load().then((m) => m.battery),
  lifecycle: () => load().then((m) => m.lifecycle),
  links: () => load().then((m) => m.links),
  request: () => load().then((m) => m.request),
};

/** A vibration motor: the Vibration API on a touch screen. */
const vibrates = (): boolean =>
  typeof navigator.vibrate === 'function' &&
  typeof matchMedia === 'function' &&
  matchMedia('(pointer: coarse)').matches;

/**
 * The entries of `deviceServices` that depend on the browser, decided when a
 * host installs them: property reads and one media query, nothing loaded,
 * constructed or subscribed. Spread over `deviceServices`. A service set to
 * `undefined` is not installed, so the SDK reports it `unavailable` rather
 * than doing nothing.
 *
 * - A TV's browser has no vibration motor, does not rotate and has no system
 *   bars.
 * - `haptics` needs `navigator.vibrate` on a touch screen: a desktop browser
 *   can have the API and no motor.
 * - `keepAwake` needs the Screen Wake Lock API, or on Tizen the TV's screen
 *   saver switch (`webapis.appcommon`), which is used first there.
 * - `speech` needs the Web Speech API's synthesis (`speechSynthesis`).
 */
export function browserDeviceServices(
  target: Extract<PlatformTarget, 'web' | 'tizen' | 'webos' | 'vizio' | 'ps4'>,
): ProviderMap {
  const tv = target !== 'web';
  const tizen = target === 'tizen' ? tizenAppCommon() : undefined;
  return {
    haptics: !tv && vibrates() ? deviceServices.haptics : undefined,
    orientation: tv ? undefined : orientation,
    systemBars: tv ? undefined : systemBars,
    keepAwake: tizen
      ? () => tizenKeepAwake(tizen)
      : wakeLockApi()
        ? keepAwake
        : undefined,
    speech: speechSynthesisApi() ? speech : undefined,
  };
}
