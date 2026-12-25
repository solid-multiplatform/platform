// The Android launchers follow the system font size and language in place:
// the activity handles `fontScale`, `locale` and `layoutDirection` changes
// itself (hosts/android/AndroidManifest.xml), the launcher installs the
// `preferences` service, whose binding (`bindPreferences`, which `mountApp`
// runs for every app) sets `useTextScale` from `Configuration.fontScale` at
// start and on every change, and the locale service tells its subscribers.
// Before, no host set the text scale, and either change destroyed and
// remounted the scene.
//
// Every reader of configuration changes (preferences, locale, colour
// scheme) shares one `ComponentCallbacks` registration, made while one
// listens.
import { afterEach, expect, it, vi } from 'vitest';
import { runAndroid } from '../../hosts/android/index.mjs';
import { runAndroidTV } from '../../hosts/android-tv/index.mjs';
import { colorScheme } from '../../hosts/nativescript/providers/android/color-scheme.js';
import { locale } from '../../hosts/nativescript/providers/android/locale.js';
import type {
  AndroidApp,
  AndroidFeatures,
} from '../../hosts/nativescript/providers/android/manifest.js';
import { setTextScale, useTextScale } from '../../src/sdk/i18n.js';
import { bindPreferences } from '../../src/sdk/preferences.js';
import { resetServices } from '../../src/sdk/services.js';

/** The application's configuration, and the callbacks registered for it. */
const device = vi.hoisted(() => {
  const configuration = {
    fontScale: 1,
    uiMode: 0x10,
    tag: 'en-US',
    direction: 0,
  };
  const registered = new Set<{
    onConfigurationChanged(configuration: unknown): void;
  }>();
  const read = () => {
    const now = { ...configuration };
    return {
      fontScale: now.fontScale,
      uiMode: now.uiMode,
      getLocales: () => ({ get: () => ({ toLanguageTag: () => now.tag }) }),
      getLayoutDirection: () => now.direction,
    };
  };
  const app = {
    context: {
      getResources: () => ({ getConfiguration: read }),
      // What the preferences provider also reads and observes: standard
      // contrast, animations on.
      getContentResolver: () => ({
        registerContentObserver() {},
        unregisterContentObserver() {},
      }),
      getSystemService: () => ({
        getContrast: () => 0,
        addContrastChangeListener() {},
        removeContrastChangeListener() {},
        isHighContrastTextEnabled: () => false,
        addHighContrastTextStateChangeListener() {},
        removeHighContrastTextStateChangeListener() {},
      }),
      getMainExecutor: () => ({}),
      registerComponentCallbacks: (callbacks: never) =>
        registered.add(callbacks),
      unregisterComponentCallbacks: (callbacks: never) => {
        if (!registered.delete(callbacks))
          throw new Error('unregistered callbacks that were not registered');
      },
    },
    on() {},
    off() {},
  };
  return {
    configuration,
    registered,
    app,
    /** The system changed the configuration: every registration hears it. */
    change(next: Partial<typeof configuration>) {
      Object.assign(configuration, next);
      for (const callbacks of Array.from(registered))
        callbacks.onConfigurationChanged(read());
    },
  };
});

vi.mock('@nativescript/core', () => ({
  Application: { android: device.app, on() {}, off() {} },
  Utils: { android: { setDarkModeHandler() {} } },
  GridLayout: class {},
  Canvas: {},
}));
// The NativeScript boot: binds the host to a fake scene with a real key
// bridge, and takes it down when the app stops.
vi.mock('../../hosts/nativescript/boot.mjs', async () => {
  const { KeyBridge } =
    await import('../../src/hosts/nativescript/KeyBridge.js');
  return {
    runNativeApp(
      _target: string,
      _loadApp: unknown,
      bindDevice: (...args: unknown[]) => (() => void) | { dispose(): void },
    ) {
      const platform = { Config: { rendererOptions: {} } };
      const bound = bindDevice({}, new KeyBridge(), platform, {});
      return () => {
        if (typeof bound === 'function') bound();
        else bound.dispose();
      };
    },
  };
});
vi.mock('../../hosts/nativescript/viewport.mjs', () => ({
  bindMobileViewport: () => ({ dispose() {}, refresh() {} }),
}));
vi.mock('../../hosts/nativescript/tv-viewport.mjs', () => ({
  bindTVViewport: () => () => {},
}));
vi.mock('../../hosts/nativescript/touch.mjs', () => ({
  bindSceneTouch: () => ({ input: {}, dispose() {} }),
}));
vi.mock('../../hosts/nativescript/back.android.ts', () => ({
  bindAndroidBack: () => () => {},
  keepNativeScriptBackCallbackOff() {},
}));
vi.mock('../../hosts/android-tv/platform.android.ts', () => ({
  bindAndroidCanvas: () => () => {},
}));
vi.mock('../../hosts/android-tv/input.android.ts', () => ({
  bindAndroidInput: () => () => {},
}));

const features: AndroidFeatures = {
  sdk: 36,
  permissions: [],
  battery: false,
  vibrator: false,
  camera: false,
  location: false,
  biometrics: false,
  sensors: false,
  share: false,
  browser: false,
  maps: false,
  documents: false,
  playReview: false,
};

/** The Android classes the providers construct and read. */
function stubAndroid() {
  vi.stubGlobal('android', {
    content: {
      ComponentCallbacks: class {
        constructor(implementation: object) {
          Object.assign(this, implementation);
        }
      },
      res: {
        Configuration: { UI_MODE_NIGHT_MASK: 0x30, UI_MODE_NIGHT_YES: 0x20 },
      },
      Context: { UI_MODE_SERVICE: 'uimode', ACCESSIBILITY_SERVICE: 'a11y' },
    },
    os: {
      Build: { VERSION: { SDK_INT: 36 } },
      Handler: class {},
      Looper: { getMainLooper: () => ({}) },
    },
    provider: {
      Settings: {
        Global: {
          ANIMATOR_DURATION_SCALE: 'animator_duration_scale',
          getFloat: () => 1,
          getUriFor: () => ({}),
        },
        Secure: { getInt: () => 0, getUriFor: () => ({}) },
      },
    },
    view: {
      accessibility: {
        AccessibilityManager: { HighContrastTextStateChangeListener: class {} },
      },
    },
    database: { ContentObserver: { extend: () => class {} } },
    app: {
      UiModeManager: {
        ContrastChangeListener: class {
          constructor(implementation: object) {
            Object.assign(this, implementation);
          }
        },
      },
    },
  });
}

const loadApp = () => Promise.resolve({ mount: () => () => {} });

afterEach(() => {
  setTextScale(1);
  Object.assign(device.configuration, {
    fontScale: 1,
    uiMode: 0x10,
    tag: 'en-US',
    direction: 0,
  });
  device.registered.clear();
  resetServices();
  vi.unstubAllGlobals();
});

for (const [target, run] of [
  ['android', runAndroid],
  ['android-tv', runAndroidTV],
] as const)
  it(`${target} applies the system font size in place until the app stops`, () => {
    stubAndroid();
    // Configuration.fontScale is a Java float: 1.3f reads as this double.
    device.configuration.fontScale = Math.fround(1.3);
    const stop = run(loadApp, { services: { features } });
    // What mountApp does as it mounts the app.
    const unbind = bindPreferences();
    expect(useTextScale()).toBe(1.3);
    expect(device.registered.size).toBe(1);

    device.change({ fontScale: Math.fround(1.15) });
    expect(useTextScale()).toBe(1.15);
    device.change({ fontScale: 1.5 });
    expect(useTextScale()).toBe(1.5);

    unbind();
    stop();
    expect(device.registered.size).toBe(0);
    device.change({ fontScale: 2 });
    expect(useTextScale()).toBe(1.5);
  });

it('the locale service tells its subscribers of a new language or direction', () => {
  stubAndroid();
  const port = locale(device.app as unknown as AndroidApp);
  const heard = vi.fn();
  const stop = port.subscribe!(heard);

  device.change({ fontScale: 1.2 });
  expect(heard).not.toHaveBeenCalled();
  device.change({ tag: 'fr-FR' });
  expect(heard).toHaveBeenCalledTimes(1);
  expect(port.current()).toBe('fr-FR');
  // The developer option that forces right-to-left changes the direction
  // alone.
  device.change({ direction: 1 });
  expect(heard).toHaveBeenCalledTimes(2);

  stop();
  device.change({ tag: 'ja-JP' });
  expect(heard).toHaveBeenCalledTimes(2);
  expect(device.registered.size).toBe(0);
});

it('preferences, locale and colour scheme share one registration while one listens', () => {
  stubAndroid();
  const app = device.app as unknown as AndroidApp;
  const stopApp = runAndroid(loadApp, { services: { features } });
  const unbind = bindPreferences();
  const heardLocale = vi.fn();
  const heardScheme = vi.fn();
  const stopLocale = locale(app).subscribe!(heardLocale);
  const stopScheme = colorScheme(app).subscribe!(heardScheme);
  expect(device.registered.size).toBe(1);

  device.change({ uiMode: 0x20, tag: 'de-DE', fontScale: 1.15 });
  expect(heardScheme).toHaveBeenCalledWith('dark');
  expect(heardLocale).toHaveBeenCalledTimes(1);
  expect(useTextScale()).toBe(1.15);

  unbind();
  stopApp();
  stopLocale();
  expect(device.registered.size).toBe(1);
  stopScheme();
  expect(device.registered.size).toBe(0);
});
