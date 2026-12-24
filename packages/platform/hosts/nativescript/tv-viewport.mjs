import { readAndroidInsets } from './android-insets.mjs';
import {
  updateViewport,
  zeroInsets,
} from '@solid-multiplatform/platform/viewport';
import { tvBackingScale } from '../android-tv/scale.mjs';

/**
 * Reports a TV's viewport: the scene's design size, which the renderer
 * settings fix, and the host's safe area in those units. Unlike the phone
 * binding it never resizes the scene or writes the renderer settings, so a TV
 * app is scaled exactly as before; and it has no keyboard or rotation to
 * follow.
 *
 * `target` is `android-tv` or `apple-tv`. `settings` returns the renderer
 * settings the scene is created from (`Config.rendererOptions`). `observe`
 * (tvOS) calls back when UIKit changes the view's safe area, as the phone
 * binding's observer does.
 *
 * Registered: the root's `layoutChanged` event, and on tvOS the safe-area
 * observer view and the Reduce Motion notification, which a settings change
 * posts without a layout. They fire on layout or that change only; nothing
 * runs while the scene is idle.
 */
export function bindTVViewport(root, target, settings, observe) {
  const update = () => {
    const measured =
      target === 'android-tv' ? measureAndroid(root) : measureApple(root);
    if (measured === undefined) return;
    const options = settings() ?? {};
    const width = options.appWidth ?? 1920;
    const height = options.appHeight ?? 1080;
    const logical = options.deviceLogicalPixelRatio ?? 1;
    // The ratio the renderer draws at: the app's own, or the default the
    // target's platform resolves (Android TV fits the surface; tvOS takes
    // the window's devicePixelRatio, the screen's scale, as the renderer's
    // settings do, else 1). Viewport scale counts device pixels per scene
    // unit.
    const physical =
      options.devicePhysicalPixelRatio ??
      (target === 'android-tv'
        ? tvBackingScale(
            measured.width,
            measured.height,
            width,
            height,
            logical,
          )
        : windowPixelRatio());
    // Host units (Android pixels, UIKit points) per scene unit. The scene
    // fills the view from its top-left corner; a different aspect ratio
    // leaves a strip on the right or at the bottom, which the inset covers.
    const fit = Math.min(measured.width / width, measured.height / height);
    const spareX = measured.width - width * fit;
    const spareY = measured.height - height * fit;
    const toScene = (insets) => ({
      top: insets.top / fit,
      right: Math.max(0, insets.right - spareX) / fit,
      bottom: Math.max(0, insets.bottom - spareY) / fit,
      left: insets.left / fit,
    });
    updateViewport({
      width,
      height,
      scale: physical * logical,
      safeArea: toScene(measured.safeArea),
      // The safe area a TV measures is its overscan margin.
      insets: { overscan: toScene(measured.safeArea) },
      systemBars: toScene(measured.systemBars),
      displayCutout: toScene(measured.displayCutout),
      keyboardInset: 0,
      reducedMotion: measured.reducedMotion,
      fixedScene: true,
    });
  };
  const release =
    target === 'apple-tv' ? observeApple(root.ios, update, observe) : () => {};
  root.on('layoutChanged', update);
  update();
  return () => {
    root.off('layoutChanged', update);
    release();
  };
}

/** tvOS: `observe`'s safe-area observer, and Reduce Motion changes. */
function observeApple(view, update, observe) {
  const stopSafeArea = observe(view, update);
  const center = NSNotificationCenter.defaultCenter;
  const token = center.addObserverForNameObjectQueueUsingBlock(
    UIAccessibilityReduceMotionStatusDidChangeNotification,
    null,
    NSOperationQueue.mainQueue,
    () => update(),
  );
  return () => {
    center.removeObserver(token);
    stopSafeArea();
  };
}

const largest = (...all) => ({
  top: Math.max(...all.map((insets) => insets.top)),
  right: Math.max(...all.map((insets) => insets.right)),
  bottom: Math.max(...all.map((insets) => insets.bottom)),
  left: Math.max(...all.map((insets) => insets.left)),
});

/** `window.devicePixelRatio` when positive, else 1: the renderer's default. */
function windowPixelRatio() {
  const ratio = globalThis.window?.devicePixelRatio;
  return ratio > 0 ? ratio : 1;
}

const edges = (insets) => ({
  top: insets.top,
  right: insets.right,
  bottom: insets.bottom,
  left: insets.left,
});

/** The root's size and window insets in pixels, as Android reports them. */
function measureAndroid(root) {
  const view = root.android;
  const width = view?.getWidth();
  const height = view?.getHeight();
  if (!(width > 0 && height > 0)) return undefined;
  const kinds = readAndroidInsets(view, 1);
  const systemBars = kinds
    ? largest(kinds.statusBars, kinds.navigationBars, kinds.captionBar)
    : zeroInsets;
  const displayCutout = kinds?.displayCutout ?? zeroInsets;
  const safeArea = largest(systemBars, displayCutout);
  const reducedMotion =
    android.provider.Settings.Global.getFloat(
      view.getContext().getContentResolver(),
      'animator_duration_scale',
      1,
    ) === 0;
  return { width, height, safeArea, systemBars, displayCutout, reducedMotion };
}

/** The root's size and safe area in points, as UIKit reports them. */
function measureApple(root) {
  const view = root.ios;
  const size = view?.bounds.size;
  if (!(size?.width > 0 && size.height > 0)) return undefined;
  // A TV has no bars or cutout: its safe area is the overscan margin.
  return {
    width: size.width,
    height: size.height,
    safeArea: edges(view.safeAreaInsets),
    systemBars: zeroInsets,
    displayCutout: zeroInsets,
    reducedMotion: UIAccessibilityIsReduceMotionEnabled(),
  };
}
