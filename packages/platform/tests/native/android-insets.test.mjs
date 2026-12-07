// The Android phone host reads the window's insets through AndroidX's
// WindowInsetsCompat, per edge and per kind, on every SDK. Before, it read
// `WindowInsets.Type` behind an SDK 30 check, so Android 10 and older
// reported no inset at all: no safe area and no keyboard.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readAndroidInsets } from '../../hosts/nativescript/android-insets.mjs';

const STATUS_AND_NAVIGATION = 1;
const CUTOUT = 2;
const IME = 4;

/** A window whose insets are given per kind, in pixels. */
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
  globalThis.android = { os: { Build: { VERSION: { SDK_INT: sdk } } } };
  globalThis.androidx = {
    core: {
      view: {
        ViewCompat: {
          getRootWindowInsets: (view) =>
            view.attached
              ? {
                  // As the platform does: the union of the kinds asked for.
                  getInsets: (types) =>
                    [STATUS_AND_NAVIGATION, CUTOUT, IME]
                      .filter((type) => types & type)
                      .map((type) => rect(...(byType[type] ?? [])))
                      .reduce(max, rect()),
                }
              : null,
        },
        WindowInsetsCompat: {
          Type: {
            systemBars: () => STATUS_AND_NAVIGATION,
            displayCutout: () => CUTOUT,
            ime: () => IME,
          },
        },
      },
    },
  };
}

test('each kind of inset is reported per edge, in logical units', () => {
  // Landscape, three-button navigation on the right, the camera on the left.
  device(36, {
    [STATUS_AND_NAVIGATION]: [48, 96, 0, 0],
    [CUTOUT]: [0, 0, 0, 136],
  });
  assert.deepEqual(readAndroidInsets({ attached: true }, 2), {
    safeArea: { top: 24, right: 48, bottom: 0, left: 68 },
    systemBars: { top: 24, right: 48, bottom: 0, left: 0 },
    displayCutout: { top: 0, right: 0, bottom: 0, left: 68 },
    keyboardInset: 0,
  });
});

test('the keyboard is measured from the bottom of the window', () => {
  device(36, {
    [STATUS_AND_NAVIGATION]: [136, 0, 63, 0],
    [IME]: [0, 0, 840, 0],
  });
  const insets = readAndroidInsets({ attached: true }, 2.625);
  assert.equal(insets.keyboardInset, 320);
  // The bars are not part of it, and it is not part of the safe area.
  assert.equal(insets.safeArea.bottom, 24);
});

test('Android 10 and older report their insets too', () => {
  device(29, { [STATUS_AND_NAVIGATION]: [63, 0, 126, 0], [IME]: [0, 0, 900] });
  assert.deepEqual(readAndroidInsets({ attached: true }, 3), {
    safeArea: { top: 21, right: 0, bottom: 42, left: 0 },
    systemBars: { top: 21, right: 0, bottom: 42, left: 0 },
    displayCutout: { top: 0, right: 0, bottom: 0, left: 0 },
    keyboardInset: 300,
  });
});

test('a view that is not attached has no insets yet', () => {
  device(36, {});
  assert.equal(readAndroidInsets({ attached: false }, 2), undefined);
});
