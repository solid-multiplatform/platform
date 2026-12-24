// The Android key path (hosts/android-tv/input.mjs), the same on a TV and a
// phone: the key map, Android's own repeats, modifiers, and the release of
// held keys when the canvas or its window loses focus. The bridge is the real
// KeyBridge, built as boot.mjs builds it for Android (`repeatDelay: 0`).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  androidKey,
  bindViewKeys,
  createInputController,
  modifiersOf,
} from '../../hosts/android-tv/input.mjs';
import { KeyBridge } from '../../dist/src/hosts/nativescript/KeyBridge.js';

const DOWN = 0;
const UP = 1;
const SHIFT_LEFT = 0x1 | 0x40;
const CTRL_LEFT = 0x1000 | 0x2000;
const ALT_LEFT = 0x2 | 0x10;
const META_LEFT = 0x10000 | 0x20000;
const COMMAND = 0x7000 | 0x32 | 0x70000;

/** An Android KeyEvent. `types` is what getUnicodeChar returns for a meta state. */
function key(action, { repeat = 0, meta = 0, types = () => 0 } = {}) {
  return {
    getAction: () => action,
    getRepeatCount: () => repeat,
    getMetaState: () => meta,
    getUnicodeChar: (state) => types(state),
  };
}

/** A letter key on a QWERTY layout: Ctrl, Alt and Meta type nothing. */
const letter = (lower) => (state) =>
  state & COMMAND
    ? 0
    : state & 0x1
      ? lower.toUpperCase().charCodeAt(0)
      : lower.charCodeAt(0);

/** A scene listening on a bridge built as boot.mjs builds it on Android. */
function scene({ consume = () => false, onKey } = {}) {
  const bridge = new KeyBridge({ repeatDelay: 0 });
  const events = [];
  const record = (event) => {
    events.push({
      type: event.type,
      key: event.key,
      repeat: event.repeat,
      shift: event.shiftKey,
      ctrl: event.ctrlKey,
      alt: event.altKey,
      meta: event.metaKey,
    });
    if (consume(event)) event.preventDefault();
    onKey?.(event);
  };
  bridge.addEventListener('keydown', record);
  bridge.addEventListener('keyup', record);
  const input = createInputController(bridge);
  const press = (code, options) => [
    input.key(code, key(DOWN, options)),
    input.key(code, key(UP, options)),
  ];
  return { bridge, events, input, press };
}

const brief = (events) =>
  events.map((e) => (e.repeat ? 'repeat ' : '') + e.type + ' ' + e.key);

/** Counts the timers scheduled while `body` runs. */
function timers(body) {
  const names = ['setTimeout', 'setInterval'];
  const saved = names.map((name) => globalThis[name]);
  let count = 0;
  names.forEach((name, i) => {
    globalThis[name] = (...args) => {
      count++;
      return saved[i](...args);
    };
  });
  try {
    body();
  } finally {
    names.forEach((name, i) => (globalThis[name] = saved[i]));
  }
  return count;
}

test('every key of remotes and keyboards reaches the scene by its DOM name', () => {
  const named = [
    [7, '0'],
    [8, '1'],
    [16, '9'],
    [166, 'ChannelUp'],
    [167, 'ChannelDown'],
    [183, 'ColorF0Red'],
    [184, 'ColorF1Green'],
    [185, 'ColorF2Yellow'],
    [186, 'ColorF3Blue'],
    [165, 'Info'],
    [172, 'Guide'],
    [175, 'ClosedCaptionToggle'],
    [130, 'MediaRecord'],
    [84, 'BrowserSearch'],
    [67, 'Backspace'],
    [111, 'Escape'],
    [61, 'Tab'],
    [92, 'PageUp'],
    [93, 'PageDown'],
    [122, 'Home'],
    [123, 'End'],
    [19, 'ArrowUp'],
    [23, 'Enter'],
    [66, 'Enter'],
    [85, 'MediaPlayPause'],
  ];
  for (const [code, name] of named) {
    assert.equal(androidKey(code), name, `code ${code}`);
    const { events, press } = scene();
    press(code);
    assert.deepEqual(brief(events), ['keydown ' + name, 'keyup ' + name]);
  }
});

test('a letter is the character it types: Shift gives the capital, Ctrl the letter', () => {
  const { events, press } = scene();
  press(29, { types: letter('a') });
  press(29, { meta: SHIFT_LEFT, types: letter('a') });
  press(29, { meta: CTRL_LEFT, types: letter('a') });
  press(62, { types: () => 32 });
  assert.deepEqual(brief(events), [
    'keydown a',
    'keyup a',
    'keydown A',
    'keyup A',
    'keydown a',
    'keyup a',
    'keydown  ',
    'keyup  ',
  ]);
  assert.equal(events[2].shift, true);
  assert.equal(events[4].ctrl, true);
  // An AltGr character is the character, not the base letter.
  const altGr = scene();
  altGr.press(45, {
    meta: ALT_LEFT,
    types: (state) => (state & 0x2 ? 64 : 113),
  });
  assert.deepEqual(brief(altGr.events), ['keydown @', 'keyup @']);
  // A keyboard's digit row is what it types; a remote's digit that types
  // nothing is still its digit.
  const digits = scene();
  const one = (state) => (state & 0x1 ? 33 : 49);
  digits.press(8, { types: one });
  digits.press(8, { meta: SHIFT_LEFT, types: one });
  digits.press(8);
  assert.deepEqual(brief(digits.events), [
    'keydown 1',
    'keyup 1',
    'keydown !',
    'keyup !',
    'keydown 1',
    'keyup 1',
  ]);
});

test('unknown codes, Back and keys that type no character stay with the system', () => {
  for (const [code, types] of [
    [3, () => 0], // HOME
    [4, () => 0], // BACK
    [24, () => 0], // VOLUME_UP
    [160, () => 10], // NUMPAD_ENTER types a newline
    [68, () => 0x80000300 | 0], // a dead accent: the combining bit
  ]) {
    const { events, press } = scene();
    assert.equal(androidKey(code), undefined);
    assert.deepEqual(press(code, { types }), [false, false], `code ${code}`);
    assert.deepEqual(events, [], `code ${code}`);
  }
});

test("Android's repeats are repeat keydowns, and nothing schedules a timer", () => {
  const { events, input } = scene();
  const count = timers(() => {
    input.key(22, key(DOWN));
    for (let repeat = 1; repeat <= 3; repeat++)
      input.key(22, key(DOWN, { repeat }));
    input.key(22, key(UP));
    // A held letter repeats too: the focus manager decides what a repeat does.
    input.key(29, key(DOWN, { types: letter('x') }));
    input.key(29, key(DOWN, { repeat: 1, types: letter('x') }));
    input.key(29, key(UP, { types: letter('x') }));
  });
  assert.equal(count, 0);
  assert.deepEqual(brief(events), [
    'keydown ArrowRight',
    'repeat keydown ArrowRight',
    'repeat keydown ArrowRight',
    'repeat keydown ArrowRight',
    'keyup ArrowRight',
    'keydown x',
    'repeat keydown x',
    'keyup x',
  ]);
  // The count would see one: the bridge's own repeat clock, off on Android.
  const own = new KeyBridge();
  assert.equal(
    timers(() => own.down('ArrowRight')),
    1,
  );
  own.releaseAll();
});

test('media and TV function keys are one keydown and one keyup however long they are held', () => {
  for (const code of [85, 90, 183, 172]) {
    const { events, input } = scene({ consume: () => true });
    assert.equal(input.key(code, key(DOWN)), true);
    assert.equal(input.key(code, key(DOWN, { repeat: 1 })), true);
    assert.equal(input.key(code, key(DOWN, { repeat: 2 })), true);
    assert.equal(input.key(code, key(UP)), true);
    const name = androidKey(code);
    assert.deepEqual(brief(events), ['keydown ' + name, 'keyup ' + name]);
  }
});

test('modifiers reach the event: Shift+Tab, Ctrl, Alt and Meta', () => {
  assert.equal(modifiersOf(SHIFT_LEFT | CTRL_LEFT | ALT_LEFT | META_LEFT), 15);
  const { events, press } = scene();
  press(61, { meta: SHIFT_LEFT });
  press(20, { meta: CTRL_LEFT | ALT_LEFT | META_LEFT });
  assert.deepEqual(
    events.map(({ type, key, shift, ctrl, alt, meta }) => [
      type,
      key,
      shift,
      ctrl,
      alt,
      meta,
    ]),
    [
      ['keydown', 'Tab', true, false, false, false],
      ['keyup', 'Tab', true, false, false, false],
      ['keydown', 'ArrowDown', false, true, true, true],
      ['keyup', 'ArrowDown', false, true, true, true],
    ],
  );
});

test('an arrow is always consumed; another key only when the scene took it', () => {
  // Nothing in the scene handles anything.
  const idle = scene();
  assert.equal(idle.input.key(21, key(DOWN)), true);
  assert.equal(idle.input.key(21, key(DOWN, { repeat: 1 })), true);
  assert.equal(idle.input.key(21, key(UP)), true);
  assert.deepEqual(idle.press(23), [false, false]);
  assert.deepEqual(idle.press(7), [false, false]);
  // The scene handles Enter: its press, repeats and release are consumed.
  const handled = scene({ consume: (event) => event.key === 'Enter' });
  assert.equal(handled.input.key(23, key(DOWN)), true);
  assert.equal(handled.input.key(23, key(DOWN, { repeat: 1 })), true);
  assert.equal(handled.input.key(23, key(UP)), true);
});

test('OK and Enter down together are one press', () => {
  const { events, input } = scene();
  input.key(23, key(DOWN));
  input.key(66, key(DOWN));
  input.key(66, key(DOWN, { repeat: 1 }));
  input.key(66, key(UP));
  input.key(23, key(UP));
  assert.deepEqual(brief(events), ['keydown Enter', 'keyup Enter']);
});

test('release raises a keyup for each held key; inside a keydown it waits for it', () => {
  const { events, input } = scene();
  input.key(19, key(DOWN));
  input.key(12, key(DOWN));
  input.release();
  assert.deepEqual(brief(events), [
    'keydown ArrowUp',
    'keydown 5',
    'keyup 5',
    'keyup ArrowUp',
  ]);
  // The releases Android sends later went to another view: nothing more.
  assert.equal(input.key(12, key(UP)), false);
  assert.equal(events.length, 4);

  // OK opens a native editor, which takes view focus inside the keydown.
  let editor;
  const opening = scene({
    consume: () => true,
    onKey: (event) => {
      if (event.type === 'keydown' && event.key === 'Enter') editor();
    },
  });
  editor = () => opening.input.release();
  assert.equal(opening.input.key(23, key(DOWN)), true);
  assert.deepEqual(brief(opening.events), ['keydown Enter', 'keyup Enter']);
  assert.equal(opening.bridge.isDown('Enter'), false);
  // The editor got OK's release; a repeat that reaches the canvas is nobody's.
  assert.equal(opening.input.key(23, key(DOWN, { repeat: 1 })), false);
  assert.equal(opening.events.length, 2);
});

test("the TV's Back runs the app's Back key handler first", () => {
  const taken = scene({ consume: (event) => event.key === 'Backspace' });
  assert.equal(taken.input.back(), true);
  assert.deepEqual(brief(taken.events), [
    'keydown Backspace',
    'keyup Backspace',
  ]);
  assert.equal(scene().input.back(), false);
});

/**
 * The canvas view and the Android classes bindViewKeys uses. `sdk` below 26
 * has no default focus highlight to turn off: NativeScript's bindings still
 * have the method (they come from the compile SDK), and calling it throws.
 */
function fakeView({ sdk = 36 } = {}) {
  const listener = function (body) {
    return body;
  };
  globalThis.android = {
    os: { Build: { VERSION: { SDK_INT: sdk } } },
    view: {
      View: {
        OnKeyListener: listener,
        OnFocusChangeListener: listener,
        OnAttachStateChangeListener: listener,
      },
      ViewTreeObserver: { OnWindowFocusChangeListener: listener },
    },
  };
  const tree = {
    windowFocus: [],
    isAlive: () => true,
    addOnWindowFocusChangeListener(l) {
      tree.windowFocus.push(l);
    },
    removeOnWindowFocusChangeListener(l) {
      tree.windowFocus = tree.windowFocus.filter((each) => each !== l);
    },
  };
  const view = {
    focusable: false,
    inTouchMode: false,
    focusRequests: 0,
    attach: [],
    setFocusable(on) {
      view.focusable = on;
      // Out of touch mode Android focuses a view as it becomes focusable,
      // and picks its highlight then (on by default from API 26).
      view.focusedHighlight = view.highlight ?? sdk >= 26;
    },
    setFocusableInTouchMode(on) {
      view.inTouchMode = on;
    },
    setOnKeyListener(l) {
      view.onKey = l;
    },
    setOnFocusChangeListener(l) {
      view.onFocus = l;
    },
    getViewTreeObserver: () => tree,
    addOnAttachStateChangeListener(l) {
      view.attach.push(l);
    },
    removeOnAttachStateChangeListener(l) {
      view.attach = view.attach.filter((each) => each !== l);
    },
    requestFocus() {
      view.focusRequests++;
      return true;
    },
  };
  view.setDefaultFocusHighlightEnabled = function (on) {
    if (sdk < 26)
      throw new Error(
        'java.lang.NoSuchMethodError: setDefaultFocusHighlightEnabled',
      );
    assert.equal(this, view);
    view.highlight = on;
  };
  return { view, tree };
}

test('the canvas view: keys through its listener, released when it or its window loses focus', () => {
  const { view, tree } = fakeView();
  const { events, input } = scene();
  const unbind = bindViewKeys(view, input, true);
  assert.equal(view.focusable, true);
  assert.equal(view.inTouchMode, true);
  assert.equal(view.focusRequests, 1);
  // The system's highlight would cover the whole scene.
  assert.equal(view.highlight, false);
  assert.equal(view.focusedHighlight, false);

  // An unhandled arrow is consumed while the canvas has focus.
  assert.equal(view.onKey.onKey(view, 20, key(DOWN)), true);
  assert.equal(view.onKey.onKey(view, 8, key(DOWN)), false);
  view.onFocus.onFocusChange(view, false);
  assert.deepEqual(brief(events), [
    'keydown ArrowDown',
    'keydown 1',
    'keyup 1',
    'keyup ArrowDown',
  ]);

  // Focus is back; a dialog takes the window's.
  view.onFocus.onFocusChange(view, true);
  view.onKey.onKey(view, 22, key(DOWN));
  tree.windowFocus[0].onWindowFocusChanged(false);
  assert.deepEqual(brief(events).slice(4), [
    'keydown ArrowRight',
    'keyup ArrowRight',
  ]);

  // Attached to a window: focus is asked for again.
  view.attach[0].onViewAttachedToWindow(view);
  assert.equal(view.focusRequests, 2);

  view.onKey.onKey(view, 19, key(DOWN));
  unbind();
  assert.deepEqual(brief(events).slice(6), [
    'keydown ArrowUp',
    'keyup ArrowUp',
  ]);
  assert.equal(view.onKey, null);
  assert.equal(view.onFocus, null);
  assert.deepEqual(tree.windowFocus, []);
  assert.deepEqual(view.attach, []);
});

test('on a phone the canvas is not focusable in touch mode: it never takes the IME', () => {
  const { view } = fakeView();
  const unbind = bindViewKeys(view, scene().input, false);
  assert.equal(view.focusable, true);
  assert.equal(view.inTouchMode, false);
  // An app started out of touch mode (after a keyboard or remote) is focused
  // as the canvas becomes focusable: already without the highlight.
  assert.equal(view.focusedHighlight, false);
  unbind();
  // Android 6 and 7 have no default highlight, and no method to turn it off.
  const old = fakeView({ sdk: 23 }).view;
  bindViewKeys(old, scene().input, false)();
  assert.equal(old.focusable, true);
  assert.equal(old.highlight, undefined);
});
