// The user's accessibility settings (services-matrix-10): text size, bold
// text, contrast and reduced motion come from the host's `preferences`
// service, and `bindPreferences` (which `mountApp` calls for every app) is
// their one way into the framework. Each host's provider runs here against a
// stand-in for its system and must listen to it only while subscribed.
// Before, no host read the text size or contrast (Apple's launchers set them
// directly), reduced motion was a side effect of a viewport publish, and
// nothing heard a change on Android.
import * as v from 'vitest';
import { vi } from 'vitest';
import { createComputed, createRoot } from 'solid-js';
import type { SceneRenderer } from '@solid-multiplatform/renderer/contracts';
import { preferences as androidPreferences } from '../hosts/nativescript/providers/android/preferences.js';
import { speech as androidSpeech } from '../hosts/nativescript/providers/android/speech.js';
import type { AndroidApp } from '../hosts/nativescript/providers/android/runtime.js';
import { preferences as applePreferences } from '../hosts/nativescript/providers/apple/preferences.js';
import { speech as appleSpeech } from '../hosts/nativescript/providers/apple/speech.js';
import {
  preferences as webPreferences,
  speech as webSpeech,
} from '../src/hosts/web-services/device.sync.js';
import { getRenderer, setRendererFactory } from '../src/core/lightningInit.js';
import { mountApp } from '../src/host.js';
import {
  setBoldText,
  setHighContrast,
  setTextScale,
  useBoldText,
  useHighContrast,
  useTextScale,
} from '../src/sdk/i18n.js';
import {
  bindPreferences,
  wantsReducedMotion,
  type PreferencesPort,
} from '../src/sdk/preferences.js';
import { installServices } from '../src/sdk/registry.js';
import { fakePreferences, setSystemReducedMotion } from './fake-preferences.js';
import './setup.js';

const signals = () => ({
  textScale: useTextScale(),
  boldText: useBoldText(),
  highContrast: useHighContrast(),
  reducedMotion: wantsReducedMotion(),
});

// The unit project shares one registry and these signals between files.
let removeServices: (() => void) | undefined;
v.afterEach(() => {
  removeServices?.();
  removeServices = undefined;
  setTextScale(1);
  setBoldText(false);
  setHighContrast(false);
  setSystemReducedMotion(false);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

v.describe('bindPreferences', () => {
  v.it('applies all four settings, again on a change, until unbound', () => {
    const system = fakePreferences({
      textScale: 1.3,
      boldText: true,
      highContrast: true,
      reducedMotion: true,
    });
    v.expect(signals()).toEqual({
      textScale: 1.3,
      boldText: true,
      highContrast: true,
      reducedMotion: true,
    });
    v.expect(system.listeners()).toBe(1);
    system.set({ textScale: 2, reducedMotion: false, highContrast: false });
    v.expect(signals()).toEqual({
      textScale: 2,
      boldText: true,
      highContrast: false,
      reducedMotion: false,
    });
    system.dispose();
    // Unbinding releases the system: nothing listens, nothing is applied.
    v.expect(system.listeners()).toBe(0);
    system.set({ textScale: 1.5, boldText: false });
    v.expect(useTextScale()).toBe(2);
    v.expect(useBoldText()).toBe(true);
  });

  v.it('a change of several settings is one update', () => {
    const system = fakePreferences();
    const seen: unknown[] = [];
    const dispose = createRoot((stop) => {
      createComputed(() => seen.push(signals()));
      return stop;
    });
    system.set({ textScale: 1.3, boldText: true, reducedMotion: true });
    v.expect(seen).toHaveLength(2);
    dispose();
    system.dispose();
  });

  v.it("a setting the host cannot read keeps the app's value", () => {
    setTextScale(1.5);
    setHighContrast(true);
    // A browser: motion and contrast, no text size.
    fakePreferences({ reducedMotion: true, highContrast: false }).dispose();
    v.expect(useTextScale()).toBe(1.5);
    v.expect(useHighContrast()).toBe(false);
    v.expect(wantsReducedMotion()).toBe(true);
  });

  v.it('the text size is clamped to 0.5 to 3', () => {
    fakePreferences({ textScale: 3.12 }).dispose();
    v.expect(useTextScale()).toBe(3);
  });

  v.it('does nothing without the service', () => {
    const unbind = bindPreferences();
    v.expect(signals()).toEqual({
      textScale: 1,
      boldText: false,
      highContrast: false,
      reducedMotion: false,
    });
    unbind();
  });

  v.it('a provider that loads its module is applied once it has', async () => {
    const listeners = new Set<() => void>();
    const port: PreferencesPort = {
      get: () => ({ textScale: 1.2 }),
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    removeServices = installServices({
      preferences: () => Promise.resolve(port),
    });
    const unbind = bindPreferences();
    await v.vi.waitFor(() => v.expect(useTextScale()).toBe(1.2));
    v.expect(listeners.size).toBe(1);
    unbind();
    v.expect(listeners.size).toBe(0);
    // Unbound before the module arrives: never subscribed.
    removeServices();
    removeServices = installServices({
      preferences: () => Promise.resolve(port),
    });
    bindPreferences()();
    await Promise.resolve();
    await Promise.resolve();
    v.expect(listeners.size).toBe(0);
  });

  v.it('mountApp binds them before the app renders, and releases them', () => {
    const listeners = new Set<() => void>();
    removeServices = installServices({
      preferences: {
        get: () => ({ textScale: 2, boldText: true }),
        subscribe(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    });
    const shared = getRenderer() as SceneRenderer;
    setRendererFactory(() => shared);
    let seen: [number, boolean] | undefined;
    let dispose: () => void;
    try {
      dispose = mountApp(() => {
        seen = [useTextScale(), useBoldText()];
        return undefined;
      });
    } finally {
      setRendererFactory(undefined);
    }
    v.expect(seen).toEqual([2, true]);
    v.expect(listeners.size).toBe(1);
    dispose();
    v.expect(listeners.size).toBe(0);
  });
});

// ---- the web ----

/** `matchMedia` answering `matches` per query, with change listeners. */
function browserMedia(
  matches: Record<string, boolean>,
  options: { eventTarget?: boolean; unknown?: string[] } = {},
) {
  const lists = new Map<string, Set<() => void>>();
  const listenersOf = (query: string) => {
    let set = lists.get(query);
    if (!set) lists.set(query, (set = new Set()));
    return set;
  };
  const eventTarget = options.eventTarget ?? true;
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      return matches[query] === true;
    },
    media: options.unknown?.includes(query) ? 'not all' : query,
    ...(eventTarget
      ? {
          addEventListener: (_: string, fn: () => void) =>
            listenersOf(query).add(fn),
          removeEventListener: (_: string, fn: () => void) =>
            listenersOf(query).delete(fn),
        }
      : {
          addListener: (fn: () => void) => listenersOf(query).add(fn),
          removeListener: (fn: () => void) => listenersOf(query).delete(fn),
        }),
  }));
  return {
    count: () => [...lists.values()].reduce((n, set) => n + set.size, 0),
    change(query: string, value: boolean) {
      matches[query] = value;
      for (const fn of [...listenersOf(query)]) fn();
    },
  };
}

const MOTION = '(prefers-reduced-motion: reduce)';
const CONTRAST = '(prefers-contrast: more)';

v.describe('the web provider', () => {
  v.it(
    'reads reduced motion and contrast, never text size or bold text',
    () => {
      browserMedia({ [MOTION]: true, [CONTRAST]: false });
      v.expect(webPreferences.get()).toEqual({
        reducedMotion: true,
        highContrast: false,
      });
    },
  );

  v.it('listens to both queries only while subscribed', () => {
    const media = browserMedia({ [MOTION]: false, [CONTRAST]: false });
    const listener = vi.fn();
    v.expect(media.count()).toBe(0);
    const stop = webPreferences.subscribe!(listener);
    v.expect(media.count()).toBe(2);
    media.change(MOTION, true);
    media.change(CONTRAST, true);
    v.expect(listener).toHaveBeenCalledTimes(2);
    stop();
    v.expect(media.count()).toBe(0);
  });

  v.it("a TV browser's MediaQueryList without addEventListener", () => {
    const media = browserMedia({ [MOTION]: false }, { eventTarget: false });
    const stop = webPreferences.subscribe!(() => {});
    v.expect(media.count()).toBe(2);
    stop();
    v.expect(media.count()).toBe(0);
  });

  v.it('a query the browser does not know is left out', () => {
    browserMedia({ [MOTION]: true }, { unknown: [CONTRAST] });
    v.expect(webPreferences.get()).toEqual({ reducedMotion: true });
  });

  v.it('without matchMedia, nothing', () => {
    vi.stubGlobal('matchMedia', undefined);
    v.expect(webPreferences.get()).toEqual({});
    webPreferences.subscribe!(() => {})();
  });

  v.it('speech: silent where the browser has no Web Speech API', async () => {
    v.expect(typeof speechSynthesis).toBe('undefined');
    await v.expect(webSpeech.speak('x')).resolves.toBeUndefined();
    webSpeech.cancel();
    v.expect(webSpeech.active).toBeUndefined();
  });

  v.it(
    'speech: a phrase cut off resolves, whatever the browser says',
    async () => {
      const engine = browserSpeech();
      // Nothing is being said: there is nothing to cancel.
      const first = webSpeech.speak('First', { lang: 'de-DE' });
      v.expect(engine.cancels()).toBe(0);
      const queued = webSpeech.speak('Queued', { interrupt: false });
      v.expect(engine.queue.map((each) => each.text)).toEqual([
        'First',
        'Queued',
      ]);
      v.expect(engine.queue[0]!.lang).toBe('de-DE');
      // An old engine drops its queue and sends no event for it.
      const second = webSpeech.speak('Second');
      await v.expect(first).resolves.toBeUndefined();
      await v.expect(queued).resolves.toBeUndefined();
      v.expect(engine.cancels()).toBe(1);
      v.expect(engine.queue.map((each) => each.text)).toEqual(['Second']);
      webSpeech.cancel();
      await v.expect(second).resolves.toBeUndefined();
      // Said to the end: the browser's own event.
      const third = webSpeech.speak('Third');
      engine.queue[0]!.onend!();
      await v.expect(third).resolves.toBeUndefined();
    },
  );
});

/** Speech synthesis that queues, and sends no event for what it drops. */
function browserSpeech() {
  interface Utterance {
    text: string;
    lang: string;
    onend?: () => void;
    onerror?: (event: { error: string }) => void;
  }
  const queue: Utterance[] = [];
  let cancels = 0;
  vi.stubGlobal(
    'SpeechSynthesisUtterance',
    class {
      lang = '';
      constructor(public text: string) {}
    },
  );
  vi.stubGlobal('speechSynthesis', {
    get speaking() {
      return queue.length > 0;
    },
    get pending() {
      return queue.length > 1;
    },
    speak: (utterance: Utterance) => queue.push(utterance),
    cancel() {
      cancels++;
      queue.length = 0;
    },
    getVoices: () => [],
  });
  return { queue, cancels: () => cancels };
}

// ---- Android ----

const UNDEFINED_WEIGHT = 2147483647;

/** The Android system the preferences and speech providers read. */
function androidSystem(sdk: number) {
  const state = {
    fontScale: 1,
    fontWeightAdjustment: sdk >= 31 ? 0 : UNDEFINED_WEIGHT,
    animatorScale: 1,
    contrast: 0,
    highTextContrast: 0,
    accessibility: false,
    spoken: 0,
  };
  const callbacks = new Set<{ onConfigurationChanged(c: unknown): void }>();
  const observers = new Map<object, string[]>();
  const contrastListeners = new Set<{ onContrastChanged(c: number): void }>();
  const textListeners = new Set<{
    onHighContrastTextStateChanged(enabled: boolean): void;
  }>();
  // API 36's `isHighContrastTextEnabled` is the process's own copy of the
  // setting, which the system updates after observers of the setting ran.
  let textContrastKnown = false;
  const events: { type: number; text: string[]; packageName?: string }[] = [];
  const interrupts = { count: 0 };
  let ObserverClass: (new () => { onChange(self: boolean): void }) | undefined;
  const uiMode = {
    getContrast: () => state.contrast,
    addContrastChangeListener: (_executor: unknown, listener: never) =>
      contrastListeners.add(listener),
    removeContrastChangeListener: (listener: never) =>
      contrastListeners.delete(listener),
  };
  const accessibility = {
    isEnabled: () => state.accessibility,
    isHighContrastTextEnabled: () => textContrastKnown,
    addHighContrastTextStateChangeListener: (_: unknown, listener: never) =>
      textListeners.add(listener),
    removeHighContrastTextStateChangeListener: (listener: never) =>
      textListeners.delete(listener),
    interrupt: () => interrupts.count++,
    sendAccessibilityEvent(event: (typeof events)[number]) {
      if (!state.accessibility) throw new Error('IllegalStateException');
      events.push(event);
    },
    getEnabledAccessibilityServiceList: () => ({ size: () => state.spoken }),
  };
  class Event {
    text: string[] = [];
    packageName?: string;
    constructor(public type: number) {}
    static obtain(type: number) {
      return new Event(type);
    }
    setPackageName(name: string) {
      this.packageName = name;
    }
    getText() {
      return { add: (text: string) => this.text.push(text) };
    }
  }
  vi.stubGlobal('android', {
    os: {
      Build: { VERSION: { SDK_INT: sdk } },
      Handler: class {},
      Looper: { getMainLooper: () => ({}) },
    },
    content: {
      Context: {
        UI_MODE_SERVICE: 'uimode',
        ACCESSIBILITY_SERVICE: 'accessibility',
      },
      ComponentCallbacks: class {
        constructor(implementation: object) {
          Object.assign(this, implementation);
        }
      },
    },
    database: {
      ContentObserver: {
        extend(implementation: { onChange(self: boolean): void }) {
          ObserverClass = class {
            onChange = implementation.onChange;
          };
          return ObserverClass;
        },
      },
    },
    provider: {
      Settings: {
        Global: {
          ANIMATOR_DURATION_SCALE: 'animator_duration_scale',
          getFloat: (_resolver: unknown, name: string, fallback: number) =>
            name === 'animator_duration_scale' ? state.animatorScale : fallback,
          getUriFor: (name: string) => 'global/' + name,
        },
        Secure: {
          getInt: (_resolver: unknown, name: string, fallback: number) =>
            name === 'high_text_contrast_enabled'
              ? state.highTextContrast
              : fallback,
          getUriFor: (name: string) => 'secure/' + name,
        },
      },
    },
    app: {
      UiModeManager: {
        ContrastChangeListener: class {
          constructor(implementation: object) {
            Object.assign(this, implementation);
          }
        },
      },
    },
    view: {
      accessibility: {
        AccessibilityEvent: Event,
        AccessibilityManager: {
          HighContrastTextStateChangeListener: class {
            constructor(implementation: object) {
              Object.assign(this, implementation);
            }
          },
        },
      },
    },
    accessibilityservice: {
      AccessibilityServiceInfo: { FEEDBACK_SPOKEN: 1 },
    },
  });
  vi.stubGlobal('java', {});
  Object.assign(Event, { TYPE_ANNOUNCEMENT: 16384 });
  const resolver = {
    registerContentObserver(uri: string, _descendants: boolean, o: object) {
      observers.set(o, [...(observers.get(o) ?? []), uri]);
    },
    unregisterContentObserver: (o: object) => observers.delete(o),
  };
  const app = {
    context: {
      getResources: () => ({
        getConfiguration: () => ({
          fontScale: state.fontScale,
          fontWeightAdjustment: state.fontWeightAdjustment,
        }),
      }),
      getContentResolver: () => resolver,
      getSystemService: (name: string) =>
        name === 'uimode' ? uiMode : accessibility,
      getMainExecutor: () => ({}),
      getPackageName: () => 'org.example.app',
      registerComponentCallbacks: (c: never) => callbacks.add(c),
      unregisterComponentCallbacks: (c: never) => callbacks.delete(c),
    },
  } as unknown as AndroidApp;
  return {
    app,
    state,
    events,
    interrupts,
    registered: () => ({
      callbacks: callbacks.size,
      observed: [...observers.values()].flat().sort(),
      contrast: contrastListeners.size,
      textContrast: textListeners.size,
    }),
    configurationChanged() {
      for (const each of [...callbacks]) each.onConfigurationChanged({});
    },
    settingChanged() {
      for (const observer of observers.keys())
        (observer as { onChange(self: boolean): void }).onChange(false);
    },
    highTextContrastChanged(enabled: boolean) {
      state.highTextContrast = enabled ? 1 : 0;
      this.settingChanged();
      textContrastKnown = enabled;
      for (const each of [...textListeners])
        each.onHighContrastTextStateChanged(enabled);
    },
    contrastChanged() {
      for (const each of [...contrastListeners])
        each.onContrastChanged(state.contrast);
    },
  };
}

v.describe('the Android provider', () => {
  v.it('reads font scale, weight, contrast and animator scale', () => {
    const system = androidSystem(35);
    const port = androidPreferences(system.app);
    v.expect(port.get()).toEqual({
      textScale: 1,
      boldText: false,
      highContrast: false,
      reducedMotion: false,
    });
    Object.assign(system.state, {
      // The Java float 1.3f, as a device hands it over.
      fontScale: Math.fround(1.3),
      fontWeightAdjustment: 300,
      contrast: 0.5,
      animatorScale: 0,
    });
    v.expect(port.get()).toEqual({
      textScale: 1.3,
      boldText: true,
      highContrast: true,
      reducedMotion: true,
    });
    // High-contrast text counts as more contrast too.
    Object.assign(system.state, { contrast: 0, highTextContrast: 1 });
    v.expect(port.get().highContrast).toBe(true);
  });

  v.it(
    'below API 31 no bold text; below 34 contrast is high-contrast text',
    () => {
      const system = androidSystem(30);
      system.state.highTextContrast = 1;
      v.expect(androidPreferences(system.app).get()).toEqual({
        textScale: 1,
        highContrast: true,
        reducedMotion: false,
      });
    },
  );

  v.it(
    'listens to the system only while subscribed, and calls on a change',
    () => {
      const system = androidSystem(35);
      const port = androidPreferences(system.app);
      v.expect(system.registered()).toEqual({
        callbacks: 0,
        observed: [],
        contrast: 0,
        textContrast: 0,
      });
      const listener = vi.fn();
      const stop = port.subscribe!(listener);
      v.expect(system.registered()).toEqual({
        callbacks: 1,
        observed: [
          'global/animator_duration_scale',
          'secure/high_text_contrast_enabled',
        ],
        contrast: 1,
        textContrast: 0,
      });
      // A rotation is a configuration change that changes nothing here.
      system.configurationChanged();
      v.expect(listener).not.toHaveBeenCalled();
      system.state.fontScale = 1.15;
      system.configurationChanged();
      system.state.animatorScale = 0;
      system.settingChanged();
      system.state.contrast = 1;
      system.contrastChanged();
      v.expect(listener).toHaveBeenCalledTimes(3);
      stop();
      v.expect(system.registered()).toEqual({
        callbacks: 0,
        observed: [],
        contrast: 0,
        textContrast: 0,
      });
    },
  );

  v.it(
    'through bindPreferences: Remove animations flips reduced motion live',
    () => {
      const system = androidSystem(35);
      removeServices = installServices({
        preferences: () => androidPreferences(system.app),
      });
      const unbind = bindPreferences();
      v.expect(wantsReducedMotion()).toBe(false);
      system.state.animatorScale = 0;
      system.settingChanged();
      v.expect(wantsReducedMotion()).toBe(true);
      system.state.animatorScale = 1;
      system.settingChanged();
      v.expect(wantsReducedMotion()).toBe(false);
      unbind();
      v.expect(system.registered().callbacks).toBe(0);
    },
  );

  for (const sdk of [35, 36])
    v.it(`API ${sdk}: high-contrast text reaches the scene live`, () => {
      const system = androidSystem(sdk);
      removeServices = installServices({
        preferences: () => androidPreferences(system.app),
      });
      const unbind = bindPreferences();
      system.highTextContrastChanged(true);
      v.expect(useHighContrast()).toBe(true);
      system.highTextContrastChanged(false);
      v.expect(useHighContrast()).toBe(false);
      unbind();
      v.expect(system.registered()).toEqual({
        callbacks: 0,
        observed: [],
        contrast: 0,
        textContrast: 0,
      });
    });

  v.it('speech: an announcement only while accessibility is on', async () => {
    const system = androidSystem(35);
    const port = androidSpeech(system.app);
    await port.speak('Hidden');
    v.expect(system.events).toEqual([]);
    v.expect(port.active!()).toBe(false);
    system.state.accessibility = true;
    system.state.spoken = 1;
    v.expect(port.active!()).toBe(true);
    await port.speak('Movies');
    await port.speak('2010', { interrupt: false });
    v.expect(system.events).toMatchObject([
      { type: 16384, text: ['Movies'], packageName: 'org.example.app' },
      { type: 16384, text: ['2010'] },
    ]);
    // The first interrupted what was being said; the second queued.
    v.expect(system.interrupts.count).toBe(1);
    port.cancel();
    v.expect(system.interrupts.count).toBe(2);
    // Another accessibility service, no screen reader.
    system.state.spoken = 0;
    v.expect(port.active!()).toBe(false);
  });
});

// ---- Apple ----

/** Body text's point size per content size category, as UIKit has it. */
const bodyPoints: Record<string, number> = {
  UICTContentSizeCategoryXS: 14,
  UICTContentSizeCategoryS: 15,
  UICTContentSizeCategoryM: 16,
  UICTContentSizeCategoryL: 17,
  UICTContentSizeCategoryXL: 19,
  UICTContentSizeCategoryXXL: 21,
  UICTContentSizeCategoryXXXL: 23,
  UICTContentSizeCategoryAccessibilityM: 28,
  UICTContentSizeCategoryAccessibilityL: 33,
  UICTContentSizeCategoryAccessibilityXL: 40,
  UICTContentSizeCategoryAccessibilityXXL: 47,
  UICTContentSizeCategoryAccessibilityXXXL: 53,
};

const appleNotifications = [
  'UIContentSizeCategoryDidChangeNotification',
  'UIAccessibilityBoldTextStatusDidChangeNotification',
  'UIAccessibilityDarkerSystemColorsStatusDidChangeNotification',
  'UIAccessibilityReduceMotionStatusDidChangeNotification',
];

function appleSystem() {
  const state = {
    category: 'UICTContentSizeCategoryL',
    bold: false,
    contrast: false,
    reduceMotion: false,
    voiceOver: false,
  };
  const observers = new Map<object, { name: string; block: () => void }>();
  const posted: [number, unknown][] = [];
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
  vi.stubGlobal('UIApplication', {
    sharedApplication: {
      get preferredContentSizeCategory() {
        return state.category;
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
  vi.stubGlobal('UIAccessibilityIsBoldTextEnabled', () => state.bold);
  vi.stubGlobal(
    'UIAccessibilityDarkerSystemColorsEnabled',
    () => state.contrast,
  );
  vi.stubGlobal(
    'UIAccessibilityIsReduceMotionEnabled',
    () => state.reduceMotion,
  );
  vi.stubGlobal('UIAccessibilityIsVoiceOverRunning', () => state.voiceOver);
  vi.stubGlobal('UIAccessibilityAnnouncementNotification', 1008);
  vi.stubGlobal('UIAccessibilitySpeechAttributeQueueAnnouncement', 'queue');
  vi.stubGlobal('UIAccessibilitySpeechAttributeLanguage', 'language');
  vi.stubGlobal(
    'UIAccessibilityPostNotification',
    (notification: number, argument: unknown) =>
      posted.push([notification, argument]),
  );
  vi.stubGlobal('NSDictionary', {
    dictionaryWithObjectsForKeys: (values: unknown[], keys: string[]) =>
      Object.fromEntries(keys.map((key, i) => [key, values[i]])),
  });
  vi.stubGlobal('NSAttributedString', {
    alloc: () => ({
      initWithStringAttributes: (text: string, attributes: object) => ({
        text,
        attributes,
      }),
    }),
  });
  for (const name of appleNotifications) vi.stubGlobal(name, name);
  return {
    state,
    posted,
    names: () => [...observers.values()].map(({ name }) => name).sort(),
    post(name: string) {
      for (const each of [...observers.values()])
        if (each.name === name) each.block();
    },
  };
}

v.describe('the Apple provider', () => {
  v.it("text size is UIKit's scale for body text at each category", () => {
    const system = appleSystem();
    const port = applePreferences();
    const scales = Object.keys(bodyPoints).map((category) => {
      system.state.category = category;
      return Math.round(port.get().textScale! * 100) / 100;
    });
    v.expect(scales).toEqual([
      0.82, 0.88, 0.94, 1, 1.12, 1.24, 1.35, 1.65, 1.94, 2.35, 2.76, 3.12,
    ]);
  });

  v.it('bold text, contrast and reduced motion', () => {
    const system = appleSystem();
    Object.assign(system.state, {
      bold: true,
      contrast: true,
      reduceMotion: true,
    });
    v.expect(applePreferences().get()).toEqual({
      textScale: 1,
      boldText: true,
      highContrast: true,
      reducedMotion: true,
    });
  });

  v.it('observes the four notifications only while subscribed', () => {
    const system = appleSystem();
    const port = applePreferences();
    v.expect(system.names()).toEqual([]);
    const listener = vi.fn();
    const stop = port.subscribe!(listener);
    v.expect(system.names()).toEqual([...appleNotifications].sort());
    system.post('UIAccessibilityReduceMotionStatusDidChangeNotification');
    v.expect(listener).toHaveBeenCalledTimes(1);
    stop();
    v.expect(system.names()).toEqual([]);
  });

  v.it('through bindPreferences: each change reaches its signal', () => {
    const system = appleSystem();
    removeServices = installServices({ preferences: applePreferences() });
    const unbind = bindPreferences();
    system.state.category = 'UICTContentSizeCategoryAccessibilityXXXL';
    system.post('UIContentSizeCategoryDidChangeNotification');
    // 3.12, clamped.
    v.expect(useTextScale()).toBe(3);
    system.state.bold = true;
    system.post('UIAccessibilityBoldTextStatusDidChangeNotification');
    v.expect(useBoldText()).toBe(true);
    system.state.reduceMotion = true;
    system.post('UIAccessibilityReduceMotionStatusDidChangeNotification');
    v.expect(wantsReducedMotion()).toBe(true);
    unbind();
    v.expect(system.names()).toEqual([]);
  });

  v.it(
    'speech: VoiceOver announcements, queued when not interrupting',
    async () => {
      const system = appleSystem();
      const port = appleSpeech();
      await port.speak('Hidden');
      v.expect(system.posted).toEqual([]);
      v.expect(port.active!()).toBe(false);
      system.state.voiceOver = true;
      v.expect(port.active!()).toBe(true);
      await port.speak('Movies');
      await port.speak('2010', { interrupt: false, lang: 'en-GB' });
      v.expect(system.posted).toEqual([
        [1008, 'Movies'],
        [
          1008,
          { text: '2010', attributes: { queue: true, language: 'en-GB' } },
        ],
      ]);
    },
  );
});
