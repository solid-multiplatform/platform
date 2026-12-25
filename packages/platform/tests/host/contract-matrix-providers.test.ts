/**
 * The SDK services group of docs/features.json, checked against the code.
 * Each host's launcher runs here as it does on its target, with the device
 * (NativeScript, the Roku firmware, the desktop runtime) replaced by fakes,
 * and what it installs decides which statuses a cell may have:
 *
 * - installed by the launcher: `tested`, `device` or `preview`;
 * - installed only through an opt-in the launcher does not pass (a preview
 *   flag, a worker, a manifest entry, a package the app adds): `preview`,
 *   or `tested`/`device` with evidence, and the cell's note names the opt-in;
 * - never installed: `unavailable` or `in-progress`.
 *
 * Whether a `tested` cell rests on a check that can fail is
 * `node scripts/feature-matrix.mjs --check`'s part.
 *
 * A launcher that starts importing another module that exists only on its
 * device needs a `vi.mock` for it below.
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import {
  expand,
  load,
  serviceOf,
  servicesGroup,
} from '../../../../scripts/feature-matrix.mjs';
import { videoEngine } from '../../cli/app-entry.mjs';
import { runAndroid } from '../../hosts/android/index.mjs';
import { runAndroidTV } from '../../hosts/android-tv/index.mjs';
import { runAppleTV } from '../../hosts/apple-tv/index.mjs';
import { runIOS } from '../../hosts/ios/index.mjs';
import {
  appleJobs,
  messagingPort,
} from '../../hosts/nativescript/apple-providers.mjs';
import { rokuServices } from '../../hosts/roku/services.js';
import { webHost } from '../../src/hosts/web.js';
import { webAppServices } from '../../src/hosts/web-services/index.js';
import { installedServices } from '../../src/sdk/registry.js';
import { desktopServices } from '../../../host-desktop/src/services/manifest.js';
import type { AndroidFeatures } from '../../hosts/nativescript/providers/android/manifest.js';

// Under jsdom, `new URL('../', import.meta.url)` is not a URL Node's
// `fileURLToPath` takes: the modules that compute their root that way at
// load, and that this test needs nothing else of, are replaced.
vi.mock('../../../../scripts/ci-runs.mjs', () => ({
  pullRequestRuns: () => new Map(),
}));
vi.mock('../../cli/files.mjs', () => ({}));

// ---- the devices, faked ----

const device = vi.hoisted(() => ({
  application: {
    android: {},
    ios: { addDelegateHandler() {}, on() {}, window: {} },
    on() {},
    off() {},
  },
  rokuManifest: {} as Record<string, string>,
}));

// Both resolve to one stub (vitest.config.ts), so they share one mock.
vi.mock('@nativescript/core', () => ({
  Application: device.application,
  Utils: { android: { setDarkModeHandler() {} } },
  GridLayout: class {},
  Canvas: {},
}));
vi.mock('@roku-sdk/rsg-ts/runtime', () => ({
  getAppInfo: () => ({
    getManifestValue: (key: string) => device.rokuManifest[key] ?? '',
  }),
  getDeviceInfo: () => undefined,
  getRegistry: () => Promise.reject(new Error('no registry in this test')),
}));
// The NativeScript boot: binds the host to a fake scene with a real key
// bridge, reads what it installed, and takes it down again.
vi.mock('../../hosts/nativescript/boot.mjs', async () => {
  const { KeyBridge } =
    await import('../../src/hosts/nativescript/KeyBridge.js');
  const registry = await import('../../src/sdk/registry.js');
  return {
    runNativeApp(
      _target: string,
      _loadApp: unknown,
      bindDevice: (...args: unknown[]) => (() => void) | { dispose(): void },
    ) {
      const platform = { Config: { rendererOptions: {} } };
      const bound = bindDevice({}, new KeyBridge(), platform, { ios: {} });
      const services = registry.installedServices();
      if (typeof bound === 'function') bound();
      else bound.dispose();
      return services;
    },
  };
});
vi.mock('../../hosts/nativescript/viewport.mjs', () => ({
  bindMobileViewport: () => ({ dispose() {}, refresh() {} }),
  observeSafeArea: () => () => {},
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
vi.mock('../../hosts/apple/platform.ts', () => ({
  bindAppleCanvas: () => () => {},
}));
vi.mock('../../hosts/nativescript/providers/apple/accessibility.ts', () => ({
  bindAppleTextPreferences: () => () => {},
}));
vi.mock('../../hosts/nativescript/providers/android/text-scale.ts', () => ({
  bindAndroidTextScale: () => () => {},
}));
vi.mock('../../hosts/android-tv/input.android.ts', () => ({
  bindAndroidInput: () => () => {},
}));
vi.mock('../../hosts/ios/system-bars.mjs', () => ({
  createPhoneRoot: () => ({}),
  phoneSystemBars: () => ({ apply: () => () => {} }),
}));
vi.mock('../../hosts/ios/back.mjs', () => ({
  bindIOSEdgeBack: () => () => {},
}));
vi.mock('../../hosts/ios/keys.ts', () => ({
  bindIOSKeys: () => () => {},
}));
vi.mock('@solid-multiplatform/platform/nativescript', () => ({
  bindRemote: () => ({ unbind() {} }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

// ---- what each target installs ----

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../..',
);
const matrix = expand(load(), {
  exists: () => true,
  runs: () => [],
  record: () => undefined,
  read: () => '',
});
const targets: string[] = matrix.targets;

interface Installed {
  /** What the launcher installs. */
  launcher: Set<string>;
  /** Installed only through an opt-in: the words a cell's note must hold. */
  optIns: Map<string, string>;
}

const installed = new Map<string, Installed>();
const record = (
  target: string,
  launcher: Iterable<string>,
  optIns: Record<string, Iterable<string>> = {},
) => {
  const base = new Set(launcher);
  const extra = new Map<string, string>();
  // The first opt-in that installs a service is the one its note names.
  for (const [words, names] of Object.entries(optIns))
    for (const name of names)
      if (!base.has(name) && !extra.has(name)) extra.set(name, words);
  // The CLI's generated entry installs the playback engine for an app that
  // depends on the video package.
  if (videoEngine(target) !== '' && !base.has('videoPlayer'))
    extra.set('videoPlayer', '`platform add video`');
  installed.set(target, { launcher: base, optIns: extra });
};

const everything: AndroidFeatures = {
  sdk: 36,
  permissions: [
    'ACCESS_NETWORK_STATE',
    'VIBRATE',
    'POST_NOTIFICATIONS',
    'USE_BIOMETRIC',
    'ACCESS_FINE_LOCATION',
    'READ_CONTACTS',
    'READ_CALENDAR',
  ].map((name) => 'android.permission.' + name),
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

/**
 * The same device with a generated app's manifest: the template declares
 * no service's permission, package query or file provider. Those are written
 * for the services the app lists in `services` of solid-platform.config.json
 * (cli/android-manifest.mjs), and without a query Android 11 and later hide
 * the apps that answer an intent. The Play review library is the app's to add.
 */
const androidTemplates = [
  'packages/platform/hosts/android/AndroidManifest.xml',
  'packages/platform/examples/android-tv/App_Resources/Android/src/main/AndroidManifest.xml',
];
const generated: AndroidFeatures = {
  ...everything,
  permissions: ['INTERNET', 'ACCESS_NETWORK_STATE'].map(
    (name) => 'android.permission.' + name,
  ),
  camera: false,
  share: false,
  browser: false,
  maps: false,
  documents: false,
  playReview: false,
};

/**
 * Starts a browser host as the CLI's generated entry does, in a browser that
 * has the APIs the host checks for: a phone's Chromium for `web` (the
 * Vibration API on a touch screen), and the Screen Wake Lock API everywhere.
 * The cells' notes name what a browser without them lacks.
 */
function web(target: 'web' | 'tizen' | 'webos' | 'vizio' | 'ps4') {
  const apis = {
    wakeLock: { request: () => Promise.reject(new Error('not used')) },
    vibrate: () => true,
  };
  for (const [name, value] of Object.entries(apis))
    Object.defineProperty(navigator, name, { configurable: true, value });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(pointer: coarse)',
    addEventListener() {},
    removeEventListener() {},
  }));
  const element = document.body.appendChild(document.createElement('div'));
  let seen: string[] = [];
  const stop = webHost({
    target,
    namespace: 'app',
    root: element,
    // A TV's stage binding needs a real window: not under test here.
    viewport: () => ({ dispose() {} }),
  }).launch(() => {
    seen = installedServices();
    return () => {};
  });
  stop();
  element.remove();
  for (const name of Object.keys(apis))
    delete (navigator as unknown as Record<string, unknown>)[name];
  vi.unstubAllGlobals();
  const worker = {
    pushManager: {},
    sync: { register: () => Promise.resolve() },
  } as unknown as ServiceWorkerRegistration;
  record(target, seen, {
    '`webAppServices`': Object.keys(webAppServices('app', worker)),
  });
}

beforeAll(() => {
  for (const target of ['web', 'tizen', 'webos', 'vizio', 'ps4'] as const)
    web(target);

  // Roku: a channel opts in to Instant Resume in its preset. The anchor
  // gives the map its video fields.
  const keys = { addEventListener() {}, removeEventListener() {} };
  const video = { send() {}, subscribe: () => () => {}, features() {} };
  device.rokuManifest = {};
  const roku = Object.keys(
    rokuServices('app', keys as never, undefined, undefined, video as never),
  );
  device.rokuManifest = { sdk_instant_resume: '1' };
  record('roku', roku, {
    '`instantResume`': Object.keys(
      rokuServices('app', keys as never, undefined, undefined, video as never),
    ),
  });

  // Android: a generated app's manifest, then the opt-ins: the services the
  // app lists in its config (their permissions and queries), and what the
  // launcher's `services` option passes.
  const loadApp = () => Promise.resolve({ mount: () => () => {} });
  for (const [target, run] of [
    ['android', runAndroid],
    ['android-tv', runAndroidTV],
  ] as const) {
    const start = (services: object): string[] =>
      run(loadApp, { services: { features: everything, ...services } });
    record(target, start({ features: generated }), {
      '`services`': start({}),
      '`preview: true`': start({ preview: true }),
      '`jobs`': start({ jobs: { sync: { className: 'app.Sync', id: 1 } } }),
    });
  }

  // Apple: the delegate hooks are live, as in a generated app. Push and
  // background refresh are ports the app installs itself. iOS offers
  // biometrics and location only when Info.plist has their usage
  // descriptions, which the starter plist does not: the app writes them.
  vi.stubGlobal('UIApplication', {
    sharedApplication: { delegate: { respondsToSelector: () => true } },
  });
  const starterKeys = [
    ...readFileSync(
      path.join(
        root,
        'packages/platform/examples/apple-tv/App_Resources/iOS/Info.plist',
      ),
      'utf8',
    ).matchAll(/<key>([^<]+)<\/key>/g),
  ].map(([, key]) => key);
  const startIOS = (...keys: string[]): string[] => {
    vi.stubGlobal('NSBundle', {
      mainBundle: {
        objectForInfoDictionaryKey: (key: string) =>
          starterKeys.includes(key) || keys.includes(key) ? 'declared' : null,
      },
    });
    return runIOS(loadApp);
  };
  expect(typeof messagingPort).toBe('function');
  expect(typeof appleJobs).toBe('function');
  record('ios', startIOS(), {
    '`messagingPort`': ['push'],
    '`appleJobs`': ['jobs'],
    '`NSFaceIDUsageDescription`': startIOS('NSFaceIDUsageDescription'),
    '`NSLocationWhenInUseUsageDescription`': startIOS(
      'NSLocationWhenInUseUsageDescription',
    ),
  });
  record('apple-tv', runAppleTV(loadApp));

  // Desktop: notifications, connectivity and secure storage are in the
  // runtime on Linux only (native/src/main.rs), where the test's D-Bus
  // answers that their services are there.
  for (const [target, linux] of [
    ['desktop-linux', true],
    ['desktop-windows', false],
    ['desktop-macos', false],
  ] as const) {
    const answer = { available: () => true };
    vi.stubGlobal('__solid', {
      window: {},
      ...(linux && {
        notifications: answer,
        network: answer,
        secrets: answer,
      }),
    });
    record(
      target,
      Object.keys(desktopServices({ id: 'app', keys: new EventTarget() })),
    );
    vi.unstubAllGlobals();
  }
});

// ---- the checks ----

test('every target of the matrix was started', () => {
  expect([...installed.keys()].sort()).toEqual([...targets].sort());
});

test("a generated Android app's manifest is the one modelled here", () => {
  for (const file of androidTemplates) {
    const xml = readFileSync(path.join(root, file), 'utf8');
    const permissions = [
      ...xml.matchAll(/<uses-permission\s+android:name="([^"]+)"/g),
    ].map(([, name]) => name);
    expect(
      { permissions, queries: /<queries|<provider/.test(xml) },
      `${file} changed: update \`generated\` in this test to what it declares`,
    ).toEqual({ permissions: generated.permissions, queries: false });
  }
});

test('every services cell agrees with what the hosts install', () => {
  const group = matrix.groups.find(
    (each: { title: string }) => each.title === servicesGroup,
  );
  const failures: string[] = [];
  for (const row of group.rows) {
    const service = serviceOf(row.id);
    for (const target of targets) {
      const { status, note = '' } = row.cells[target];
      const { launcher, optIns } = installed.get(target)!;
      const optIn = optIns.get(service);
      const [allowed, why] = launcher.has(service)
        ? [['tested', 'device', 'preview'], 'the launcher installs it']
        : optIn
          ? [['preview', 'tested', 'device'], 'installed only with ' + optIn]
          : [['unavailable', 'in-progress'], 'nothing installs it'];
      if (!allowed.includes(status))
        failures.push(
          `${row.id} / ${target}: the matrix says ${status}; allowed: ${allowed.join(', ')} (${why}).`,
        );
      else if (optIn && !note.includes(optIn))
        failures.push(
          `${row.id} / ${target}: ${why}, and the cell's note does not name ${optIn}.`,
        );
    }
  }
  expect(
    failures,
    'Update docs/features.json and run `node scripts/feature-matrix.mjs`.',
  ).toEqual([]);
});

/**
 * Every TypeScript source of the packages, wherever a port may be declared:
 * not tests (their ports are fakes), builds, examples or dependencies.
 */
function sources(directory: string): string[] {
  const skip = /^(\.|node_modules$|dist$|tests?$|examples$|bench$|native$)/;
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    skip.test(entry.name)
      ? []
      : entry.isDirectory()
        ? sources(path.join(directory, entry.name))
        : /\.(tsx?|mts)$/.test(entry.name)
          ? [path.join(directory, entry.name)]
          : [],
  );
}

test('the services rows are exactly the ports of ServiceProviders', () => {
  const ports = new Set<string>();
  for (const file of sources(path.join(root, 'packages')))
    for (const [, body] of readFileSync(file, 'utf8').matchAll(
      /interface ServiceProviders \{([^}]*)\}/g,
    ))
      for (const [, name] of body!.matchAll(/^\s*(?:readonly\s+)?(\w+)\??:/gm))
        ports.add(name!);
  // The scan found the declarations it must (a moved file is still read).
  for (const port of ['settings', 'keyEvents', 'videoSurface', 'videoPlayer'])
    expect(ports.has(port), `no ServiceProviders declares ${port}`).toBe(true);
  const group = matrix.groups.find(
    (each: { title: string }) => each.title === servicesGroup,
  );
  expect(
    group.rows.map((row: { id: string }) => row.id).sort(),
    'one row `service-<port>` per port; update docs/features.json and run `node scripts/feature-matrix.mjs`',
  ).toEqual([...ports].map((port) => 'service-' + port).sort());
  // A host installs nothing the SDK does not declare.
  for (const [target, { launcher, optIns }] of installed)
    for (const name of [...launcher, ...optIns.keys()])
      expect(ports.has(name), `${target} installs ${name}`).toBe(true);
});
