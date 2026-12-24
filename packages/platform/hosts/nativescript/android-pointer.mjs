// Pointer input for the scene canvas on Android: touch, stylus, mouse,
// touchpad and wheel.
//
// One `OnTouchListener` on the canvas view takes every gesture: it returns
// true from the first down, so Android delivers the rest of the gesture to
// it and the view's own `onTouchEvent` (the canvas plugin's touch handler,
// which copies each event into a JSON string for JavaScript to parse) never
// runs. One `OnGenericMotionListener` takes what is not a touch: a mouse's
// hover, the wheel and the secondary button. Both run only when Android
// delivers an event. No NativeScript import: the host passes the view and its
// input scope, and tests pass fakes.

/**
 * Whether a move's coalesced history (the samples Android batched since the
 * previous event) is replayed before its newest sample, each with its own
 * event time. Off until the scroll engine estimates velocity from the times
 * it is given: it divides by its own arrival clock, and a replayed burst
 * arrives within a fraction of a millisecond (6a461513: 20x flings).
 */
export const REPLAY_HISTORY = false;

const ACTION_DOWN = 0;
const ACTION_UP = 1;
const ACTION_MOVE = 2;
const ACTION_CANCEL = 3;
const ACTION_POINTER_DOWN = 5;
const ACTION_POINTER_UP = 6;
const ACTION_HOVER_MOVE = 7;
const ACTION_SCROLL = 8;
const ACTION_HOVER_EXIT = 10;
const ACTION_BUTTON_PRESS = 11;
const AXIS_VSCROLL = 9;
const AXIS_HSCROLL = 10;
const BUTTON_PRIMARY = 1;
const BUTTON_SECONDARY = 2;
const TOOL_TYPE_MOUSE = 3;
const SOURCE_CLASS_POINTER = 0x2;
const SOURCE_MOUSE = 0x2002;

/**
 * The id a mouse hovers with. A finger and a mouse may both be on the
 * screen, and Android numbers each gesture's pointers from 0: the hover must
 * not move a finger's press.
 */
export const HOVER_ID = -1;

/**
 * Feeds the pointer events `view` receives to `scope` (a `createInputScope`)
 * in scene units, and returns how to stop.
 *
 * @remarks
 * Points are the view's pixels over its display density, which is read when
 * this binds and again when the view is laid out (a density or display size
 * change relays the window), never per event. A press's samples carry
 * `time`: the event's time on the `performance.now()` clock. Android stamps
 * events with `SystemClock.uptimeMillis()`; the offset between the two clocks
 * is read at the gesture's first down and added to every sample of the
 * gesture, so the clocks never mix and the intervals are the events'. The
 * point object is reused from one call to the next (the scope copies what it
 * keeps). The newest sample of each move is forwarded (see
 * {@link REPLAY_HISTORY}).
 *
 * A mouse press with no primary button (the secondary or middle button) is
 * not a press on the scene, as in a browser: the secondary button opens the
 * context menu (`scope.context`). The mouse hovers (`scope.move` with
 * `canHover`) and leaves; a finger does not hover, and a hover that is not a
 * mouse's (TalkBack exploring by touch, a stylus) is left to the view's
 * accessibility helper. The wheel scrolls by Android's scroll factor, with the
 * browser's sign: a positive `y` scrolls the content up.
 */
export function bindAndroidPointer(
  view,
  scope,
  { replayHistory = REPLAY_HISTORY } = {},
) {
  const clock = android.os.SystemClock;
  let density = 1;
  let wheelX = 0;
  let wheelY = 0;
  const measure = () => {
    const context = view.getContext();
    density = view.getResources().getDisplayMetrics().density;
    const config = android.view.ViewConfiguration.get(context);
    const compat = androidx.core.view.ViewConfigurationCompat;
    wheelX = compat.getScaledHorizontalScrollFactor(config, context) / density;
    wheelY = compat.getScaledVerticalScrollFactor(config, context) / density;
  };
  measure();

  // One point for a press's samples and one for the rest: the scope copies
  // what it reads, so nothing is allocated per event, and a hover never
  // carries a stale time.
  const sample = { x: 0, y: 0, time: 0 };
  const point = { x: 0, y: 0 };
  // The gesture's pointer is a mouse (it hovers), and a mouse gesture that
  // is not a primary press is ignored to its end.
  let mouse = false;
  let ignored = false;
  // performance.now() minus SystemClock.uptimeMillis(), read at each
  // gesture's first down. uptimeMillis() is truncated to the millisecond, so
  // the difference read per event would move by up to 1 ms from one event to
  // the next: an up stamped before the move it follows, and noise in every
  // interval. Read once per gesture, the intervals between its samples are
  // exactly the MotionEvent intervals; both clocks are monotonic and do not
  // drift apart within a gesture.
  let offset = performance.now() - clock.uptimeMillis();

  const onTouch = (_view, event) => {
    const action = event.getActionMasked();
    if (action === ACTION_CANCEL) {
      ignored = false;
      scope.cancelAll();
      return true;
    }
    if (action === ACTION_DOWN) {
      mouse = event.getToolType(0) === TOOL_TYPE_MOUSE;
      ignored = mouse && (event.getButtonState() & BUTTON_PRIMARY) === 0;
      offset = performance.now() - clock.uptimeMillis();
    }
    if (ignored) return true;
    if (action === ACTION_MOVE) {
      const count = event.getPointerCount();
      if (replayHistory) {
        for (let h = 0, size = event.getHistorySize(); h < size; h++) {
          sample.time = event.getHistoricalEventTime(h) + offset;
          for (let i = 0; i < count; i++) {
            sample.x = event.getHistoricalX(i, h) / density;
            sample.y = event.getHistoricalY(i, h) / density;
            scope.move(event.getPointerId(i), sample, mouse);
          }
        }
      }
      sample.time = event.getEventTime() + offset;
      for (let i = 0; i < count; i++) {
        sample.x = event.getX(i) / density;
        sample.y = event.getY(i) / density;
        scope.move(event.getPointerId(i), sample, mouse);
      }
      return true;
    }
    const index = event.getActionIndex();
    sample.time = event.getEventTime() + offset;
    sample.x = event.getX(index) / density;
    sample.y = event.getY(index) / density;
    if (action === ACTION_DOWN || action === ACTION_POINTER_DOWN)
      scope.down(event.getPointerId(index), sample);
    else if (action === ACTION_UP || action === ACTION_POINTER_UP)
      scope.up(event.getPointerId(index), sample);
    return true;
  };

  const onGenericMotion = (_view, event) => {
    const action = event.getActionMasked();
    if (action === ACTION_SCROLL) {
      // A rotary encoder or a joystick scrolls too, with no position.
      if ((event.getSource() & SOURCE_CLASS_POINTER) === 0) return false;
      point.x = event.getX() / density;
      point.y = event.getY() / density;
      return scope.wheel(
        point,
        event.getAxisValue(AXIS_HSCROLL) * wheelX,
        -event.getAxisValue(AXIS_VSCROLL) * wheelY,
      );
    }
    if (action < ACTION_HOVER_MOVE || action > ACTION_BUTTON_PRESS)
      return false;
    if (
      (event.getSource() & SOURCE_MOUSE) !== SOURCE_MOUSE &&
      event.getToolType(0) !== TOOL_TYPE_MOUSE
    )
      return false;
    if (action === ACTION_HOVER_EXIT) {
      // A press also ends the hover, with its button down: the pointer is
      // still over the scene.
      if (event.getButtonState() === 0) scope.leave();
      return true;
    }
    point.x = event.getX() / density;
    point.y = event.getY() / density;
    if (action === ACTION_BUTTON_PRESS)
      return event.getActionButton() === BUTTON_SECONDARY
        ? scope.context(point)
        : false;
    // Enter and move.
    scope.move(HOVER_ID, point, true);
    return true;
  };

  const touch = new android.view.View.OnTouchListener({ onTouch });
  const generic = new android.view.View.OnGenericMotionListener({
    onGenericMotion,
  });
  const layout = new android.view.View.OnLayoutChangeListener({
    onLayoutChange: measure,
  });
  view.setOnTouchListener(touch);
  view.setOnGenericMotionListener(generic);
  view.addOnLayoutChangeListener(layout);
  return () => {
    view.setOnTouchListener(null);
    view.setOnGenericMotionListener(null);
    view.removeOnLayoutChangeListener(layout);
  };
}
