// The Apple launchers apply the user's text size and Increase Contrast to
// `useTextScale` and `useHighContrast` from the moment they start, follow a
// change, and stop observing when the app stops. Before, no host called
// either setter: text stayed at its design size whatever the user chose.
import { afterEach, expect, it, vi } from 'vitest';
import { runAppleTV } from '../../hosts/apple-tv/index.mjs';
import { runIOS } from '../../hosts/ios/index.mjs';
import {
  setHighContrast,
  setTextScale,
  useHighContrast,
  useTextScale,
} from '../../src/sdk/i18n.js';

const device = vi.hoisted(() => ({
  application: {
    ios: { addDelegateHandler() {}, on() {}, window: {} },
    on() {},
    off() {},
  },
}));

vi.mock('@nativescript/core', () => ({
  Application: device.application,
  GridLayout: class {},
  Canvas: {},
}));
// The NativeScript boot: binds the host to a fake scene, and takes it down
// when the app stops.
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
      const bound = bindDevice({}, new KeyBridge(), platform, { ios: {} });
      return () => {
        if (typeof bound === 'function') bound();
        else bound.dispose();
      };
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
vi.mock('../../hosts/apple/platform.ts', () => ({
  bindAppleCanvas: () => () => {},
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
  setTextScale(1);
  setHighContrast(false);
  vi.unstubAllGlobals();
});

/** Body text's point size per content size category, as UIKit has it. */
const bodyPoints: Record<string, number> = {
  UICTContentSizeCategoryL: 17,
  UICTContentSizeCategoryAccessibilityM: 28,
};

/** UIKit at `settings`, and the notification center's observers. */
function system(settings: { category: string; contrast: boolean }) {
  const observers = new Map<object, { name: string; block: () => void }>();
  vi.stubGlobal('NSNotificationCenter', {
    defaultCenter: {
      addObserverForNameObjectQueueUsingBlock(
        name: string,
        _object: unknown,
        _queue: unknown,
        block: () => void,
      ) {
        const token = {};
        observers.set(token, { name, block });
        return token;
      },
      removeObserver: (token: object) => observers.delete(token),
    },
  });
  vi.stubGlobal('NSOperationQueue', { mainQueue: {} });
  vi.stubGlobal('NSBundle', {
    mainBundle: { objectForInfoDictionaryKey: () => null },
  });
  vi.stubGlobal('UIApplication', {
    sharedApplication: {
      delegate: { respondsToSelector: () => true },
      get preferredContentSizeCategory() {
        return settings.category;
      },
    },
  });
  vi.stubGlobal('UITraitCollection', {
    traitCollectionWithPreferredContentSizeCategory: (category: string) => ({
      category,
    }),
  });
  vi.stubGlobal('UIFontTextStyleBody', 'UICTFontTextStyleBody');
  vi.stubGlobal('UIFontMetrics', {
    metricsForTextStyle: () => ({
      scaledValueForValueCompatibleWithTraitCollection: (
        value: number,
        traits: { category: string },
      ) => (value * bodyPoints[traits.category]!) / 17,
    }),
  });
  vi.stubGlobal(
    'UIAccessibilityDarkerSystemColorsEnabled',
    () => settings.contrast,
  );
  vi.stubGlobal('UIAccessibilityIsBoldTextEnabled', () => false);
  for (const name of [
    'UIContentSizeCategoryDidChangeNotification',
    'UIAccessibilityDarkerSystemColorsStatusDidChangeNotification',
    'UIAccessibilityBoldTextStatusDidChangeNotification',
  ])
    vi.stubGlobal(name, name);
  return {
    names: () => [...observers.values()].map(({ name }) => name).sort(),
    post(name: string) {
      for (const observer of [...observers.values()])
        if (observer.name === name) observer.block();
    },
  };
}

const loadApp = () => Promise.resolve({ mount: () => () => {} });

for (const [target, run] of [
  ['ios', runIOS],
  ['apple-tv', runAppleTV],
] as const)
  it(`${target} applies the text size and contrast until the app stops`, () => {
    const settings = {
      category: 'UICTContentSizeCategoryAccessibilityM',
      contrast: true,
    };
    const center = system(settings);
    const stop = run(loadApp);
    expect(useTextScale()).toBeCloseTo(28 / 17);
    expect(useHighContrast()).toBe(true);

    settings.category = 'UICTContentSizeCategoryL';
    center.post('UIContentSizeCategoryDidChangeNotification');
    expect(useTextScale()).toBe(1);
    settings.contrast = false;
    center.post('UIAccessibilityDarkerSystemColorsStatusDidChangeNotification');
    expect(useHighContrast()).toBe(false);

    expect(center.names()).toEqual([
      'UIAccessibilityBoldTextStatusDidChangeNotification',
      'UIAccessibilityDarkerSystemColorsStatusDidChangeNotification',
      'UIContentSizeCategoryDidChangeNotification',
    ]);
    stop();
    expect(center.names()).toEqual([]);
  });
