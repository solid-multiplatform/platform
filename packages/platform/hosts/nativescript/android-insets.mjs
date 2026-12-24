import { zeroInsets } from '@solid-multiplatform/platform/viewport';
import { createImeAnimationCallback } from './android-ime.mjs';

/** The AndroidX inset types the scene has a kind for, by the kind's name. */
const KINDS = [
  'statusBars',
  'navigationBars',
  'captionBar',
  'displayCutout',
  'systemGestures',
  'mandatorySystemGestures',
  'tappableElement',
  'ime',
];

/**
 * The window's insets as a view sees them, one entry per kind, each read
 * through its own `WindowInsetsCompat.Type` and divided by `density`.
 *
 * AndroidX reports `WindowInsets.Type` from Android 11 and derives the kinds
 * from the system-window insets before it, so every supported SDK reports
 * them. `undefined` until the view is attached to a window.
 *
 * `ime` is measured from the bottom of the window, as the system reports it:
 * it includes the navigation bar it covers. The room to keep clear at the
 * bottom is the larger of it and the safe area's, not their sum.
 */
export function readAndroidInsets(view, density) {
  const insets = androidx.core.view.ViewCompat.getRootWindowInsets(view);
  if (!insets) return undefined;
  const types = androidx.core.view.WindowInsetsCompat.Type;
  const read = {};
  for (const kind of KINDS) {
    const of = insets.getInsets(types[kind]());
    read[kind] = {
      top: of.top / density,
      right: of.right / density,
      bottom: of.bottom / density,
      left: of.left / density,
    };
  }
  return read;
}

/**
 * Publishes an Android phone's window: its size from the root's
 * `layoutChanged` event, its insets from each inset dispatch the root
 * receives (`androidOverflowInset`), and the keyboard with the system's own
 * animation of it (`android-ime.mjs`).
 *
 * `density()` is device pixels per scene unit; `publish` takes a
 * `ViewportInput`. Returns `refresh`, which measures and reads everything
 * again, and `dispose`.
 *
 * Registered: the two root events and the root view's insets-animation
 * callback. An inset dispatch is a system event (rotation, bars, keyboard,
 * cutout); a layout that leaves the size alone reads nothing. Nothing runs
 * while the scene is idle.
 */
export function bindAndroidInsets(root, { density, publish }) {
  const view = root.android;
  let size;
  let kinds = {};
  let keyboard = { height: 0 };
  let reducedMotion = false;
  const send = () => {
    if (size === undefined) return;
    publish({
      width: size.width,
      height: size.height,
      scale: density(),
      safeArea: zeroInsets,
      insets: kinds,
      keyboard,
      reducedMotion,
    });
  };
  const ime = createImeAnimationCallback({
    read: () => readAndroidInsets(view, density())?.ime.bottom,
    publish(next) {
      keyboard = next;
      send();
    },
  });
  /** False when the root has no size yet, or keeps the one published. */
  const measure = () => {
    // A rotation can deliver a layout before the new bounds exist, and
    // NativeScript returns undefined from getActualSize until then: keep the
    // last published size rather than publishing a zero-sized one.
    const next = root.getActualSize();
    if (!(next?.width > 0 && next.height > 0)) return false;
    if (next.width === size?.width && next.height === size.height) return false;
    size = { width: next.width, height: next.height };
    return true;
  };
  const read = () => {
    const next = readAndroidInsets(view, density());
    if (next !== undefined) {
      const { ime: covered, ...rest } = next;
      kinds = rest;
      keyboard = ime.insets(covered.bottom);
    }
    // Moves to the reduced-motion service (services-u05).
    reducedMotion =
      android.provider.Settings.Global.getFloat(
        view.getContext().getContentResolver(),
        'animator_duration_scale',
        1,
      ) === 0;
  };
  const refresh = () => {
    measure();
    read();
    send();
  };
  const layoutChanged = () => {
    if (!measure()) return;
    read();
    send();
  };
  // The root receives every inset dispatch only while it is told not to
  // apply them (`dont-apply`): it then passes them on to its children
  // untouched and raises `androidOverflowInset` for each.
  root.on('androidOverflowInset', refresh);
  const overflowEdge = root.androidOverflowEdge;
  root.androidOverflowEdge = 'dont-apply';
  androidx.core.view.ViewCompat.setWindowInsetsAnimationCallback(
    view,
    ime.callback,
  );
  root.on('layoutChanged', layoutChanged);
  refresh();
  return {
    refresh,
    dispose() {
      root.off('layoutChanged', layoutChanged);
      androidx.core.view.ViewCompat.setWindowInsetsAnimationCallback(
        view,
        null,
      );
      root.androidOverflowEdge = overflowEdge;
      root.off('androidOverflowInset', refresh);
    },
  };
}
