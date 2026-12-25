// The parts of the Android providers that need no device: what the manifest
// must declare for each service, which services each form gets, that
// installing them touches nothing, path confinement, and the listeners the
// result dispatcher and permission ports hold.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  ANDROID_PREVIEW_SERVICES,
  ANDROID_TV_PREVIEW_SERVICES,
  androidServices,
  type AndroidApp,
  type AndroidFeatures,
} from '../hosts/nativescript/providers/android/manifest.js';
import { haptics } from '../hosts/nativescript/providers/android/haptics.js';
import { confinePath } from '../hosts/nativescript/providers/android/paths.js';
import { androidPermission } from '../hosts/nativescript/providers/android/permission.js';
import {
  ANDROID_SERVICES,
  androidManifestRequirements,
  applyAndroidManifestRequirements,
} from '../hosts/nativescript/providers/android/requirements.mjs';
import {
  pendingResults,
  startForResult,
} from '../hosts/nativescript/providers/android/results.js';
import { fullscreen } from '../hosts/nativescript/providers/android/fullscreen.js';
import { softKeyboard } from '../hosts/nativescript/providers/android/soft-keyboard.js';
import { systemBars } from '../hosts/nativescript/providers/android/system-bars.js';
import { systemGestures } from '../hosts/nativescript/providers/android/system-gestures.js';
import { KeyBridge } from '../src/hosts/nativescript/KeyBridge.js';
import { applySystemBarStyle } from '../src/sdk/device.js';
import { createShortcuts } from '../src/sdk/shortcuts.js';
import {
  installServices,
  installedServices,
  peekService,
  resetServices,
  serviceAvailable,
} from '../src/sdk/services.js';

const PERMISSION = 'android.permission.';

const everything: AndroidFeatures = {
  sdk: 36,
  permissions: [
    'INTERNET',
    'ACCESS_NETWORK_STATE',
    'VIBRATE',
    'POST_NOTIFICATIONS',
    'USE_BIOMETRIC',
    'ACCESS_FINE_LOCATION',
    'READ_CONTACTS',
    'READ_CALENDAR',
  ].map((name) => PERMISSION + name),
  battery: true,
  vibrator: true,
  camera: true,
  location: true,
  biometrics: true,
  sensors: true,
  share: true,
  browser: true,
  maps: true,
  documents: true,
  playReview: true,
};

const nothing: AndroidFeatures = {
  ...everything,
  sdk: 28,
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

/** An application object whose every use is a test failure. */
const untouched = new Proxy({} as AndroidApp, {
  get(_target, name) {
    throw new Error('The app object was read: ' + String(name));
  },
});

const jobs = { sync: { className: 'app.SyncJob', id: 1 } };
const keyTarget = new EventTarget();

afterEach(() => {
  resetServices();
  vi.unstubAllGlobals();
});

describe('androidManifestRequirements', () => {
  test('a service brings its permissions, features and queries', () => {
    expect(androidManifestRequirements(['connectivity'], 'tv')).toEqual({
      permissions: [{ name: PERMISSION + 'ACCESS_NETWORK_STATE' }],
      features: [],
      queries: [],
      providers: [],
      resources: {},
      services: [],
      activity: {},
      unavailable: [],
    });
    const location = androidManifestRequirements(['geolocation'], 'phone');
    expect(location.permissions.map((entry) => entry.name)).toEqual([
      PERMISSION + 'ACCESS_COARSE_LOCATION',
      PERMISSION + 'ACCESS_FINE_LOCATION',
    ]);
    // Location permissions would otherwise make GPS a required feature.
    expect(location.features).toContainEqual({
      name: 'android.hardware.location.gps',
      required: false,
    });
    expect(
      androidManifestRequirements(['openExternal', 'maps'], 'phone').queries,
    ).toEqual([
      {
        action: 'android.intent.action.VIEW',
        category: 'android.intent.category.BROWSABLE',
        scheme: 'https',
      },
      { action: 'android.intent.action.VIEW', scheme: 'geo' },
    ]);
  });

  test('share and camera share one FileProvider and its paths file', () => {
    const needs = androidManifestRequirements(
      ['share', 'camera', 'share'],
      'phone',
    );
    expect(needs.providers).toEqual([
      {
        name: 'androidx.core.content.FileProvider',
        authority: '${applicationId}.solid.files',
        resource: 'solid_file_paths',
      },
    ]);
    expect(Object.keys(needs.resources)).toEqual(['xml/solid_file_paths.xml']);
    expect(needs.resources['xml/solid_file_paths.xml']).toContain(
      '<cache-path name="cache" path="." />',
    );
    // The camera intent needs no CAMERA permission, and must not get one.
    expect(needs.permissions).toEqual([]);
  });

  test('a TV gets nothing for phone-only services', () => {
    const needs = androidManifestRequirements(
      ['notifications', 'contacts', 'haptics', 'biometrics', 'maps', 'audio'],
      'tv',
    );
    expect(needs.unavailable).toEqual([
      'notifications',
      'contacts',
      'haptics',
      'biometrics',
      'maps',
    ]);
    expect(needs.permissions).toEqual([{ name: PERMISSION + 'INTERNET' }]);
    expect(needs.queries).toEqual([]);
  });

  test('services without an Android provider are reported', () => {
    const absent = ['push', 'microphone', 'thumbnails'] as const;
    expect(androidManifestRequirements(absent, 'phone').unavailable).toEqual(
      absent,
    );
  });

  test('jobs declare the JobService classes the app names', () => {
    expect(
      androidManifestRequirements(['jobs'], 'tv', { jobs: ['app.SyncJob'] })
        .services,
    ).toEqual([
      { name: 'app.SyncJob', permission: PERMISSION + 'BIND_JOB_SERVICE' },
    ]);
    expect(
      androidManifestRequirements(['audio'], 'tv', { jobs: ['app.SyncJob'] })
        .services,
    ).toEqual([]);
  });

  test('fullscreen needs no manifest entries on a phone', () => {
    expect(
      androidManifestRequirements(['fullscreen'], 'phone').activity,
    ).toEqual({});
  });

  test('an unknown form is refused', () => {
    expect(() =>
      androidManifestRequirements(['audio'], 'watch' as never),
    ).toThrow(TypeError);
  });
});

describe('applyAndroidManifestRequirements', () => {
  const manifest = readFileSync(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      '../hosts/android/AndroidManifest.xml',
    ),
    'utf8',
  );
  const needs = androidManifestRequirements(ANDROID_SERVICES, 'phone', {
    jobs: ['app.SyncJob'],
  });
  const applied = applyAndroidManifestRequirements(manifest, needs);

  test('the phone manifest declares the network-state permission', () => {
    expect(manifest).toContain(
      '<uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />',
    );
  });

  test('entries land where Android reads them', () => {
    const application = applied.indexOf('<application');
    const close = applied.indexOf('</application>');
    const at = (text: string) => applied.indexOf(text);
    expect(at('android.permission.READ_CONTACTS')).toBeLessThan(application);
    expect(at('<queries>')).toBeLessThan(application);
    expect(at('<queries>')).toBeGreaterThan(0);
    expect(at('androidx.core.content.FileProvider')).toBeGreaterThan(
      application,
    );
    expect(at('androidx.core.content.FileProvider')).toBeLessThan(close);
    expect(applied).toContain(
      '<service android:name="app.SyncJob" android:permission="android.permission.BIND_JOB_SERVICE" android:exported="false" />',
    );
    expect(applied).toContain(
      '<uses-feature android:name="android.hardware.location.gps" android:required="false" />',
    );
  });

  test('what the manifest already has is not repeated', () => {
    expect(applied.split('android.permission.INTERNET"').length).toBe(2);
    expect(
      applied.split('android.permission.ACCESS_NETWORK_STATE"').length,
    ).toBe(2);
    expect(applyAndroidManifestRequirements(applied, needs)).toBe(applied);
  });
});

describe('androidServices', () => {
  test('a phone with everything provides every listed service', () => {
    const map = androidServices({
      form: 'phone',
      app: untouched,
      features: everything,
      jobs,
      keyTarget,
      preview: true,
    });
    expect(Object.keys(map).sort()).toEqual([...ANDROID_SERVICES].sort());
  });

  test('services without device evidence are offered only as a preview', () => {
    const map = androidServices({
      form: 'phone',
      app: untouched,
      features: everything,
      jobs,
      keyTarget,
    });
    expect(Object.keys(map).sort()).toEqual(
      ANDROID_SERVICES.filter(
        (name) => !ANDROID_PREVIEW_SERVICES.includes(name),
      ).sort(),
    );
  });

  test('a TV also holds back what was verified on a phone only', () => {
    const offered = (form: 'phone' | 'tv') =>
      Object.keys(
        androidServices({
          form,
          app: untouched,
          features: everything,
          jobs,
          keyTarget,
        }),
      );
    for (const name of ANDROID_TV_PREVIEW_SERVICES) {
      expect(ANDROID_PREVIEW_SERVICES).not.toContain(name);
      expect(offered('phone')).toContain(name);
      expect(offered('tv')).not.toContain(name);
    }
    expect(offered('tv')).toEqual(
      expect.arrayContaining(['download', 'mediaCapabilities']),
    );
  });

  test('a TV never gets the phone-only services', () => {
    const map = androidServices({
      form: 'tv',
      app: untouched,
      features: everything,
      jobs,
      keyTarget,
      preview: true,
    });
    const absent = ANDROID_SERVICES.filter((name) => !(name in map));
    expect(absent.sort()).toEqual([
      'appReview',
      'biometrics',
      'calendar',
      'contacts',
      'fullscreen',
      'haptics',
      'maps',
      'notifications',
      'orientation',
      'systemBars',
      'systemGestures',
    ]);
    expect(absent.sort()).toEqual(
      androidManifestRequirements(ANDROID_SERVICES, 'tv').unavailable.sort(),
    );
  });

  test('what the device or manifest lacks is absent, not stubbed', () => {
    const phone = androidServices({
      form: 'phone',
      app: untouched,
      features: nothing,
      preview: true,
    });
    expect(Object.keys(phone).sort()).toEqual([
      'audio',
      'clipboard',
      'colorScheme',
      'deviceInfo',
      'display',
      'fileSystem',
      'fullscreen',
      'keepAwake',
      'lifecycle',
      'links',
      'locale',
      'mediaCapabilities',
      'mediaSession',
      'memory',
      // Before Android 13 notifications need no declared permission.
      'notifications',
      'orientation',
      'preferences',
      'secureStorage',
      'settings',
      'softKeyboard',
      'speech',
      'systemBars',
    ]);
    const tv = androidServices({
      form: 'tv',
      app: untouched,
      features: nothing,
      preview: true,
    });
    expect('fullscreen' in tv).toBe(false);
    expect('battery' in tv).toBe(false);
    // Hardware alone is not enough: the manifest must declare the permission.
    const undeclared = androidServices({
      form: 'phone',
      app: untouched,
      features: { ...everything, permissions: [] },
    });
    for (const name of [
      'request',
      'connectivity',
      'geolocation',
      'contacts',
      'calendar',
      'haptics',
      'biometrics',
      'notifications',
    ])
      expect(name in undeclared, name).toBe(false);
  });

  test('installing constructs nothing and reads no platform class', () => {
    const touched: string[] = [];
    const trap = (root: string): object =>
      new Proxy(
        {},
        {
          get(_target, name) {
            touched.push(`${root}.${String(name)}`);
            return undefined;
          },
        },
      );
    for (const root of ['android', 'java', 'javax', 'androidx', 'org', 'com'])
      vi.stubGlobal(root, trap(root));
    const map = androidServices({
      form: 'tv',
      app: untouched,
      features: everything,
      jobs,
      keyTarget,
    });
    installServices(map);
    expect(touched).toEqual([]);
    expect(serviceAvailable('connectivity')).toBe('available');
    expect(serviceAvailable('orientation')).toBe('unavailable');
    expect(installedServices()).toContain('mediaSession');
    // Every provider but the key target is a function not yet called.
    for (const [name, provider] of Object.entries(map))
      if (name !== 'keyEvents') expect(typeof provider, name).toBe('function');
  });

  test('ports the SDK reads synchronously are there without a load', () => {
    installServices(
      androidServices({
        form: 'phone',
        app: untouched,
        features: everything,
        keyTarget,
        preview: true,
      }),
    );
    // The port objects exist at once; they touch the device when called.
    for (const name of [
      'memory',
      'connectivity',
      'locale',
      'systemBars',
      'softKeyboard',
    ] as const)
      expect(peekService(name), name).toBeTypeOf('object');
    expect(peekService('keyEvents')?.target()).toBe(keyTarget);
    // An asynchronous provider is not there yet: it is loading.
    expect(peekService('clipboard')).toBeUndefined();
  });

  test("a TV shortcut fires on the host's key bridge, and not after dispose", () => {
    // The Android TV host passes its bridge as the key target; its key
    // handler raises the remote's DPAD_DOWN there as ArrowDown.
    const bridge = new KeyBridge();
    installServices(
      androidServices({
        form: 'tv',
        app: untouched,
        features: everything,
        keyTarget: bridge as unknown as EventTarget,
        preview: true,
      }),
    );
    const seen: string[] = [];
    const shortcuts = createShortcuts([
      { combo: 'ArrowDown', handler: () => (seen.push('down'), true) },
    ]);
    expect(bridge.tap('ArrowDown')).toBe(false);
    shortcuts.dispose();
    bridge.tap('ArrowDown');
    expect(seen).toEqual(['down']);
  });
});

describe('haptics', () => {
  // HapticFeedbackConstants values.
  const constants = {
    LONG_PRESS: 0,
    VIRTUAL_KEY: 1,
    KEYBOARD_TAP: 3,
    CLOCK_TICK: 4,
    CONFIRM: 16,
    REJECT: 17,
  };

  function device(sdk: number) {
    const performed: number[] = [];
    vi.stubGlobal('android', {
      view: { HapticFeedbackConstants: constants },
      os: { Build: { VERSION: { SDK_INT: sdk } } },
    });
    const view = { performHapticFeedback: (id: number) => performed.push(id) };
    const app = {
      foregroundActivity: { getWindow: () => ({ getDecorView: () => view }) },
    } as unknown as AndroidApp;
    return { port: haptics(app), performed };
  }

  test('a selection ticks and an outcome confirms or rejects', async () => {
    const { port, performed } = device(36);
    await port.selection!();
    await port.notification!('success');
    await port.notification!('warning');
    await port.notification!('error');
    expect(performed).toEqual([
      constants.CLOCK_TICK,
      constants.CONFIRM,
      constants.LONG_PRESS,
      constants.REJECT,
    ]);
  });

  test('before API 30 an outcome is a medium or heavy impact', async () => {
    const { port, performed } = device(29);
    await port.notification!('success');
    await port.notification!('warning');
    await port.notification!('error');
    expect(performed).toEqual([
      constants.VIRTUAL_KEY,
      constants.LONG_PRESS,
      constants.LONG_PRESS,
    ]);
  });
});

describe('confinePath', () => {
  const files = '/data/user/0/app/files';
  const cache = '/data/user/0/app/cache';
  const roots = [files, cache];
  const confine = (path: string) => confinePath(path, roots, files);

  test('relative paths start at the documents directory', () => {
    expect(confine('notes/a.txt')).toBe(files + '/notes/a.txt');
    expect(confine('./a//b/./c')).toBe(files + '/a/b/c');
    expect(confine('a/../b')).toBe(files + '/b');
  });

  test('absolute paths and file addresses inside a root are kept', () => {
    expect(confine(cache + '/x.bin')).toBe(cache + '/x.bin');
    expect(confine(files)).toBe(files);
    expect(confine('file://' + cache + '/a%20b.txt')).toBe(cache + '/a b.txt');
  });

  test.each([
    '../shared_prefs/secret.xml',
    'a/../../databases/x',
    '/data/user/0/app/files/../shared_prefs/x',
    '/data/user/0/app/filesystem/x',
    '/data/user/0/other/files/x',
    '/sdcard/Download/x',
    '/',
    '',
    'file:///etc/hosts',
    'file://' + files + '/%2e%2e/%2e%2e/x',
    'file://' + files + '/%zz',
    'a\0b',
    '../../../../../../../../etc/passwd',
  ])('refuses %j', (path) => {
    expect(() => confine(path)).toThrow('outside the app directories');
  });

  test('a path that climbs out and back in is judged where it ends', () => {
    expect(confine('../cache/x')).toBe(cache + '/x');
  });
});

/** A NativeScript application object that records its listeners. */
function fakeApp(activity: object) {
  const handlers = new Map<string, Set<(data: unknown) => void>>();
  const app = {
    context: {} as never,
    foregroundActivity: activity as never,
    on(event: string, handler: (data: never) => void) {
      if (!handlers.has(event)) handlers.set(event, new Set());
      handlers.get(event)!.add(handler as (data: unknown) => void);
    },
    off(event: string, handler: (data: never) => void) {
      handlers.get(event)?.delete(handler as (data: unknown) => void);
    },
  };
  return {
    app: app as unknown as AndroidApp,
    emit(event: string, data: unknown) {
      for (const handler of Array.from(handlers.get(event) ?? []))
        handler(data);
    },
    listening: () =>
      Array.from(handlers.values()).reduce((sum, set) => sum + set.size, 0),
  };
}

describe('activity results', () => {
  test('listeners exist only while a request is waiting', async () => {
    const codes: number[] = [];
    const activity = {
      startActivityForResult: (_intent: unknown, code: number) =>
        codes.push(code),
    };
    const { app, emit, listening } = fakeApp(activity);
    expect(listening()).toBe(0);
    const first = startForResult(app, {} as never);
    const second = startForResult(app, {} as never);
    // One set of listeners, however many requests are open.
    expect(listening()).toBe(3);
    expect(pendingResults()).toBe(2);
    emit('activityResult', { requestCode: 1, resultCode: -1, intent: null });
    expect(pendingResults()).toBe(2);
    emit('activityResult', {
      requestCode: codes[1],
      resultCode: -1,
      intent: null,
    });
    await expect(second).resolves.toMatchObject({ resultCode: -1 });
    expect(listening()).toBe(3);
    emit('activityResult', {
      requestCode: codes[0],
      resultCode: 0,
      intent: null,
    });
    await expect(first).resolves.toMatchObject({ resultCode: 0 });
    expect(listening()).toBe(0);
    expect(pendingResults()).toBe(0);
  });

  test('a request that cannot start, or loses its activity, rejects', async () => {
    const failing = fakeApp({
      startActivityForResult() {
        throw new Error('No activity found');
      },
    });
    await expect(startForResult(failing.app, {} as never)).rejects.toThrow(
      'No activity found',
    );
    expect(failing.listening()).toBe(0);

    const activity = { startActivityForResult() {} };
    const destroyed = fakeApp(activity);
    const open = startForResult(destroyed.app, {} as never);
    destroyed.emit('activityDestroyed', { activity });
    await expect(open).rejects.toThrow('destroyed');
    expect(destroyed.listening()).toBe(0);
  });
});

describe('androidPermission', () => {
  const LOCATION = PERMISSION + 'ACCESS_FINE_LOCATION';

  function device() {
    const state = {
      granted: false,
      rationale: false,
      prompts: 0,
      answer: (): void => {},
    };
    const flags = new Map<string, boolean>();
    const preferences = {
      getBoolean: (key: string, fallback: boolean) =>
        flags.get(key) ?? fallback,
      edit: () => {
        const editor = {
          putBoolean(key: string, value: boolean) {
            flags.set(key, value);
            return editor;
          },
          apply() {},
        };
        return editor;
      },
    };
    const fake = fakeApp({
      shouldShowRequestPermissionRationale: () => state.rationale,
      requestPermissions(_names: unknown, requestCode: number) {
        state.prompts++;
        state.answer();
        queueMicrotask(() =>
          fake.emit('activityRequestPermissions', { requestCode }),
        );
      },
    });
    Object.assign(fake.app, {
      context: {
        getPackageName: () => 'app',
        getPackageManager: () => ({
          getPackageInfo: () => ({ requestedPermissions: [LOCATION] }),
        }),
        checkSelfPermission: () => (state.granted ? 0 : -1),
        getSharedPreferences: () => preferences,
      },
    });
    vi.stubGlobal('android', {
      content: { pm: { PackageManager: { GET_PERMISSIONS: 4096 } } },
    });
    vi.stubGlobal('java', { lang: { String } });
    // The runtime's Java array constructor.
    (Array as unknown as { create: unknown }).create = (
      _type: unknown,
      length: number,
    ) => new Array(length);
    return { ...fake, state };
  }

  test('reports prompt, granted and denied without prompting', async () => {
    const { app, state } = device();
    const port = androidPermission(app, [LOCATION]);
    expect(await port.query()).toBe('prompt');
    state.granted = true;
    expect(await port.query()).toBe('granted');
    expect(state.prompts).toBe(0);
    expect(await port.request()).toBe('granted');
    expect(state.prompts).toBe(0);
  });

  test('a refusal can be asked again until the system stops asking', async () => {
    const { app, state, listening } = device();
    const port = androidPermission(app, [LOCATION]);
    // Refused once: Android would explain, so it can still be asked for.
    state.answer = () => {
      state.rationale = true;
    };
    expect(await port.request()).toBe('prompt');
    expect(state.prompts).toBe(1);
    // Refused again: no further prompt will be shown.
    state.answer = () => {
      state.rationale = false;
    };
    expect(await port.request()).toBe('denied');
    expect(state.prompts).toBe(2);
    expect(await port.request()).toBe('denied');
    expect(state.prompts).toBe(2);
    expect(listening()).toBe(0);
  });

  test('concurrent requests share one prompt', async () => {
    const { app, state } = device();
    const port = androidPermission(app, [LOCATION]);
    state.answer = () => {
      state.granted = true;
    };
    expect(await Promise.all([port.request(), port.request()])).toEqual([
      'granted',
      'granted',
    ]);
    expect(state.prompts).toBe(1);
  });

  test('a permission the manifest does not declare is unavailable', async () => {
    const { app, state } = device();
    const port = androidPermission(app, [PERMISSION + 'READ_CONTACTS']);
    expect(await port.query()).toBe('unavailable');
    expect(await port.request()).toBe('unavailable');
    expect(state.prompts).toBe(0);
  });
});

describe('system bars', () => {
  const STATUS = 1;
  const NAVIGATION = 2;
  const SWIPE = 2;

  /** A window whose bars are plain state, read the way the provider reads. */
  function device(sdk: number) {
    const state = {
      lightStatus: false,
      lightNavigation: false,
      hidden: new Set<number>(),
      /** The bars the window's insets report hidden, once `settle` ran. */
      reported: new Set<number>(),
      settle() {
        state.reported = new Set(state.hidden);
      },
      behavior: 0,
      statusColor: 0,
      navigationColor: 0,
      contrast: true,
      /** Every show and hide the controller was asked for, in order. */
      calls: [] as string[],
    };
    const controller = {
      isAppearanceLightStatusBars: () => state.lightStatus,
      setAppearanceLightStatusBars: (light: boolean) =>
        (state.lightStatus = light),
      isAppearanceLightNavigationBars: () => state.lightNavigation,
      setAppearanceLightNavigationBars: (light: boolean) =>
        (state.lightNavigation = light),
      setSystemBarsBehavior: (behavior: number) => (state.behavior = behavior),
      hide: (type: number) => {
        state.calls.push(`hide ${type}`);
        state.hidden.add(type);
      },
      show: (type: number) => {
        state.calls.push(`show ${type}`);
        state.hidden.delete(type);
      },
    };
    // Window.setNavigationBarContrastEnforced arrived with Android 10.
    const since29 = <T>(fn: T): T | undefined => (sdk >= 29 ? fn : undefined);
    const window = {
      getDecorView: () => ({}),
      getStatusBarColor: () => state.statusColor,
      setStatusBarColor: (color: number) => (state.statusColor = color),
      getNavigationBarColor: () => state.navigationColor,
      setNavigationBarColor: (color: number) => (state.navigationColor = color),
      isNavigationBarContrastEnforced: since29(() => state.contrast),
      setNavigationBarContrastEnforced: since29(
        (on: boolean) => (state.contrast = on),
      ),
    };
    vi.stubGlobal('android', { os: { Build: { VERSION: { SDK_INT: sdk } } } });
    vi.stubGlobal('androidx', {
      core: {
        view: {
          WindowCompat: { getInsetsController: () => controller },
          WindowInsetsCompat: {
            Type: {
              statusBars: () => STATUS,
              navigationBars: () => NAVIGATION,
            },
          },
          WindowInsetsControllerCompat: {
            BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE: SWIPE,
          },
          ViewCompat: {
            // As on a device: the insets follow a show or a hide later.
            getRootWindowInsets: () => ({
              isVisible: (type: number) => !state.reported.has(type),
            }),
          },
        },
      },
    });
    const { app } = fakeApp({ getWindow: () => window });
    return { state, port: systemBars(app) };
  }

  test("content names the glyphs: 'dark' is Android's light-bar appearance", () => {
    const { state, port } = device(36);
    const restore = port.apply({
      statusBar: { content: 'dark' },
      navigationBar: { content: 'light' },
    });
    expect([state.lightStatus, state.lightNavigation]).toEqual([true, false]);
    restore();
    expect([state.lightStatus, state.lightNavigation]).toEqual([false, false]);
    state.lightNavigation = true;
    const again = port.apply({ navigationBar: { content: 'light' } });
    expect([state.lightStatus, state.lightNavigation]).toEqual([false, false]);
    again();
    expect(state.lightNavigation).toBe(true);
  });

  test('a bar is hidden, comes back on a swipe, and is restored', () => {
    const { state, port } = device(36);
    const restore = port.apply({ navigationBar: { hidden: true } });
    expect(Array.from(state.hidden)).toEqual([NAVIGATION]);
    expect(state.behavior).toBe(SWIPE);
    restore();
    expect(state.hidden.size).toBe(0);
    // A bar that was hidden before stays hidden once a "shown" is withdrawn.
    state.hidden.add(STATUS);
    state.settle();
    const shown = port.apply({ statusBar: { hidden: false } });
    expect(state.hidden.size).toBe(0);
    shown();
    expect(Array.from(state.hidden)).toEqual([STATUS]);
  });

  test('one style replacing another restores the bar, not the old style', () => {
    const { state, port } = device(36);
    // As the SDK does when the set of styles changes: undo, then apply, in
    // one turn, before the window's insets have followed.
    const first = port.apply({ navigationBar: { hidden: true } });
    state.settle();
    first();
    const second = port.apply({ navigationBar: { hidden: true } });
    state.settle();
    second();
    expect(state.hidden.size).toBe(0);
  });

  test('a field left out leaves the bar as it is', () => {
    const { state, port } = device(36);
    state.lightStatus = true;
    state.hidden.add(NAVIGATION);
    state.settle();
    port.apply({ statusBar: { hidden: false }, navigationBar: {} })();
    port.apply({})();
    expect(state.lightStatus).toBe(true);
    expect(Array.from(state.hidden)).toEqual([NAVIGATION]);
    expect(state.behavior).toBe(0);
  });

  test('a scene colour becomes the bar colour below Android 15 only', () => {
    const before = device(34);
    const restore = before.port.apply({
      statusBar: { color: 0x112233ff },
      navigationBar: { color: 0x44556680 },
    });
    // 0xRRGGBBAA in, Android's signed ARGB out.
    expect(before.state.statusColor).toBe(0xff112233 | 0);
    expect(before.state.navigationColor).toBe(0x80445566 | 0);
    restore();
    expect(before.state.statusColor).toBe(0);
    expect(before.state.navigationColor).toBe(0);
    // Edge to edge: the bars are transparent and the scene shows behind them.
    const after = device(35);
    after.port.apply({ statusBar: { color: 0x112233ff } });
    expect(after.state.statusColor).toBe(0);
  });

  test('scrim: false turns the navigation bar scrim off from Android 10, and is restored', () => {
    const scrim = 0xe6ffffff | 0;
    const phone = device(34);
    phone.state.navigationColor = scrim;
    const restore = phone.port.apply({ navigationBar: { scrim: false } });
    expect(phone.state.contrast).toBe(false);
    // Below Android 15 the window may paint the scrim as the bar's colour.
    expect(phone.state.navigationColor).toBe(0);
    restore();
    expect([phone.state.contrast, phone.state.navigationColor]).toEqual([
      true,
      scrim,
    ]);
    // A colour asked for is the bar's, scrim or not.
    phone.port.apply({ navigationBar: { scrim: false, color: 0x101820ff } });
    expect(phone.state.navigationColor).toBe(0xff101820 | 0);
    // The status bar has no scrim to remove.
    const status = device(36);
    status.port.apply({ statusBar: { scrim: false } });
    expect(status.state.contrast).toBe(true);
    // From Android 15 the colour is not the app's; the contrast still is.
    const edge = device(35);
    edge.state.navigationColor = scrim;
    const undo = edge.port.apply({ navigationBar: { scrim: false } });
    expect([edge.state.contrast, edge.state.navigationColor]).toEqual([
      false,
      scrim,
    ]);
    undo();
    expect(edge.state.contrast).toBe(true);
    // Before Android 10 there is no contrast to enforce: the colour only.
    const old = device(28);
    old.state.navigationColor = scrim;
    old.port.apply({ navigationBar: { scrim: false } });
    expect(old.state.navigationColor).toBe(0);
  });

  test('a bar both styles hide is not shown while one replaces the other', () => {
    const { state, port } = device(36);
    installServices({ systemBars: port });
    const player = applySystemBarStyle({ statusBar: { hidden: true } });
    state.settle();
    const swap = applySystemBarStyle({
      statusBar: { hidden: true },
      navigationBar: { hidden: true },
    });
    state.settle();
    expect(state.calls).toEqual([`hide ${STATUS}`, `hide ${NAVIGATION}`]);
    swap();
    state.settle();
    expect(state.calls.slice(2)).toEqual([`show ${NAVIGATION}`]);
    player();
    expect(state.calls.slice(3)).toEqual([`show ${STATUS}`]);
    expect(state.hidden.size).toBe(0);
  });

  describe('fullscreen', () => {
    test('is a bar style: leaving it keeps a bar another style hides', async () => {
      const { state, port } = device(36);
      installServices({ systemBars: port });
      const screen = fullscreen();
      const player = applySystemBarStyle({ statusBar: { hidden: true } });
      state.settle();
      await screen.enter();
      state.settle();
      expect(Array.from(state.hidden).sort()).toEqual([STATUS, NAVIGATION]);
      // Entering twice is one style, so one exit leaves it.
      await screen.enter();
      const entered = state.calls.length;
      await screen.exit();
      state.settle();
      // The navigation bar comes back; the status bar is never shown.
      expect(state.calls.slice(entered)).toEqual([`show ${NAVIGATION}`]);
      expect(Array.from(state.hidden)).toEqual([STATUS]);
      // Leaving again withdraws nothing more.
      await screen.exit();
      expect(Array.from(state.hidden)).toEqual([STATUS]);
      player();
      expect(state.hidden.size).toBe(0);
      expect(
        state.calls.filter((call) => call === `show ${STATUS}`),
      ).toHaveLength(1);
    });

    test('without a bars service it does nothing', async () => {
      resetServices();
      const screen = fullscreen();
      await screen.enter();
      await screen.exit();
      expect(serviceAvailable('systemBars')).toBe('unavailable');
    });
  });
});

describe('system gestures', () => {
  function device(sdk: number, density: number) {
    const excluded: number[][][] = [];
    vi.stubGlobal('android', {
      os: { Build: { VERSION: { SDK_INT: sdk } } },
      graphics: {
        Rect: class {
          constructor(
            readonly left: number,
            readonly top: number,
            readonly right: number,
            readonly bottom: number,
          ) {}
        },
      },
    });
    vi.stubGlobal('java', {
      util: {
        ArrayList: class<T> extends Array<T> {
          add(value: T) {
            this.push(value);
            return true;
          }
        },
      },
    });
    const decor = {
      getResources: () => ({ getDisplayMetrics: () => ({ density }) }),
      setSystemGestureExclusionRects: (
        rects: { left: number; top: number; right: number; bottom: number }[],
      ) =>
        excluded.push(
          rects.map(({ left, top, right, bottom }) => [
            left,
            top,
            right,
            bottom,
          ]),
        ),
    };
    const { app } = fakeApp({
      getWindow: () => ({ getDecorView: () => decor }),
    });
    return { excluded, port: systemGestures(app) };
  }

  test("scene rects become the decor view's pixels", () => {
    const { excluded, port } = device(36, 2.75);
    port.exclude([{ x: 0, y: 400, width: 300, height: 200 }]);
    expect(excluded).toEqual([[[0, 1100, 825, 1650]]]);
    port.exclude([]);
    expect(excluded.at(-1)).toEqual([]);
  });

  test('does nothing before Android 10', () => {
    const { excluded, port } = device(28, 2);
    port.exclude([{ x: 0, y: 0, width: 10, height: 10 }]);
    expect(excluded).toEqual([]);
  });
});

describe('soft keyboard', () => {
  test('hides the input method and clears the focused view, so its blur fires', () => {
    const IME = 8;
    const calls: string[] = [];
    const decor = {};
    const window = { getDecorView: () => decor };
    vi.stubGlobal('androidx', {
      core: {
        view: {
          WindowCompat: {
            getInsetsController: (w: object, view: object) => {
              expect([w, view]).toEqual([window, decor]);
              return { hide: (type: number) => calls.push(`hide ${type}`) };
            },
          },
          WindowInsetsCompat: { Type: { ime: () => IME } },
        },
      },
    });
    const focused = { clearFocus: () => calls.push('clearFocus') };
    let current: object | null = focused;
    const { app } = fakeApp({
      getWindow: () => window,
      getCurrentFocus: () => current,
    });
    const port = softKeyboard(app);
    port.dismiss();
    expect(calls).toEqual([`hide ${IME}`, 'clearFocus']);
    // Nothing focused: the input method is still asked to hide.
    current = null;
    port.dismiss();
    expect(calls).toEqual([`hide ${IME}`, 'clearFocus', `hide ${IME}`]);
  });
});

describe('setSystemBars (deprecated)', () => {
  test('goes through the systemBars service, with its own booleans', async () => {
    const { setSystemBars } = await import('../hosts/android/system.mjs');
    const applied: unknown[] = [];
    installServices({
      systemBars: {
        apply(style) {
          applied.push(style);
          return () => applied.push('restored');
        },
      },
    });
    // Here `true` is light glyphs, and a field left out is its default.
    const restore = setSystemBars({
      lightStatusIcons: true,
      navigationVisible: false,
    });
    expect(applied).toEqual([
      {
        statusBar: { content: 'light', hidden: false },
        navigationBar: { content: 'dark', hidden: true },
      },
    ]);
    restore();
    expect(applied.at(-1)).toBe('restored');
  });
});

describe('lightBarGlyphs', () => {
  const NIGHT_YES = 0x20;
  const NIGHT_NO = 0x10;
  const resources = (uiMode: number) => ({
    getConfiguration: () => ({ uiMode }),
  });

  test("NativeScript's question is answered with the app's glyphs", async () => {
    const { lightBarGlyphs } = await import('../hosts/android/bar-glyphs.mjs');
    vi.stubGlobal('android', {
      content: {
        res: {
          Configuration: {
            UI_MODE_NIGHT_MASK: 0x30,
            UI_MODE_NIGHT_YES: NIGHT_YES,
          },
        },
      },
    });
    installServices({ systemBars: { apply: () => () => {} } });
    // Nothing asked: each bar follows the system, as without a handler.
    expect(lightBarGlyphs('status', resources(NIGHT_YES))).toBe(true);
    expect(lightBarGlyphs('navigation', resources(NIGHT_NO))).toBe(false);
    // Asked: the app's glyphs, whatever the system's mode is.
    const restore = applySystemBarStyle({ statusBar: { content: 'dark' } });
    expect(lightBarGlyphs('status', resources(NIGHT_YES))).toBe(false);
    expect(lightBarGlyphs('navigation', resources(NIGHT_YES))).toBe(true);
    const second = applySystemBarStyle({ navigationBar: { content: 'light' } });
    expect(lightBarGlyphs('navigation', resources(NIGHT_NO))).toBe(true);
    restore();
    second();
    expect(lightBarGlyphs('status', resources(NIGHT_YES))).toBe(true);
  });
});
