// The TV hosts' viewport binding: Android TV and tvOS report their safe area
// in the scene's design units, and binding it leaves the scene's size, scale
// and renderer settings exactly as the renderer resolved them before.
//
// Runs after `pnpm build`, like the other tests in this directory: the
// binding imports the built viewport module, the same one read here.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  insets,
  updateViewport,
  viewport,
} from '../../dist/src/sdk/viewport.js';
import { Config } from '../../dist/src/core/config.js';
import { bindTVViewport } from '../../hosts/nativescript/tv-viewport.mjs';

const zero = { top: 0, right: 0, bottom: 0, left: 0 };

/** A NativeScript root that records what is registered on it. */
function fakeRoot(native) {
  const listeners = new Map();
  return {
    ...native,
    listeners,
    on(name, fn) {
      listeners.set(name, fn);
    },
    off(name, fn) {
      if (listeners.get(name) === fn) listeners.delete(name);
    },
  };
}

/** `android.*` as the binding reads it: API 36, insets per type mask. */
function fakeAndroid({ width, height, bars = zero, cutout = zero }) {
  const STATUS_BARS = 1;
  const NAVIGATION_BARS = 2;
  const CUTOUT = 128;
  const byType = {
    [STATUS_BARS]: { ...zero, top: bars.top },
    [NAVIGATION_BARS]: { ...bars, top: 0 },
    [CUTOUT]: cutout,
  };
  globalThis.android = {
    provider: { Settings: { Global: { getFloat: () => 1 } } },
  };
  globalThis.androidx = {
    core: {
      view: {
        ViewCompat: {
          getRootWindowInsets: (view) => view.getRootWindowInsets(),
        },
        WindowInsetsCompat: {
          Type: {
            statusBars: () => STATUS_BARS,
            navigationBars: () => NAVIGATION_BARS,
            captionBar: () => 4,
            ime: () => 8,
            systemGestures: () => 16,
            mandatorySystemGestures: () => 32,
            tappableElement: () => 64,
            displayCutout: () => CUTOUT,
          },
        },
      },
    },
  };
  return {
    android: {
      getWidth: () => width,
      getHeight: () => height,
      getContext: () => ({ getContentResolver: () => ({}) }),
      getRootWindowInsets: () => ({
        getInsets: (mask) => byType[mask] ?? zero,
      }),
    },
  };
}

const noSettings = () => ({});

/**
 * `NSNotificationCenter.defaultCenter` as tvOS has it, with the observers it
 * holds, and Reduce Motion at `reduced`.
 */
function fakeTVOS(reduced = false) {
  const observers = new Map();
  const mainQueue = {};
  const settings = { reduced };
  globalThis.UIAccessibilityIsReduceMotionEnabled = () => settings.reduced;
  globalThis.UIAccessibilityReduceMotionStatusDidChangeNotification =
    'UIAccessibilityReduceMotionStatusDidChangeNotification';
  globalThis.NSOperationQueue = { mainQueue };
  globalThis.NSNotificationCenter = {
    defaultCenter: {
      addObserverForNameObjectQueueUsingBlock(name, _object, queue, block) {
        assert.equal(queue, mainQueue);
        const token = {};
        observers.set(token, { name, block });
        return token;
      },
      removeObserver(token) {
        assert.equal(observers.delete(token), true);
      },
    },
  };
  return {
    settings,
    names: () => [...observers.values()].map(({ name }) => name),
    post(name) {
      for (const observer of [...observers.values()])
        if (observer.name === name) observer.block({ name });
    },
  };
}

test('Android TV reports the window insets in scene units and keeps the scene', () => {
  Config.rendererOptions = {};
  const root = fakeRoot(
    fakeAndroid({
      width: 3840,
      height: 2160,
      bars: { top: 0, right: 0, bottom: 96, left: 0 },
    }),
  );
  let observed = false;
  const stop = bindTVViewport(root, 'android-tv', noSettings, () => {
    observed = true;
    return () => {};
  });

  const v = viewport();
  assert.equal(v.width, 1920);
  assert.equal(v.height, 1080);
  // What the Android TV platform resolves for a 4K surface: 2 pixels a unit.
  assert.equal(v.scale, 2);
  assert.equal(v.framebufferWidth, 3840);
  assert.deepEqual(v.insets.systemBars, { ...zero, bottom: 48 });
  assert.deepEqual(v.safeArea, { ...zero, bottom: 48 });
  // What a TV measures is its overscan margin.
  assert.deepEqual(v.insets.overscan, { ...zero, bottom: 48 });
  assert.deepEqual(v.insets.displayCutout, zero);
  assert.deepEqual(v.insets.ime, zero);
  // The renderer settings are the app's: not written, so not changed.
  assert.deepEqual(Config.rendererOptions, {});
  // One layout listener; no UIKit observer, no orientation or keyboard.
  assert.deepEqual([...root.listeners.keys()], ['layoutChanged']);
  assert.equal(observed, false);
  stop();
  assert.equal(root.listeners.size, 0);
});

test('Android TV with the emulator zero insets reports a zero safe area', () => {
  Config.rendererOptions = {};
  const stop = bindTVViewport(
    fakeRoot(fakeAndroid({ width: 1920, height: 1080 })),
    'android-tv',
    noSettings,
  );
  assert.deepEqual(viewport().insets.safeArea, zero);
  assert.equal(viewport().scale, 1);
  stop();
});

test('an app design size and pixel ratio are the units of the insets', () => {
  // A 1280x720 design on a 1080p panel: 1.5 pixels a unit.
  const settings = { appWidth: 1280, appHeight: 720 };
  Config.rendererOptions = settings;
  const stop = bindTVViewport(
    fakeRoot(
      fakeAndroid({
        width: 1920,
        height: 1080,
        bars: { top: 30, right: 0, bottom: 0, left: 60 },
      }),
    ),
    'android-tv',
    () => Config.rendererOptions,
  );
  assert.equal(viewport().width, 1280);
  assert.equal(viewport().height, 720);
  assert.equal(viewport().scale, 1.5);
  assert.deepEqual(viewport().safeArea, {
    top: 20,
    right: 0,
    bottom: 0,
    left: 40,
  });
  assert.deepEqual(insets('overscan'), viewport().safeArea);
  assert.deepEqual(Config.rendererOptions, { appWidth: 1280, appHeight: 720 });
  stop();

  // An app that names its own ratio draws at it, whatever the surface.
  Config.rendererOptions = { devicePhysicalPixelRatio: 1 };
  const again = bindTVViewport(
    fakeRoot(fakeAndroid({ width: 3840, height: 2160 })),
    'android-tv',
    () => Config.rendererOptions,
  );
  assert.equal(viewport().scale, 1);
  again();
});

test('tvOS reports the overscan safe area and follows UIKit changes', () => {
  Config.rendererOptions = {};
  const tvos = fakeTVOS();
  const ios = {
    bounds: { size: { width: 1920, height: 1080 } },
    safeAreaInsets: { top: 60, right: 80, bottom: 60, left: 80 },
  };
  const root = fakeRoot({ ios });
  let onInsets;
  let released = false;
  const stop = bindTVViewport(root, 'apple-tv', noSettings, (view, update) => {
    assert.equal(view, ios);
    onInsets = update;
    return () => {
      released = true;
    };
  });

  assert.equal(viewport().width, 1920);
  assert.equal(viewport().height, 1080);
  // No window ratio here: the renderer's default of 1.
  assert.equal(viewport().scale, 1);
  assert.deepEqual(viewport().safeArea, {
    top: 60,
    right: 80,
    bottom: 60,
    left: 80,
  });
  assert.deepEqual(viewport().insets.systemBars, zero);
  assert.deepEqual(insets('overscan'), viewport().safeArea);
  assert.deepEqual(Config.rendererOptions, {});

  ios.safeAreaInsets = { top: 0, right: 0, bottom: 0, left: 0 };
  onInsets();
  assert.deepEqual(viewport().safeArea, zero);

  assert.deepEqual([...root.listeners.keys()], ['layoutChanged']);
  assert.deepEqual(tvos.names(), [
    'UIAccessibilityReduceMotionStatusDidChangeNotification',
  ]);
  stop();
  assert.equal(released, true);
  assert.equal(root.listeners.size, 0);
  assert.deepEqual(tvos.names(), []);
});

test('tvOS follows a Reduce Motion change, which comes without a layout', () => {
  // Before, the binding read the setting on layout only: switching it in
  // Settings while the app ran changed nothing until the next layout.
  Config.rendererOptions = {};
  const tvos = fakeTVOS(false);
  const root = fakeRoot({
    ios: {
      bounds: { size: { width: 1920, height: 1080 } },
      safeAreaInsets: { top: 60, right: 80, bottom: 60, left: 80 },
    },
  });
  const stop = bindTVViewport(root, 'apple-tv', noSettings, () => () => {});
  assert.equal(viewport().reducedMotion, false);
  tvos.settings.reduced = true;
  tvos.post('UIAccessibilityReduceMotionStatusDidChangeNotification');
  assert.equal(viewport().reducedMotion, true);
  tvos.settings.reduced = false;
  tvos.post('UIAccessibilityReduceMotionStatusDidChangeNotification');
  assert.equal(viewport().reducedMotion, false);
  stop();
  assert.deepEqual(tvos.names(), []);
  tvos.settings.reduced = true;
  tvos.post('UIAccessibilityReduceMotionStatusDidChangeNotification');
  assert.equal(viewport().reducedMotion, false);
});

test('tvOS reports the ratio the renderer draws at', () => {
  fakeTVOS();
  const root = () =>
    fakeRoot({
      ios: {
        bounds: { size: { width: 1920, height: 1080 } },
        safeAreaInsets: { top: 60, right: 80, bottom: 60, left: 80 },
      },
    });
  const bind = () =>
    bindTVViewport(
      root(),
      'apple-tv',
      () => Config.rendererOptions,
      () => () => {},
    );
  try {
    // An Apple TV 4K: the polyfill's devicePixelRatio is the screen's scale,
    // which the renderer takes when the app names no ratio.
    globalThis.window = { devicePixelRatio: 2 };
    Config.rendererOptions = {};
    let stop = bind();
    assert.equal(viewport().scale, 2);
    assert.equal(viewport().framebufferWidth, 3840);
    // The safe area stays in scene units.
    assert.deepEqual(viewport().safeArea, {
      top: 60,
      right: 80,
      bottom: 60,
      left: 80,
    });
    stop();

    // The app's own ratio wins, as it does in the renderer.
    Config.rendererOptions = { devicePhysicalPixelRatio: 1 };
    stop = bind();
    assert.equal(viewport().scale, 1);
    stop();

    // A ratio the renderer would not take falls back to 1.
    globalThis.window = { devicePixelRatio: 0 };
    Config.rendererOptions = {};
    stop = bind();
    assert.equal(viewport().scale, 1);
    stop();
  } finally {
    delete globalThis.window;
  }
});

test('a layout pass before the view is measured publishes nothing', () => {
  Config.rendererOptions = {};
  const before = viewport();
  const stop = bindTVViewport(
    fakeRoot(fakeAndroid({ width: 0, height: 0 })),
    'android-tv',
    noSettings,
  );
  assert.equal(viewport(), before);
  stop();
});

test('a fixed scene is described, never resized or reconfigured', () => {
  Config.rendererOptions = {};
  const resized = [];
  const scene = { resize: (...size) => resized.push(size) };
  updateViewport(
    {
      width: 1920,
      height: 1080,
      scale: 3,
      safeArea: zero,
      keyboardInset: 0,
      reducedMotion: false,
      fixedScene: true,
    },
    scene,
  );
  assert.equal(viewport().scale, 3);
  assert.deepEqual(resized, []);
  assert.deepEqual(Config.rendererOptions, {});
});
