// Key input for the scene canvas on Android TV, phones and tablets: remotes,
// keyboards, D-pads and gamepads.
//
// Android delivers a key to the view that has focus, so the canvas view's own
// `OnKeyListener` receives every key while the canvas has focus, and none
// otherwise. Android repeats a held key itself (`getRepeatCount() > 0`); the
// host raises those repeats and runs no repeat timer. No NativeScript import:
// `bindViewKeys` takes the view, and tests pass fakes.

const keys = new Map([
  [19, 'ArrowUp'],
  [20, 'ArrowDown'],
  [21, 'ArrowLeft'],
  [22, 'ArrowRight'],
  [23, 'Enter'],
  [66, 'Enter'],
  [61, 'Tab'],
  [67, 'Backspace'],
  [111, 'Escape'],
  [92, 'PageUp'],
  [93, 'PageDown'],
  [122, 'Home'],
  [123, 'End'],
  [82, 'ContextMenu'],
  [84, 'BrowserSearch'],
  [165, 'Info'],
  [166, 'ChannelUp'],
  [167, 'ChannelDown'],
  [172, 'Guide'],
  [175, 'ClosedCaptionToggle'],
  [183, 'ColorF0Red'],
  [184, 'ColorF1Green'],
  [185, 'ColorF2Yellow'],
  [186, 'ColorF3Blue'],
  [85, 'MediaPlayPause'],
  [86, 'MediaStop'],
  [87, 'MediaTrackNext'],
  [88, 'MediaTrackPrevious'],
  [89, 'MediaRewind'],
  [90, 'MediaFastForward'],
  [126, 'MediaPlay'],
  [127, 'MediaPause'],
  [130, 'MediaRecord'],
]);

/**
 * KEYCODE_0 to KEYCODE_9 as the digit, for a remote whose key map types
 * nothing with them. A keyboard's digit keys are what they type: Shift+1 is
 * `!`, as in a browser.
 */
const digit = (code) =>
  code >= 7 && code <= 16 ? String(code - 7) : undefined;

/**
 * Keys that are one action however long they are held: their native repeats
 * are dropped (a held Play/Pause must not toggle playback ten times a
 * second).
 */
const ONE_SHOT = new Set([
  82, 84, 85, 86, 87, 88, 89, 90, 126, 127, 130, 165, 172, 175, 183, 184, 185,
  186,
]);

const ACTION_DOWN = 0;
const ACTION_UP = 1;
const META_SHIFT_ON = 0x1;
const META_ALT_ON = 0x2;
const META_CTRL_ON = 0x1000;
const META_META_ON = 0x10000;
/** Every Ctrl, Alt and Meta bit, left, right and either. */
const META_COMMAND_MASK = 0x7000 | 0x32 | 0x70000;

/** The DOM key name of an Android key code the scene receives by its code. */
export const androidKey = (code) => keys.get(code) ?? digit(code);

/** KeyBridge's modifier bits (SHIFT, CTRL, ALT, META) from Android's meta state. */
export const modifiersOf = (meta) =>
  (meta & META_SHIFT_ON ? 1 : 0) |
  (meta & META_CTRL_ON ? 2 : 0) |
  (meta & META_ALT_ON ? 4 : 0) |
  (meta & META_META_ON ? 8 : 0);

/**
 * The character a key types, as its key name, as a browser names it: `a`,
 * `A` with Shift, `a` with Ctrl. Undefined for a key that types nothing.
 */
function typed(event, meta) {
  let char = event.getUnicodeChar(meta);
  // With Ctrl, Alt or Meta down most layouts type nothing: the key is named
  // for what it types without them (an AltGr character is kept).
  if (char === 0 && (meta & META_COMMAND_MASK) !== 0)
    char = event.getUnicodeChar(meta & ~META_COMMAND_MASK);
  // Control characters are no key names, and a dead key (the combining
  // accent bit makes the int negative) types nothing yet.
  return char >= 32 && char !== 127 ? String.fromCodePoint(char) : undefined;
}

/**
 * Turns the canvas view's key events into presses on `bridge` (a
 * `KeyBridge` constructed with `repeatDelay: 0`).
 *
 * @remarks
 * `key(code, event)` is the view's `OnKeyListener` and returns whether the
 * event was consumed. A key the map names, or one that types a character,
 * goes to the scene; every other code returns false, so Home, volume and
 * Back stay with the system (Back has its own dispatchers). A key is
 * consumed when a listener called `preventDefault()` on its `keydown`, and so
 * are its repeats and its release. An arrow is always consumed: Android's
 * focus search must not move view focus off the canvas, after which the scene
 * would receive no key.
 *
 * `release()` raises the `keyup` of every key held down on the view: the
 * view or its window lost focus, and the keys' releases go elsewhere. A
 * release while a key event is being raised (a `keydown` that opens a native
 * editor, which takes focus) waits until that event has been raised, so the
 * `keyup` follows its `keydown`.
 */
export function createInputController(bridge) {
  /** The key name each code down on the view was pressed as. */
  const pressed = new Map();
  /** The codes whose `keydown` the scene consumed. */
  const consumed = new Set();
  let raising = false;
  let releaseAfter = false;

  const release = () => {
    if (raising) {
      releaseAfter = true;
      return;
    }
    pressed.clear();
    consumed.clear();
    bridge.releaseAll();
  };

  const press = (code, event) => {
    const action = event.getAction();
    const arrow = code >= 19 && code <= 22;
    if (action === ACTION_UP) {
      const name = pressed.get(code);
      // Its press went to another view, or was released already.
      if (name === undefined) return arrow;
      pressed.delete(code);
      bridge.up(name, undefined, modifiersOf(event.getMetaState()));
      return consumed.delete(code) || arrow;
    }
    if (action !== ACTION_DOWN) return arrow;
    if (event.getRepeatCount() > 0) {
      const name = pressed.get(code);
      // Held since before the view had focus: no press to repeat.
      if (name === undefined) return arrow;
      const handled = !ONE_SHOT.has(code) && !bridge.raiseRepeat(name);
      return handled || consumed.has(code) || arrow;
    }
    const meta = event.getMetaState();
    const name = keys.get(code) ?? typed(event, meta) ?? digit(code);
    if (name === undefined) return false;
    // Another code for the same key is down (OK and Enter): one press.
    if (bridge.isDown(name)) return arrow;
    pressed.set(code, name);
    const handled = !bridge.down(name, undefined, modifiersOf(meta));
    if (handled) consumed.add(code);
    return handled || arrow;
  };

  return {
    key(code, event) {
      raising = true;
      try {
        return press(code, event);
      } finally {
        raising = false;
        if (releaseAfter) {
          releaseAfter = false;
          release();
        }
      }
    },
    /** The TV's Back: the app's Back key handler first. True when it took it. */
    back() {
      return !bridge.tap('Backspace');
    },
    release,
  };
}

/**
 * Makes `view` focusable and delivers its keys to `input` (a
 * {@link createInputController}); returns how to stop.
 *
 * @remarks
 * Keys reach the view while it has view focus. It asks for focus when it
 * binds and when it is attached to a window; with `focusableInTouchMode`
 * false (a phone) it takes focus only out of touch mode, when the first
 * navigation key arrives, so it never takes the keyboard from a native
 * editor the user tapped. When the view loses focus (a native editor took
 * it) or its window does (a dialog, the system UI, the app leaving the
 * foreground), the held keys are released. Every listener here runs only
 * when Android calls it.
 */
export function bindViewKeys(view, input, focusableInTouchMode) {
  const View = android.view.View;
  // From Android 8 a focused view with no focused look of its own is drawn
  // with the system's highlight over it: over the whole scene, which draws
  // its own focus. Turned off first: out of touch mode `setFocusable` gives
  // the view focus at once, and the highlight is picked as it takes focus.
  // The method is in the runtime's bindings on every version (they come from
  // the compile SDK) and throws below API 26.
  if (android.os.Build.VERSION.SDK_INT >= 26)
    view.setDefaultFocusHighlightEnabled(false);
  view.setFocusable(true);
  if (focusableInTouchMode) view.setFocusableInTouchMode(true);
  const keyListener = new View.OnKeyListener({
    onKey: (_view, code, event) => input.key(code, event),
  });
  const focusListener = new View.OnFocusChangeListener({
    onFocusChange: (_view, focused) => {
      if (!focused) input.release();
    },
  });
  const windowListener =
    new android.view.ViewTreeObserver.OnWindowFocusChangeListener({
      onWindowFocusChanged: (focused) => {
        if (!focused) input.release();
      },
    });
  // A request made before the view is in a window is dropped; ask again
  // when it gets there.
  const attach = new View.OnAttachStateChangeListener({
    onViewAttachedToWindow: (attached) => attached.requestFocus(),
    onViewDetachedFromWindow: () => {},
  });
  view.setOnKeyListener(keyListener);
  view.setOnFocusChangeListener(focusListener);
  view.getViewTreeObserver().addOnWindowFocusChangeListener(windowListener);
  view.addOnAttachStateChangeListener(attach);
  view.requestFocus();
  return () => {
    input.release();
    view.removeOnAttachStateChangeListener(attach);
    // The observer the listener was added to may have been merged into the
    // window's when the view was attached: remove from the current one.
    const tree = view.getViewTreeObserver();
    if (tree.isAlive()) tree.removeOnWindowFocusChangeListener(windowListener);
    view.setOnFocusChangeListener(null);
    view.setOnKeyListener(null);
  };
}
