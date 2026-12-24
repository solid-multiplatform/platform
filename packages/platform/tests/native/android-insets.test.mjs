// The Android phone host reads the window's insets through AndroidX's
// WindowInsetsCompat, per edge and per kind, each through its own type, on
// every SDK. Before, it read `WindowInsets.Type` behind an SDK 30 check, so
// Android 10 and older reported no inset at all: no safe area and no
// keyboard. Then it read three unions (bars, cutout, keyboard), so the
// status bar could not be told from the navigation bar, and the gesture and
// tappable insets were missing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readAndroidInsets } from '../../hosts/nativescript/android-insets.mjs';

// WindowInsetsCompat.Type's masks.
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

/** A window whose insets are given per type, in pixels; asks are recorded. */
function device(sdk, byType) {
  const rect = (top = 0, right = 0, bottom = 0, left = 0) => ({
    top,
    right,
    bottom,
    left,
  });
  const max = (a, b) =>
    rect(
      Math.max(a.top, b.top),
      Math.max(a.right, b.right),
      Math.max(a.bottom, b.bottom),
      Math.max(a.left, b.left),
    );
  const asked = [];
  globalThis.android = { os: { Build: { VERSION: { SDK_INT: sdk } } } };
  globalThis.androidx = {
    core: {
      view: {
        ViewCompat: {
          getRootWindowInsets: (view) =>
            view.attached
              ? {
                  // As the platform does: the union of the types asked for.
                  getInsets: (types) => {
                    asked.push(types);
                    return Object.values(TYPES)
                      .filter((type) => types & type)
                      .map((type) => rect(...(byType[type] ?? [])))
                      .reduce(max, rect());
                  },
                }
              : null,
        },
        WindowInsetsCompat: {
          Type: Object.fromEntries(
            Object.entries(TYPES).map(([name, mask]) => [name, () => mask]),
          ),
        },
      },
    },
  };
  return asked;
}

const zero = { top: 0, right: 0, bottom: 0, left: 0 };

test('each kind comes from its own type, per edge, in logical units', () => {
  // Landscape, three-button navigation on the right, the camera on the left.
  const asked = device(36, {
    [TYPES.statusBars]: [48, 0, 0, 0],
    [TYPES.navigationBars]: [0, 96, 0, 0],
    [TYPES.displayCutout]: [0, 0, 0, 136],
    [TYPES.systemGestures]: [48, 96, 0, 0],
    [TYPES.mandatorySystemGestures]: [48, 96, 0, 0],
    [TYPES.tappableElement]: [48, 96, 0, 0],
  });
  assert.deepEqual(readAndroidInsets({ attached: true }, 2), {
    statusBars: { ...zero, top: 24 },
    navigationBars: { ...zero, right: 48 },
    captionBar: zero,
    displayCutout: { ...zero, left: 68 },
    systemGestures: { ...zero, top: 24, right: 48 },
    mandatorySystemGestures: { ...zero, top: 24, right: 48 },
    tappableElement: { ...zero, top: 24, right: 48 },
    ime: zero,
  });
  // One type per read: never a union.
  assert.deepEqual(
    [...asked].sort((a, b) => a - b),
    Object.values(TYPES).sort((a, b) => a - b),
  );
});

test('gesture navigation: system gestures on the sides, nothing tappable', () => {
  device(36, {
    [TYPES.statusBars]: [63, 0, 0, 0],
    [TYPES.navigationBars]: [0, 0, 63, 0],
    [TYPES.systemGestures]: [63, 84, 63, 84],
    [TYPES.mandatorySystemGestures]: [63, 0, 63, 0],
    [TYPES.tappableElement]: [63, 0, 0, 0],
  });
  const insets = readAndroidInsets({ attached: true }, 2.625);
  assert.deepEqual(insets.systemGestures, {
    top: 24,
    right: 32,
    bottom: 24,
    left: 32,
  });
  assert.equal(insets.tappableElement.bottom, 0);
  assert.equal(insets.navigationBars.bottom, 24);
});

test('the keyboard is measured from the bottom of the window', () => {
  device(36, {
    [TYPES.statusBars]: [136, 0, 0, 0],
    [TYPES.navigationBars]: [0, 0, 63, 0],
    [TYPES.ime]: [0, 0, 840, 0],
  });
  const insets = readAndroidInsets({ attached: true }, 2.625);
  assert.deepEqual(insets.ime, { ...zero, bottom: 320 });
  // The bars are not part of it.
  assert.equal(insets.navigationBars.bottom, 24);
});

test('Android 10 and older report their insets too', () => {
  device(29, {
    [TYPES.statusBars]: [63, 0, 0, 0],
    [TYPES.navigationBars]: [0, 0, 126, 0],
    [TYPES.systemGestures]: [63, 0, 126, 0],
    [TYPES.tappableElement]: [63, 0, 126, 0],
    [TYPES.ime]: [0, 0, 900, 0],
  });
  assert.deepEqual(readAndroidInsets({ attached: true }, 3), {
    statusBars: { ...zero, top: 21 },
    navigationBars: { ...zero, bottom: 42 },
    captionBar: zero,
    displayCutout: zero,
    systemGestures: { ...zero, top: 21, bottom: 42 },
    mandatorySystemGestures: zero,
    tappableElement: { ...zero, top: 21, bottom: 42 },
    ime: { ...zero, bottom: 300 },
  });
});

test('a view that is not attached has no insets yet', () => {
  device(36, {});
  assert.equal(readAndroidInsets({ attached: false }, 2), undefined);
});
