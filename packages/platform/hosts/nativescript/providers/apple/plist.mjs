// What each Apple service needs in the app's Info.plist. Plain data and a
// pure function with no imports, so the CLI can load this file from an
// installed package as it is, and the iOS host gates services on the same
// table at run time.

/**
 * Per service: `phone` for the ones only iOS provides, `tv` for the ones
 * only tvOS provides, then what Info.plist must declare. A service with
 * nothing to declare is `{}`. A service that is not here has no Apple
 * provider.
 */
const SERVICES = {
  settings: {},
  secureStorage: {},
  deviceInfo: {},
  locale: {},
  colorScheme: {},
  preferences: {},
  speech: {},
  lifecycle: {},
  connectivity: {},
  memory: {},
  keepAwake: {},
  openExternal: {},
  fileSystem: {},
  links: {},
  // Now Playing and the remote commands need no background mode. Playing on
  // in the background is `video.backgroundPlayback`'s to declare: App Review
  // rejects the audio mode in an app that plays nothing audible there.
  mediaSession: {},
  videoSurface: {},
  videoPlayer: {},
  // The host's key bridge: the Siri Remote, an iPad's keyboard.
  keyEvents: {},
  appReview: { phone: true },
  battery: { phone: true },
  clipboard: { phone: true },
  haptics: { phone: true },
  notifications: { phone: true },
  orientation: { phone: true },
  share: { phone: true },
  systemBars: { phone: true },
  biometrics: { phone: true, usageDescriptions: ['NSFaceIDUsageDescription'] },
  geolocation: {
    phone: true,
    usageDescriptions: ['NSLocationWhenInUseUsageDescription'],
  },
  // The host installs no provider for these two: the app installs
  // `messagingPort` or `appleJobs` (hosts/nativescript/apple-providers.mjs),
  // which need these declarations.
  push: { phone: true, backgroundModes: ['remote-notification'] },
  jobs: {
    phone: true,
    backgroundModes: ['fetch'],
    infoPlistKeys: ['BGTaskSchedulerPermittedIdentifiers'],
  },
};

/**
 * The Info.plist keys and background modes the selected services need on a
 * phone or a TV, each sorted. Services that need nothing (settings,
 * Keychain, clipboard, ...) contribute nothing. Services with no provider
 * for the form are listed in `unavailable`, in the order given, and need
 * nothing.
 */
export function appleInfoPlistRequirements(services, form) {
  if (form !== 'phone' && form !== 'tv')
    throw new TypeError('Unknown Apple form: ' + form);
  const result = {
    usageDescriptions: [],
    infoPlistKeys: [],
    backgroundModes: [],
    unavailable: [],
  };
  for (const name of new Set(services)) {
    const needs = Object.hasOwn(SERVICES, name) ? SERVICES[name] : null;
    if (
      !needs ||
      (form === 'tv' && needs.phone) ||
      (form === 'phone' && needs.tv)
    ) {
      result.unavailable.push(name);
      continue;
    }
    for (const key of ['usageDescriptions', 'infoPlistKeys', 'backgroundModes'])
      for (const value of needs[key] ?? [])
        if (!result[key].includes(value)) result[key].push(value);
  }
  result.usageDescriptions.sort();
  result.infoPlistKeys.sort();
  result.backgroundModes.sort();
  return result;
}
