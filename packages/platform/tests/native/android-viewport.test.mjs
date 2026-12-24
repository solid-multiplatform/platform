// The Android phone viewport binding: insets from the root's inset dispatch,
// size from its layout, and the keyboard published once per animation with
// the system's end state, duration and curve (WindowInsetsAnimationCompat),
// never a step ahead of the animation and never per frame.
//
// Before, one OnGlobalLayoutListener re-read every inset (about 30 JNI calls)
// on every layout of the window, and the keyboard was a step change with no
// timing: content jumped while the keyboard slid.
//
// Runs after `pnpm build`, like the other tests in this directory.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  insets,
  keyboard,
  keyboardAnimation,
  updateViewport,
} from '../../dist/src/sdk/viewport.js';
import { bindAndroidInsets } from '../../hosts/nativescript/android-insets.mjs';
import { sampleInterpolator } from '../../hosts/nativescript/android-ime.mjs';

const TYPES = {
  statusBars: 1,
  navigationBars: 2,
  captionBar: 4,
  ime: 8,
  systemGestures: 16,
  mandatorySystemGestures: 32,
  tappableElement: 64,
  displayCutout: 128,
};
const DISPATCH_MODE_STOP = 0;
const zero = { top: 0, right: 0, bottom: 0, left: 0 };

/**
 * A phone at density 2 whose window insets are `window` (pixels per type),
 * with AndroidX faked: every root-insets read is counted, and the
 * animation callback registered on the root view is kept.
 */
function phone() {
  const window = {
    [TYPES.statusBars]: { ...zero, top: 96 },
    [TYPES.navigationBars]: { ...zero, bottom: 48 },
  };
  const state = { reads: 0, callback: undefined, mode: undefined, scale: 1 };
  globalThis.android = {
    provider: {
      Settings: {
        Global: {
          getFloat: (_resolver, name, fallback) =>
            name === 'animator_duration_scale' ? state.scale : fallback,
        },
      },
    },
  };
  class Callback {
    constructor(mode) {
      state.mode = mode;
    }
    static DISPATCH_MODE_STOP = DISPATCH_MODE_STOP;
    static extend(name, methods) {
      state.className = name;
      class Extended extends Callback {}
      Object.assign(Extended.prototype, methods);
      return Extended;
    }
  }
  globalThis.androidx = {
    core: {
      view: {
        ViewCompat: {
          getRootWindowInsets() {
            state.reads++;
            return {
              getInsets: (type) => ({ ...zero, ...window[type] }),
            };
          },
          setWindowInsetsAnimationCallback(view, callback) {
            assert.equal(view, root.android);
            state.callback = callback;
          },
        },
        WindowInsetsCompat: {
          Type: Object.fromEntries(
            Object.entries(TYPES).map(([name, mask]) => [name, () => mask]),
          ),
        },
        WindowInsetsAnimationCompat: { Callback },
      },
    },
  };
  const listeners = new Map();
  let size = { width: 400, height: 800 };
  const root = {
    android: {
      getContext: () => ({ getContentResolver: () => ({}) }),
    },
    androidOverflowEdge: 'ignore',
    getActualSize: () => size,
    on(name, fn) {
      listeners.set(name, fn);
    },
    off(name, fn) {
      if (listeners.get(name) === fn) listeners.delete(name);
    },
  };
  const published = [];
  return {
    root,
    state,
    published,
    listeners,
    /** The system's insets, in pixels: the keyboard's height. */
    setIme(px) {
      window[TYPES.ime] = { ...zero, bottom: px };
    },
    resize(next) {
      size = next;
    },
    /** An inset dispatch reaching the root. */
    dispatch: () => listeners.get('androidOverflowInset')(),
    layout: () => listeners.get('layoutChanged')(),
    bind() {
      return bindAndroidInsets(root, {
        density: () => 2,
        publish(input) {
          published.push(input);
          updateViewport(input);
        },
      });
    },
  };
}

/** A WindowInsetsAnimationCompat as the system passes it to the callback. */
function animation(type, { duration = 285, interpolator = null } = {}) {
  return {
    getTypeMask: () => type,
    getDurationMillis: () => duration,
    getInterpolator: () => interpolator,
  };
}

const squared = { getInterpolation: (t) => t * t };

test('the root passes every inset dispatch on and the callback stops there', () => {
  const device = phone();
  const binding = device.bind();
  assert.equal(device.root.androidOverflowEdge, 'dont-apply');
  assert.equal(device.state.mode, DISPATCH_MODE_STOP);
  assert.equal(
    device.state.className,
    'org.solidmultiplatform.ImeAnimationCallback',
  );
  assert.deepEqual([...device.listeners.keys()].sort(), [
    'androidOverflowInset',
    'layoutChanged',
  ]);
  // The window as it is at bind time, every kind in scene units.
  assert.equal(device.published.length, 1);
  const [first] = device.published;
  assert.deepEqual(first.insets.statusBars, { ...zero, top: 48 });
  assert.deepEqual(first.insets.navigationBars, { ...zero, bottom: 24 });
  assert.deepEqual(first.keyboard, { height: 0 });
  assert.equal(first.scale, 2);
  assert.equal(first.width, 400);

  binding.dispose();
  assert.equal(device.listeners.size, 0);
  assert.equal(device.state.callback, null);
  assert.equal(device.root.androidOverflowEdge, 'ignore');
});

test('a layout that keeps the size reads no inset', () => {
  const device = phone();
  const binding = device.bind();
  const reads = device.state.reads;
  const count = device.published.length;
  for (let i = 0; i < 60; i++) device.layout();
  assert.equal(device.state.reads - reads, 0);
  assert.equal(device.published.length, count);

  // A rotation: the new size, and the insets read once with it.
  device.resize({ width: 800, height: 400 });
  device.layout();
  assert.equal(device.state.reads - reads, 1);
  assert.equal(device.published.at(-1).width, 800);
  binding.dispose();
});

test('the keyboard is published with its animation, once, at onStart', () => {
  const device = phone();
  const binding = device.bind();
  const callback = device.state.callback;
  const show = animation(TYPES.ime, { duration: 285, interpolator: squared });

  callback.onPrepare(show);
  // The end state is dispatched before the animation starts.
  device.setIme(600);
  device.dispatch();
  const held = device.published.at(-1);
  assert.deepEqual(held.keyboard, { height: 0 }, 'the keyboard is held');
  assert.deepEqual(held.insets.statusBars, { ...zero, top: 48 });

  const reads = device.state.reads;
  const count = device.published.length;
  const bounds = {};
  assert.equal(callback.onStart(show, bounds), bounds);
  assert.equal(device.state.reads, reads, 'onStart reads no inset');
  assert.equal(device.published.length, count + 1);
  const started = device.published.at(-1).keyboard;
  assert.equal(started.height, 300);
  assert.equal(started.animation.duration, 285);
  assert.ok(Math.abs(started.animation.easing(0.5) - 0.25) <= 0.01);
  // What the scene reads.
  assert.equal(keyboard().height, 300);
  assert.equal(keyboard().animation.duration, 285);
  assert.ok(keyboardAnimation().duration > 0);
  assert.deepEqual(insets('ime'), { ...zero, bottom: 300 });

  // The frames are the renderer's: nothing is published for them.
  const insetsArg = {};
  for (let i = 0; i < 10; i++) {
    assert.equal(callback.onProgress(insetsArg, []), insetsArg);
  }
  callback.onEnd(show);
  assert.equal(device.published.length, count + 1);

  // Hiding: the same, back to 0.
  const hide = animation(TYPES.ime, { duration: 250 });
  callback.onPrepare(hide);
  device.setIme(0);
  device.dispatch();
  assert.equal(device.published.at(-1).keyboard.height, 300);
  callback.onStart(hide, bounds);
  assert.equal(device.published.at(-1).keyboard.height, 0);
  assert.equal(device.published.at(-1).keyboard.animation.duration, 250);
  // No interpolator: linear.
  assert.equal(device.published.at(-1).keyboard.animation.easing, 'linear');
  callback.onEnd(hide);
  binding.dispose();
});

test('an older animation never releases a newer hold', () => {
  const device = phone();
  const binding = device.bind();
  const callback = device.state.callback;
  const a = animation(TYPES.ime);
  const b = animation(TYPES.ime);
  callback.onPrepare(a);
  callback.onPrepare(b);
  callback.onEnd(a);
  device.setIme(500);
  device.dispatch();
  assert.ok(device.published.every((input) => input.keyboard.height === 0));
  callback.onStart(a, {});
  assert.ok(device.published.every((input) => input.keyboard.height === 0));
  callback.onStart(b, {});
  assert.equal(device.published.at(-1).keyboard.height, 250);
  callback.onEnd(b);
  binding.dispose();
});

test('a change while the animation runs is published when it ends', () => {
  const device = phone();
  const binding = device.bind();
  const callback = device.state.callback;
  const show = animation(TYPES.ime);
  callback.onPrepare(show);
  device.setIme(600);
  device.dispatch();
  callback.onStart(show, {});
  // A suggestion strip appears while the keyboard slides.
  device.setIme(700);
  device.dispatch();
  assert.equal(device.published.at(-1).keyboard.height, 300);
  callback.onEnd(show);
  assert.deepEqual(device.published.at(-1).keyboard, { height: 350 });
  binding.dispose();
});

test('with no dispatch before onStart, the end state is read there', () => {
  const device = phone();
  const binding = device.bind();
  const callback = device.state.callback;
  const show = animation(TYPES.ime);
  callback.onPrepare(show);
  device.setIme(400);
  const reads = device.state.reads;
  callback.onStart(show, {});
  assert.equal(device.state.reads - reads, 1);
  assert.equal(device.published.at(-1).keyboard.height, 200);
  callback.onEnd(show);
  binding.dispose();
});

test('a change with no animation is published at once', () => {
  const device = phone();
  const binding = device.bind();
  // Animations off, a rotation with the keyboard up, a hardware keyboard.
  device.setIme(560);
  device.dispatch();
  assert.deepEqual(device.published.at(-1).keyboard, { height: 280 });

  // Another kind's animation holds nothing.
  const callback = device.state.callback;
  const bars = animation(TYPES.statusBars);
  callback.onPrepare(bars);
  device.setIme(0);
  device.dispatch();
  assert.deepEqual(device.published.at(-1).keyboard, { height: 0 });
  callback.onStart(bars, {});
  callback.onEnd(bars);
  assert.deepEqual(device.published.at(-1).keyboard, { height: 0 });
  binding.dispose();
});

test('the interpolator is sampled once and followed piecewise', () => {
  let calls = 0;
  const easing = sampleInterpolator({
    getInterpolation: (t) => {
      calls++;
      return t * t;
    },
  });
  assert.equal(calls, 17);
  assert.equal(easing(0), 0);
  assert.equal(easing(1), 1);
  assert.equal(easing(0.5), 0.25);
  assert.ok(Math.abs(easing(0.3) - 0.09) <= 0.01);
  for (let i = 0; i < 100; i++) easing(i / 100);
  assert.equal(calls, 17);
});

test('a hide that interrupts the show lands on the hide, once', () => {
  const device = phone();
  const binding = device.bind();
  const callback = device.state.callback;
  const show = animation(TYPES.ime, { duration: 285, interpolator: squared });
  callback.onPrepare(show);
  device.setIme(600);
  device.dispatch();
  callback.onStart(show, {});
  assert.equal(keyboard().height, 300);
  // Back while the keyboard is still rising: the system starts the hide
  // before the show has ended, and ends the show late.
  const hide = animation(TYPES.ime, { duration: 250 });
  callback.onPrepare(hide);
  device.setIme(0);
  device.dispatch();
  assert.equal(keyboard().height, 300, 'held until the hide starts');
  const count = device.published.length;
  callback.onEnd(show);
  assert.equal(
    device.published.length,
    count,
    'the late end publishes nothing',
  );
  callback.onStart(hide, {});
  assert.equal(keyboard().height, 0);
  assert.equal(keyboard().animation.duration, 250);
  callback.onEnd(hide);
  assert.equal(device.published.at(-1).keyboard.height, 0);
  assert.equal(device.published.length, count + 1);
  binding.dispose();
});

test('an animation that ends without starting releases its hold', () => {
  const device = phone();
  const binding = device.bind();
  const callback = device.state.callback;
  const cancelled = animation(TYPES.ime);
  callback.onPrepare(cancelled);
  device.setIme(600);
  device.dispatch();
  assert.equal(keyboard().height, 0);
  // Cancelled before its first frame: the system ends it, never starts it.
  callback.onEnd(cancelled);
  assert.deepEqual(device.published.at(-1).keyboard, { height: 300 });
  // Nothing is held any more: a change with no animation shows at once.
  device.setIme(0);
  device.dispatch();
  assert.deepEqual(device.published.at(-1).keyboard, { height: 0 });
  assert.equal(keyboard().height, 0);
  binding.dispose();
});

test('a rotation during the animation publishes the size, the keyboard stays held', () => {
  const device = phone();
  const binding = device.bind();
  const callback = device.state.callback;
  const show = animation(TYPES.ime);
  callback.onPrepare(show);
  device.setIme(600);
  device.resize({ width: 800, height: 400 });
  device.layout();
  assert.equal(device.published.at(-1).width, 800);
  assert.equal(device.published.at(-1).keyboard.height, 0);
  callback.onStart(show, {});
  assert.equal(device.published.at(-1).keyboard.height, 300);
  assert.equal(device.published.at(-1).keyboard.animation.duration, 285);
  callback.onEnd(show);
  binding.dispose();
});

test('the keyboard moves at the animator duration scale', () => {
  // Android reports the unscaled duration (285 ms on API 36 at every
  // scale) and runs the animation scaled: at 0 (Remove animations) the
  // keyboard moves at once.
  const device = phone();
  const binding = device.bind();
  const callback = device.state.callback;
  const cycle = (px) => {
    const run = animation(TYPES.ime, { duration: 285 });
    callback.onPrepare(run);
    device.setIme(px);
    device.dispatch();
    callback.onStart(run, {});
    callback.onEnd(run);
    return device.published.at(-1);
  };
  device.state.scale = 2;
  assert.equal(cycle(600).keyboard.animation.duration, 570);
  assert.equal(keyboardAnimation().duration > 285, true);
  device.state.scale = 0;
  const hidden = cycle(0);
  assert.equal(hidden.reducedMotion, true);
  assert.equal(keyboard().height, 0);
  assert.equal(keyboard().animation, undefined, 'a step, as the keyboard');
  device.state.scale = 0.5;
  assert.equal(cycle(600).keyboard.animation.duration, 142.5);
  binding.dispose();
});
