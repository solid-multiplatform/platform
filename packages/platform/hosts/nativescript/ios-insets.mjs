/**
 * The curve UIKit moves the keyboard with (`UIViewAnimationCurve` 7, which
 * has no public definition). Provisional: calibrated against a simulator
 * trace once the trace harness lands. The one place it is defined.
 */
export const IOS_KEYBOARD_EASING = 'cubic-bezier(0.38, 0.7, 0.125, 1)';

/** `UIViewAnimationCurve` 0 to 3. */
const CURVES = ['ease-in-out', 'ease-in', 'ease-out', 'linear'];

/** An `NSNumber` from a `userInfo` dictionary, as a number. */
const numberOf = (value) => Number(value?.doubleValue ?? value ?? 0);

const edges = (insets) => ({
  top: insets.top,
  right: insets.right,
  bottom: insets.bottom,
  left: insets.left,
});

/**
 * The view's safe area and its kinds, in points. iOS measures one safe area;
 * the kinds are derived from it and the status bar:
 *
 * - `statusBars.top`: the status bar's height (0 while it is hidden).
 * - `navigationBars.bottom`: the home indicator's inset (the safe area's bottom).
 * - `displayCutout`: the sensor housing. Left and right are the safe area's
 *   (only the housing makes them); top is what the safe area keeps above the
 *   status bar (all of it while the status bar is hidden).
 * - `systemGestures`, `mandatorySystemGestures`: Notification Center from the
 *   top, Home from the bottom.
 * - `tappableElement.top`: the status bar (a tap scrolls to the top).
 */
export function readIOSInsets(view) {
  const window = view.window;
  let safeArea = edges(view.safeAreaInsets);
  if (window) {
    // The window's guide, in case the view's own lags behind it.
    const rect = view.convertRectFromView(
      window.safeAreaLayoutGuide.layoutFrame,
      window,
    );
    const bounds = view.bounds.size;
    safeArea = {
      top: Math.max(safeArea.top, rect.origin.y),
      left: Math.max(safeArea.left, rect.origin.x),
      right: Math.max(
        safeArea.right,
        bounds.width - rect.origin.x - rect.size.width,
      ),
      bottom: Math.max(
        safeArea.bottom,
        bounds.height - rect.origin.y - rect.size.height,
      ),
    };
  }
  const bar =
    window?.windowScene?.statusBarManager?.statusBarFrame.size.height ?? 0;
  const status = Math.min(bar, safeArea.top);
  const zero = { top: 0, right: 0, bottom: 0, left: 0 };
  const gestures = { ...zero, top: status, bottom: safeArea.bottom };
  return {
    safeArea,
    insets: {
      statusBars: { ...zero, top: status },
      navigationBars: { ...zero, bottom: safeArea.bottom },
      displayCutout: {
        top: Math.max(0, safeArea.top - status),
        right: safeArea.right,
        bottom: 0,
        left: safeArea.left,
      },
      systemGestures: gestures,
      mandatorySystemGestures: { ...gestures },
      tappableElement: { ...zero, top: status },
    },
  };
}

/**
 * The keyboard a `UIKeyboardWillChangeFrameNotification` announces, for
 * `view`: the height of the view's bottom it will cover, and UIKit's
 * animation towards it. The end frame is in the screen's coordinates, which
 * differ from the window's in Split View, Slide Over and Stage Manager.
 *
 * Only a docked keyboard covers anything: one whose frame reaches the view's
 * bottom (within a point). A floating or undocked iPad keyboard covers 0, as
 * `keyboardLayoutGuide` treats it by default. `undefined` without a window.
 */
export function keyboardFromNotification(userInfo, view) {
  const window = view.window;
  if (!window) return undefined;
  const frame = userInfo.objectForKey(
    UIKeyboardFrameEndUserInfoKey,
  )?.CGRectValue;
  if (!frame) return undefined;
  const screen = window.windowScene?.screen ?? window.screen;
  const rect = view.convertRectFromCoordinateSpace(
    frame,
    screen.coordinateSpace,
  );
  const bounds = view.bounds;
  const bottom = bounds.origin.y + bounds.size.height;
  const docked = rect.origin.y + rect.size.height >= bottom - 1;
  const height = docked
    ? Math.min(bounds.size.height, Math.max(0, bottom - rect.origin.y))
    : 0;
  const seconds = numberOf(
    userInfo.objectForKey(UIKeyboardAnimationDurationUserInfoKey),
  );
  if (!(seconds > 0)) return { height };
  const curve = numberOf(
    userInfo.objectForKey(UIKeyboardAnimationCurveUserInfoKey),
  );
  return {
    height,
    animation: {
      duration: seconds * 1000,
      easing: CURVES[curve] ?? IOS_KEYBOARD_EASING,
    },
  };
}

/**
 * The `softKeyboard` port: `endEditing(true)` on the view's window resigns
 * the first responder (the native field being edited), which hides the
 * keyboard and fires the field's blur.
 */
export function iosSoftKeyboard(view) {
  return {
    dismiss() {
      view.window?.endEditing(true);
    },
  };
}

/**
 * Publishes an iPhone or iPad window: its size, safe area and kinds when
 * UIKit changes the view's safe area (`observe`, the safe-area observer
 * view), and the keyboard from `UIKeyboardWillChangeFrameNotification`,
 * which also announces its hiding, with UIKit's duration and curve.
 *
 * `scale()` is device pixels per point; `publish` takes a `ViewportInput`.
 * Returns `refresh` (the status bar's visibility changes no safe area on a
 * notched phone, so its port calls it) and `dispose`.
 *
 * The colour scheme is not read here: its service is the one writer.
 */
export function bindIOSInsets(root, { scale, publish, observe }) {
  const view = root.ios;
  let keyboard = { height: 0 };
  const update = () => {
    const size = root.getActualSize();
    if (!(size?.width > 0 && size.height > 0)) return;
    const { safeArea, insets } = readIOSInsets(view);
    publish({
      width: size.width,
      height: size.height,
      scale: scale(),
      safeArea,
      insets,
      keyboard,
      // Moves to the reduced-motion service (services-u05).
      reducedMotion: UIAccessibilityIsReduceMotionEnabled(),
    });
  };
  const center = NSNotificationCenter.defaultCenter;
  const observers = [
    center.addObserverForNameObjectQueueUsingBlock(
      UIKeyboardWillChangeFrameNotification,
      null,
      NSOperationQueue.mainQueue,
      (notification) => {
        const next = keyboardFromNotification(notification.userInfo, view);
        if (next === undefined) return;
        keyboard = next;
        update();
        keyboard = { height: next.height };
      },
    ),
    center.addObserverForNameObjectQueueUsingBlock(
      UIAccessibilityReduceMotionStatusDidChangeNotification,
      null,
      NSOperationQueue.mainQueue,
      update,
    ),
  ];
  const stopObserving = observe(view, update);
  root.on('layoutChanged', update);
  update();
  return {
    refresh: update,
    dispose() {
      root.off('layoutChanged', update);
      stopObserving();
      for (const token of observers) center.removeObserver(token);
    },
  };
}
