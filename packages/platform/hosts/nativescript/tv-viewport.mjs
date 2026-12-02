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
 * observer view. Both fire on layout only; nothing runs while the scene is
 * idle.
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
    // target's platform resolves (Android TV fits the surface, tvOS draws
    // at 1). Viewport scale counts device pixels per scene unit.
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
        : 1);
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
      systemBars: toScene(measured.systemBars),
      displayCutout: toScene(measured.displayCutout),
      keyboardInset: 0,
      reducedMotion: measured.reducedMotion,
      fixedScene: true,
    });
  };
  const release = target === 'apple-tv' ? observe(root.ios, update) : () => {};
  root.on('layoutChanged', update);
  update();
  return () => {
    root.off('layoutChanged', update);
    release();
  };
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
  let systemBars = zeroInsets;
  let displayCutout = zeroInsets;
  let safeArea = zeroInsets;
  const insets = view.getRootWindowInsets();
  if (insets && android.os.Build.VERSION.SDK_INT >= 30) {
    const types = android.view.WindowInsets.Type;
    systemBars = edges(insets.getInsets(types.systemBars()));
    displayCutout = edges(insets.getInsets(types.displayCutout()));
    safeArea = edges(
      insets.getInsets(types.systemBars() | types.displayCutout()),
    );
  } else if (insets) {
    systemBars = safeArea = {
      top: insets.getSystemWindowInsetTop(),
      right: insets.getSystemWindowInsetRight(),
      bottom: insets.getSystemWindowInsetBottom(),
      left: insets.getSystemWindowInsetLeft(),
    };
  }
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
