// The Apple system signals, against stand-ins for UIKit: the colour scheme's
// live updates on every OS version, Dynamic Type, Increase Contrast, Bold
// Text and Reduce Motion (the `preferences` service), and the memory
// warning. Each is observed only while something listens.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { colorScheme } from '../hosts/nativescript/providers/apple/color-scheme.js';
import { preferences as applePreferences } from '../hosts/nativescript/providers/apple/preferences.js';
import { memory } from '../hosts/nativescript/providers/apple/memory.js';
import { installServices } from '../src/sdk/services.js';
import { bindColorScheme, useColorScheme } from '../src/sdk/theme.js';
import {
  setBoldText,
  setHighContrast,
  setTextScale,
  useBoldText,
  useHighContrast,
  useTextScale,
} from '../src/sdk/i18n.js';
import { bindPreferences } from '../src/sdk/preferences.js';
import { setSystemReducedMotion } from './fake-preferences.js';

/** `NSNotificationCenter.defaultCenter` with the observers it holds. */
function notificationCenter() {
  const observers = new Map<object, { name: string; block: () => void }>();
  const center = {
    addObserverForNameObjectQueueUsingBlock(
      name: string,
      _object: unknown,
      queue: unknown,
      block: () => void,
    ) {
      expect(queue).toBe(mainQueue);
      const token = {};
      observers.set(token, { name, block });
      return token;
    },
    removeObserver(token: object) {
      expect(observers.delete(token)).toBe(true);
    },
  };
  const mainQueue = {};
  vi.stubGlobal('NSNotificationCenter', { defaultCenter: center });
  vi.stubGlobal('NSOperationQueue', { mainQueue });
  return {
    names: () => [...observers.values()].map(({ name }) => name).sort(),
    post(name: string) {
      for (const observer of [...observers.values()])
        if (observer.name === name) observer.block();
    },
  };
}

/** A `UIView` with a superview, and `UIView.extend` as the runtime has it. */
class FakeView {
  static superCalls = 0;
  static extended: Record<string, (...args: never[]) => unknown>[] = [];
  static extend(methods: Record<string, (...args: never[]) => unknown>) {
    FakeView.extended.push(methods);
    const Sub = class extends FakeView {};
    Object.assign(Sub.prototype, methods);
    return Sub;
  }
  superview: FakeWindow | undefined;
  userInteractionEnabled = true;
  accessibilityElementsHidden = false;
  traitCollectionDidChange(_previous: unknown) {
    FakeView.superCalls++;
  }
  removeFromSuperview() {
    const siblings = this.superview?.subviews;
    siblings?.splice(siblings.indexOf(this), 1);
    this.superview = undefined;
  }
}

class FakeWindow {
  subviews: FakeView[] = [];
  addSubview(view: FakeView) {
    view.superview = this;
    this.subviews.push(view);
  }
}

class FakeScene {
  constructor(readonly keyWindow: FakeWindow | null) {}
  windows = { firstObject: null };
}

/**
 * The screen at `style` (1 light, 2 dark) and one connected scene with
 * `window` as its key window. No `keyWindow` on the application: the
 * provider must find the window through the scene.
 */
function system(window: FakeWindow, style: number) {
  const screen = { traitCollection: { userInterfaceStyle: style } };
  const scene = new FakeScene(window);
  vi.stubGlobal('UIScreen', { mainScreen: screen });
  vi.stubGlobal('UIWindowScene', FakeScene);
  vi.stubGlobal('UIView', FakeView);
  vi.stubGlobal('UITraitUserInterfaceStyle', 'UITraitUserInterfaceStyle');
  vi.stubGlobal('UIApplication', {
    sharedApplication: {
      connectedScenes: {
        allObjects: { count: 1, objectAtIndex: () => scene },
      },
    },
  });
  return {
    set style(value: number) {
      screen.traitCollection = { userInterfaceStyle: value };
    },
  };
}

let restore: (() => void) | undefined;
afterEach(() => {
  restore?.();
  restore = undefined;
  setTextScale(1);
  setHighContrast(false);
  setBoldText(false);
  setSystemReducedMotion(false);
  vi.unstubAllGlobals();
});

describe('Apple colour scheme', () => {
  it('reports a change below iOS 17 through a view in the window, and removes it', () => {
    // iOS 16: a window without trait registrations. The provider reported
    // nothing here before.
    const window = new FakeWindow();
    const screen = system(window, 1);
    const port = colorScheme();
    expect(port.current()).toBe('light');
    const seen: string[] = [];
    const stop = port.subscribe((scheme) => seen.push(scheme));

    expect(window.subviews).toHaveLength(1);
    const view = window.subviews[0] as FakeView & {
      traitCollectionDidChange(previous: unknown): void;
    };
    expect(view.userInteractionEnabled).toBe(false);
    expect(view.accessibilityElementsHidden).toBe(true);
    // The runtime matches an override by its parameter count.
    expect(FakeView.extended.at(-1)!.traitCollectionDidChange!.length).toBe(1);

    const superCalls = FakeView.superCalls;
    view.traitCollectionDidChange(null);
    // A trait change that is not the appearance (a rotation's size class).
    expect(seen).toEqual([]);
    expect(FakeView.superCalls).toBe(superCalls + 1);
    screen.style = 2;
    view.traitCollectionDidChange({ userInterfaceStyle: 1 });
    expect(seen).toEqual(['dark']);
    screen.style = 1;
    view.traitCollectionDidChange({ userInterfaceStyle: 2 });
    expect(seen).toEqual(['dark', 'light']);

    stop();
    expect(window.subviews).toEqual([]);
    screen.style = 2;
    view.traitCollectionDidChange({ userInterfaceStyle: 1 });
    expect(seen).toEqual(['dark', 'light']);
  });

  it('keeps useColorScheme on the system below iOS 17', () => {
    const window = new FakeWindow();
    const screen = system(window, 2);
    restore = installServices({ colorScheme });
    const unbind = bindColorScheme();
    expect(useColorScheme()).toBe('dark');
    const view = window.subviews[0] as unknown as {
      traitCollectionDidChange(previous: unknown): void;
    };
    screen.style = 1;
    view.traitCollectionDidChange({ userInterfaceStyle: 2 });
    expect(useColorScheme()).toBe('light');
    unbind();
    expect(window.subviews).toEqual([]);
  });

  it('registers for the appearance trait on iOS 17 and later, and inserts no view', () => {
    const registered: [unknown, () => void][] = [];
    const unregistered: unknown[] = [];
    const window = Object.assign(new FakeWindow(), {
      registerForTraitChangesWithHandler(traits: unknown, handler: () => void) {
        registered.push([traits, handler]);
        return 'registration';
      },
      unregisterForTraitChanges(registration: unknown) {
        unregistered.push(registration);
      },
    });
    const screen = system(window, 1);
    const seen: string[] = [];
    const stop = colorScheme().subscribe((scheme) => seen.push(scheme));
    expect(window.subviews).toEqual([]);
    expect(registered).toHaveLength(1);
    expect(registered[0]![0]).toEqual(['UITraitUserInterfaceStyle']);
    const [, handler] = registered[0]!;
    handler();
    expect(seen).toEqual([]);
    screen.style = 2;
    handler();
    expect(seen).toEqual(['dark']);
    stop();
    expect(unregistered).toEqual(['registration']);
  });

  it('listens to nothing without a window', () => {
    system(null as unknown as FakeWindow, 1);
    vi.stubGlobal('UIApplication', {
      sharedApplication: {
        connectedScenes: { allObjects: { count: 0, objectAtIndex() {} } },
        delegate: null,
      },
    });
    const stop = colorScheme().subscribe(() => {});
    expect(typeof stop).toBe('function');
    stop();
  });

  it("finds the scene's first window without a key window, else the delegate's", () => {
    const first = new FakeWindow();
    system(null as unknown as FakeWindow, 1);
    const scene = Object.assign(new FakeScene(null), {
      windows: { firstObject: first },
    });
    vi.stubGlobal('UIApplication', {
      sharedApplication: {
        connectedScenes: {
          allObjects: { count: 1, objectAtIndex: () => scene },
        },
      },
    });
    let stop = colorScheme().subscribe(() => {});
    expect(first.subviews).toHaveLength(1);
    stop();
    expect(first.subviews).toEqual([]);

    // An app without a scene: the application delegate's window.
    const legacy = new FakeWindow();
    vi.stubGlobal('UIApplication', {
      sharedApplication: {
        connectedScenes: { allObjects: { count: 0, objectAtIndex() {} } },
        delegate: { window: legacy },
      },
    });
    stop = colorScheme().subscribe(() => {});
    expect(legacy.subviews).toHaveLength(1);
    stop();
    expect(legacy.subviews).toEqual([]);
  });

  it('gives each subscriber its own observer, and a second stop does nothing', () => {
    const window = new FakeWindow();
    const screen = system(window, 1);
    const port = colorScheme();
    const first: string[] = [];
    const second: string[] = [];
    const stopFirst = port.subscribe((scheme) => first.push(scheme));
    const stopSecond = port.subscribe((scheme) => second.push(scheme));
    expect(window.subviews).toHaveLength(2);
    const [, view] = window.subviews as unknown as {
      traitCollectionDidChange(previous: unknown): void;
    }[];

    stopFirst();
    stopFirst();
    expect(window.subviews).toEqual([view]);
    screen.style = 2;
    view!.traitCollectionDidChange({ userInterfaceStyle: 1 });
    expect(first).toEqual([]);
    expect(second).toEqual(['dark']);
    stopSecond();
    expect(window.subviews).toEqual([]);
  });
});

/** Body text's point size per content size category, as UIKit has it. */
const bodyPoints: Record<string, number> = {
  UICTContentSizeCategoryXS: 14,
  UICTContentSizeCategoryL: 17,
  UICTContentSizeCategoryXXXL: 23,
  UICTContentSizeCategoryAccessibilityXXXL: 53,
};

/** Dynamic Type, Increase Contrast and Bold Text at the given settings. */
function textSettings(settings: {
  category: string;
  contrast: boolean;
  bold: boolean;
}) {
  const center = notificationCenter();
  const body = 'UICTFontTextStyleBody';
  vi.stubGlobal('UIFontTextStyleBody', body);
  vi.stubGlobal('UIApplication', {
    sharedApplication: {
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
  vi.stubGlobal('UIFontMetrics', {
    metricsForTextStyle(style: string) {
      expect(style).toBe(body);
      return {
        scaledValueForValueCompatibleWithTraitCollection: (
          value: number,
          traits: { category: string },
        ) => (value * bodyPoints[traits.category]!) / 17,
      };
    },
  });
  vi.stubGlobal('UIAccessibilityDarkerSystemColorsEnabled', () =>
    Boolean(settings.contrast),
  );
  vi.stubGlobal('UIAccessibilityIsBoldTextEnabled', () =>
    Boolean(settings.bold),
  );
  vi.stubGlobal('UIAccessibilityIsReduceMotionEnabled', () => false);
  for (const name of [
    'UIContentSizeCategoryDidChangeNotification',
    'UIAccessibilityDarkerSystemColorsStatusDidChangeNotification',
    'UIAccessibilityBoldTextStatusDidChangeNotification',
    'UIAccessibilityReduceMotionStatusDidChangeNotification',
  ])
    vi.stubGlobal(name, name);
  return center;
}

describe('Apple text preferences', () => {
  it('reads the scale UIKit gives body text, contrast and bold text', () => {
    const settings = {
      category: 'UICTContentSizeCategoryXS',
      contrast: false,
      bold: true,
    };
    textSettings(settings);
    const preferences = applePreferences();
    expect(preferences.get().textScale).toBeCloseTo(14 / 17);
    settings.category = 'UICTContentSizeCategoryL';
    expect(preferences.get().textScale).toBe(1);
    settings.category = 'UICTContentSizeCategoryAccessibilityXXXL';
    expect(preferences.get().textScale).toBeCloseTo(53 / 17);
    expect(preferences.get().highContrast).toBe(false);
    expect(preferences.get().boldText).toBe(true);
  });

  it('observes the four settings only while subscribed', () => {
    const center = textSettings({
      category: 'UICTContentSizeCategoryL',
      contrast: false,
      bold: false,
    });
    const preferences = applePreferences();
    expect(center.names()).toEqual([]);
    const listener = vi.fn();
    const stop = preferences.subscribe!(listener);
    expect(center.names()).toEqual([
      'UIAccessibilityBoldTextStatusDidChangeNotification',
      'UIAccessibilityDarkerSystemColorsStatusDidChangeNotification',
      'UIAccessibilityReduceMotionStatusDidChangeNotification',
      'UIContentSizeCategoryDidChangeNotification',
    ]);
    center.post('UIAccessibilityBoldTextStatusDidChangeNotification');
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
    expect(center.names()).toEqual([]);
  });

  it('sets useTextScale, useHighContrast and useBoldText now and on every change', () => {
    // Before, no host called either setter: both stayed at their defaults.
    const settings = {
      category: 'UICTContentSizeCategoryXXXL',
      contrast: false,
      bold: false,
    };
    const center = textSettings(settings);
    const remove = installServices({ preferences: applePreferences() });
    const unbind = bindPreferences();
    restore = () => {
      unbind();
      remove();
    };
    expect(useTextScale()).toBeCloseTo(23 / 17);
    expect(useHighContrast()).toBe(false);

    // The largest accessibility size scales by 3.12; the SDK clamps at 3.
    settings.category = 'UICTContentSizeCategoryAccessibilityXXXL';
    center.post('UIContentSizeCategoryDidChangeNotification');
    expect(useTextScale()).toBe(3);
    settings.contrast = true;
    center.post('UIAccessibilityDarkerSystemColorsStatusDidChangeNotification');
    expect(useHighContrast()).toBe(true);
    settings.bold = true;
    center.post('UIAccessibilityBoldTextStatusDidChangeNotification');
    expect(useBoldText()).toBe(true);

    restore();
    restore = undefined;
    expect(center.names()).toEqual([]);
    settings.category = 'UICTContentSizeCategoryL';
    center.post('UIContentSizeCategoryDidChangeNotification');
    expect(useTextScale()).toBe(3);
  });
});

describe('Apple memory', () => {
  it('reports a memory warning as critical, observed only while subscribed', () => {
    const center = notificationCenter();
    const warning = 'UIApplicationDidReceiveMemoryWarningNotification';
    vi.stubGlobal(warning, warning);
    vi.stubGlobal('NSProcessInfo', {
      processInfo: { physicalMemory: 3 * 2 ** 30 },
    });
    const port = memory();
    expect(port.get()).toEqual({ deviceMemoryGb: 3, lowMemory: false });
    expect(center.names()).toEqual([]);
    const levels: string[] = [];
    const stop = port.subscribe!((level) => levels.push(level));
    expect(center.names()).toEqual([warning]);
    center.post(warning);
    expect(levels).toEqual(['critical']);
    stop();
    expect(center.names()).toEqual([]);
    center.post(warning);
    expect(levels).toEqual(['critical']);
  });
});
