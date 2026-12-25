import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  installServices,
  loadService,
  peekService,
  serviceAvailable,
  type ProviderMap,
} from '../src/sdk/services.js';
import {
  appleServices,
  phoneOnlyServices,
} from '../hosts/nativescript/providers/apple/manifest.js';
import { haptics } from '../hosts/nativescript/providers/apple/haptics.js';
import { confine } from '../hosts/nativescript/providers/apple/paths.js';
import { appleInfoPlistRequirements } from '../hosts/nativescript/providers/apple/plist.mjs';
import { bindMediaKeys } from '../src/sdk/media.js';
import { createShortcuts } from '../src/sdk/shortcuts.js';
import { KeyBridge } from '../src/hosts/nativescript/KeyBridge.js';

const lazyModules = [
  'app-review',
  'battery',
  'biometrics',
  'clipboard',
  'connectivity',
  'device-info',
  'haptics',
  'keep-awake',
  'lifecycle',
  'notifications',
  'open-external',
  'orientation',
  'secure-storage',
  'settings',
  'share',
];
const imported: string[] = [];
for (const name of lazyModules)
  vi.doMock(
    `../hosts/nativescript/providers/apple/${name}.js`,
    async (original) => {
      imported.push(name);
      return original();
    },
  );

// The unit project shares one registry between test files: remove only this
// file's layer.
let remove: (() => void) | undefined;
const install = (map: ProviderMap) => {
  remove = installServices(map);
};
afterEach(() => {
  remove?.();
  remove = undefined;
  imported.length = 0;
  vi.unstubAllGlobals();
});

describe('Apple service manifest', () => {
  it('installs every phone service without importing or constructing one', () => {
    // No native class exists here: constructing anything would throw. The
    // stand-in for the host's Info.plist reader declares every key.
    const map = appleServices({ form: 'phone', declares: () => true });
    install(map);
    expect(Object.keys(map).sort()).toEqual([
      'appReview',
      'battery',
      'biometrics',
      'clipboard',
      'colorScheme',
      'connectivity',
      'deviceInfo',
      'fileSystem',
      'geolocation',
      'haptics',
      'keepAwake',
      'lifecycle',
      'locale',
      'mediaSession',
      'memory',
      'notifications',
      'openExternal',
      'preferences',
      'secureStorage',
      'settings',
      'share',
      'speech',
    ]);
    expect(imported).toEqual([]);
  });

  it('leaves the services tvOS cannot provide out of the TV map', () => {
    const tv = appleServices({ form: 'tv', declares: () => true });
    const hook = { allow() {} };
    const phone = appleServices({
      form: 'phone',
      orientation: hook,
      declares: () => true,
    });
    expect('orientation' in appleServices({ form: 'phone' })).toBe(false);
    expect(
      'orientation' in appleServices({ form: 'tv', orientation: hook }),
    ).toBe(false);
    for (const name of phoneOnlyServices) {
      expect(name in tv).toBe(false);
      expect(name in phone).toBe(true);
    }
    expect(Object.keys(phone).length - Object.keys(tv).length).toBe(
      phoneOnlyServices.length,
    );
    install(tv);
    expect(serviceAvailable('settings')).toBe('available');
    expect(serviceAvailable('secureStorage')).toBe('available');
  });

  it('imports a lazy provider on first use, and only that one', async () => {
    const values = new Map<string, string>();
    vi.stubGlobal('NSUserDefaults', {
      standardUserDefaults: {
        stringForKey: (key: string) => values.get(key) ?? null,
        setObjectForKey: (value: string, key: string) => values.set(key, value),
        removeObjectForKey: (key: string) => values.delete(key),
      },
    });
    install(appleServices({ form: 'tv', namespace: 'app' }));
    expect(peekService('settings')).toBeUndefined();
    const settings = await loadService('settings');
    expect(imported).toEqual(['settings']);
    await settings.set('theme', 'dark');
    expect(values.get('app:theme')).toBe('dark');
    expect(await settings.get('theme')).toBe('dark');
    await settings.remove('theme');
    expect(await settings.get('theme')).toBeNull();
  });

  it('gives synchronous SDK functions their port at once', () => {
    vi.stubGlobal('NSLocale', {
      preferredLanguages: { firstObject: 'fr-CA' },
    });
    const keyTarget = new EventTarget();
    install(appleServices({ form: 'tv', keyTarget }));
    expect(peekService('locale')?.current()).toBe('fr-CA');
    expect(peekService('keyEvents')?.target()).toBe(keyTarget);
    expect(peekService('keyEvents')?.primaryModifier?.()).toBe('meta');
    expect(imported).toEqual([]);
  });

  it('offers biometrics and location only when Info.plist declares their usage descriptions', () => {
    // Without the sentence its prompt shows, iOS lets neither ask: the
    // service would be installed and could never work. (The registry is
    // shared with the files that install the web providers, so this reads
    // the map rather than serviceAvailable.)
    const undeclared = appleServices({ form: 'phone' });
    expect('biometrics' in undeclared).toBe(false);
    expect('geolocation' in undeclared).toBe(false);

    const asked: string[] = [];
    const faceOnly = appleServices({
      form: 'phone',
      declares: (key) => {
        asked.push(key);
        return key === 'NSFaceIDUsageDescription';
      },
    });
    expect(asked.sort()).toEqual([
      'NSFaceIDUsageDescription',
      'NSLocationWhenInUseUsageDescription',
    ]);
    expect('biometrics' in faceOnly).toBe(true);
    expect('geolocation' in faceOnly).toBe(false);
    install(faceOnly);
    expect(imported).toEqual([]);

    const located = appleServices({
      form: 'phone',
      declares: (key) => key === 'NSLocationWhenInUseUsageDescription',
    });
    expect('biometrics' in located).toBe(false);
    expect('geolocation' in located).toBe(true);
    // tvOS has neither, and asks for nothing.
    const tvAsked: string[] = [];
    appleServices({ form: 'tv', declares: (key) => !!tvAsked.push(key) });
    expect(tvAsked).toEqual([]);
  });

  it('installs keyEvents only on the key target the host feeds', () => {
    // Nothing raises keys on `document` in a native host: a service there
    // would hand shortcuts and media keys a target that stays silent.
    expect('keyEvents' in appleServices({ form: 'phone' })).toBe(false);
    expect('keyEvents' in appleServices({ form: 'tv' })).toBe(false);
    // What runAppleTV and runIOS pass: their key bridge, whose events are
    // not DOM KeyboardEvents.
    const bridge = new KeyBridge();
    install(
      appleServices({
        form: 'tv',
        keyTarget: bridge as unknown as EventTarget,
      }),
    );
    const shortcut = vi.fn(() => true);
    const layer = createShortcuts([{ combo: 'ArrowUp', handler: shortcut }]);
    const played = vi.fn();
    const stopMedia = bindMediaKeys({ playpause: played });
    // A key the app handled is consumed for the remote (tap returns false),
    // so its press never reaches the system as well.
    expect(bridge.tap('ArrowUp')).toBe(false);
    expect(bridge.tap('MediaPlayPause')).toBe(false);
    expect(bridge.tap('ArrowDown')).toBe(true);
    layer.dispose();
    stopMedia();
    expect(bridge.tap('MediaPlayPause')).toBe(true);
    expect(shortcut).toHaveBeenCalledOnce();
    expect(played).toHaveBeenCalledOnce();
  });
});

describe('Apple Info.plist requirements', () => {
  it('needs nothing for the services that have no declaration', () => {
    expect(
      appleInfoPlistRequirements(
        ['settings', 'secureStorage', 'clipboard', 'keepAwake', 'links'],
        'phone',
      ),
    ).toEqual({
      usageDescriptions: [],
      infoPlistKeys: [],
      backgroundModes: [],
      unavailable: [],
    });
  });

  it('collects usage descriptions, keys and background modes', () => {
    expect(
      appleInfoPlistRequirements(
        ['push', 'links', 'geolocation', 'biometrics', 'mediaSession', 'jobs'],
        'phone',
      ),
    ).toEqual({
      usageDescriptions: [
        'NSFaceIDUsageDescription',
        'NSLocationWhenInUseUsageDescription',
      ],
      infoPlistKeys: ['BGTaskSchedulerPermittedIdentifiers'],
      // No audio mode for the media session: App Review refuses it in an
      // app that plays nothing audible in the background.
      backgroundModes: ['fetch', 'remote-notification'],
      unavailable: [],
    });
  });

  it('reports the services no Apple provider offers, and needs nothing for them', () => {
    expect(
      appleInfoPlistRequirements(
        ['calendar', 'contacts', 'sensors', 'keyEvents', 'settings'],
        'phone',
      ),
    ).toEqual({
      usageDescriptions: [],
      infoPlistKeys: [],
      backgroundModes: [],
      // keyEvents has a provider on both: an iPad's keyboard, the remote.
      unavailable: ['calendar', 'contacts', 'sensors'],
    });
  });

  it('lists in the table every service the manifest installs', () => {
    const hook = { allow() {} };
    const links = { initial: () => null, subscribe: () => () => {} };
    for (const form of ['phone', 'tv'] as const) {
      const names = Object.keys(
        appleServices({
          form,
          declares: () => true,
          links,
          orientation: hook,
          keyTarget: new EventTarget(),
        }),
      );
      expect(appleInfoPlistRequirements(names, form).unavailable).toEqual([]);
    }
  });

  it('installs the links port only when the host captured one', () => {
    const links = { initial: () => null, subscribe: () => () => {} };
    expect('links' in appleServices({ form: 'tv' })).toBe(false);
    expect(appleServices({ form: 'tv', links }).links).toBe(links);
  });

  it('drops what tvOS has no service for', () => {
    expect(
      appleInfoPlistRequirements(
        ['biometrics', 'geolocation', 'mediaSession', 'push', 'jobs'],
        'tv',
      ),
    ).toEqual({
      usageDescriptions: [],
      infoPlistKeys: [],
      backgroundModes: [],
      unavailable: ['biometrics', 'geolocation', 'push', 'jobs'],
    });
  });
});

describe('haptics', () => {
  it('ticks a selection and reports an outcome through UIKit generators', async () => {
    const played: string[] = [];
    vi.stubGlobal('UISelectionFeedbackGenerator', {
      new: () => ({ selectionChanged: () => played.push('selection') }),
    });
    vi.stubGlobal('UINotificationFeedbackGenerator', {
      new: () => ({
        notificationOccurred: (type: number) =>
          played.push('notification:' + type),
      }),
    });
    const port = haptics();
    await port.selection!();
    await port.notification!('success');
    await port.notification!('warning');
    await port.notification!('error');
    // UINotificationFeedbackType: success 0, warning 1, error 2.
    expect(played).toEqual([
      'selection',
      'notification:0',
      'notification:1',
      'notification:2',
    ]);
  });
});

describe('path confinement', () => {
  it('resolves relative and contained absolute paths', () => {
    expect(confine('/app/Documents/', 'a/./b.txt')).toBe(
      '/app/Documents/a/b.txt',
    );
    expect(confine('/app/Documents', 'a/../b.txt')).toBe(
      '/app/Documents/b.txt',
    );
    expect(confine('/app/Documents', '/app/Documents/c')).toBe(
      '/app/Documents/c',
    );
    expect(confine('/app/Documents', '')).toBe('/app/Documents');
  });

  it('refuses paths that leave the root', () => {
    expect(() => confine('/app/Documents', '../Library/x')).toThrow();
    expect(() => confine('/app/Documents', 'a/../../x')).toThrow();
    expect(() => confine('/app/Documents', '/etc/passwd')).toThrow();
    expect(() => confine('/app/Documents', '/app/Documents-other/x')).toThrow();
  });
});
