/**
 * The window's insets as a view sees them, in logical units: the system bars,
 * the display cutout, both together (the safe area) and the keyboard.
 *
 * Read through AndroidX's `WindowInsetsCompat`, which is `WindowInsets.Type`
 * from Android 11 and the system-window insets before it, so every supported
 * SDK reports them. `undefined` until the view is attached to a window.
 *
 * The keyboard is measured from the bottom of the window, as the system
 * reports it: it includes the navigation bar it covers. The room to keep
 * clear at the bottom is the larger of it and the safe area's, not their sum.
 */
export function readAndroidInsets(view, scale) {
  const insets = androidx.core.view.ViewCompat.getRootWindowInsets(view);
  if (!insets) return undefined;
  const types = androidx.core.view.WindowInsetsCompat.Type;
  const edges = (type) => {
    const of = insets.getInsets(type);
    return {
      top: of.top / scale,
      right: of.right / scale,
      bottom: of.bottom / scale,
      left: of.left / scale,
    };
  };
  return {
    safeArea: edges(types.systemBars() | types.displayCutout()),
    systemBars: edges(types.systemBars()),
    displayCutout: edges(types.displayCutout()),
    keyboardInset: insets.getInsets(types.ime()).bottom / scale,
  };
}
