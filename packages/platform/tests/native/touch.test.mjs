// Android pointer input on the scene canvas (hosts/nativescript/android-pointer.mjs):
// one touch listener that owns the gesture, event times on the
// performance.now() clock, and the mouse's wheel, hover and secondary click.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HOVER_ID,
  REPLAY_HISTORY,
  bindAndroidPointer,
} from '../../hosts/nativescript/android-pointer.mjs';

const DOWN = 0;
const UP = 1;
const MOVE = 2;
const CANCEL = 3;
const POINTER_DOWN = 5;
const POINTER_UP = 6;
const HOVER_MOVE = 7;
const SCROLL = 8;
const HOVER_ENTER = 9;
const HOVER_EXIT = 10;
const BUTTON_PRESS = 11;
const VSCROLL = 9;
const HSCROLL = 10;
const FINGER = 1;
const STYLUS = 2;
const MOUSE = 3;
const TOUCHSCREEN = 0x1002;
const SOURCE_MOUSE = 0x2002;
const SOURCE_STYLUS = 0x4002;
const JOYSTICK = 0x01000010;

// performance.now() and SystemClock.uptimeMillis() are frozen 500.25 ms
// apart: every event time must come out 500.25 ms later.
const NOW = 1000.25;
const UPTIME = 500;
const OFFSET = NOW - UPTIME;
performance.now = () => NOW;

/** The canvas view, the Android classes the binding uses, and its reads. */
function fakeView({
  density = 2,
  scrollFactor = 128,
  uptime = () => UPTIME,
} = {}) {
  const reads = { density: 0 };
  const listener = function (body) {
    return body;
  };
  globalThis.android = {
    os: { SystemClock: { uptimeMillis: uptime } },
    view: {
      View: {
        OnTouchListener: listener,
        OnGenericMotionListener: listener,
        OnLayoutChangeListener: listener,
      },
      ViewConfiguration: { get: () => ({}) },
    },
  };
  globalThis.androidx = {
    core: {
      view: {
        ViewConfigurationCompat: {
          getScaledHorizontalScrollFactor: () => scrollFactor,
          getScaledVerticalScrollFactor: () => scrollFactor,
        },
      },
    },
  };
  const view = {
    density,
    getContext: () => ({}),
    getResources() {
      reads.density++;
      return { getDisplayMetrics: () => ({ density: view.density }) };
    },
    setOnTouchListener(l) {
      view.touch = l;
    },
    setOnGenericMotionListener(l) {
      view.generic = l;
    },
    addOnLayoutChangeListener(l) {
      view.layout = l;
    },
    removeOnLayoutChangeListener(l) {
      if (view.layout === l) view.layout = null;
    },
  };
  const touch = (event) => view.touch.onTouch(view, event);
  const generic = (event) => view.generic.onGenericMotion(view, event);
  return { view, reads, touch, generic };
}

/**
 * A MotionEvent. `pointers` are the newest sample's; `history` the older
 * samples of a move, oldest first, each with its own time.
 */
function motion({
  action,
  index = 0,
  time = 0,
  pointers = [{ id: 0, x: 0, y: 0 }],
  history = [],
  source = TOUCHSCREEN,
  tool = FINGER,
  buttons = 0,
  actionButton = 0,
  axes = {},
}) {
  return {
    getActionMasked: () => action,
    getActionIndex: () => index,
    getPointerCount: () => pointers.length,
    getPointerId: (i) => pointers[i].id,
    getX: (i = 0) => pointers[i].x,
    getY: (i = 0) => pointers[i].y,
    getEventTime: () => time,
    getHistorySize: () => history.length,
    getHistoricalEventTime: (h) => history[h].time,
    getHistoricalX: (i, h) => history[h].pointers[i].x,
    getHistoricalY: (i, h) => history[h].pointers[i].y,
    getToolType: () => tool,
    getSource: () => source,
    getButtonState: () => buttons,
    getActionButton: () => actionButton,
    getAxisValue: (axis) => axes[axis] ?? 0,
  };
}

/** An input scope that records what it was given (points copied). */
function recorder({ handled = true } = {}) {
  const calls = [];
  const copy = (point) => ({ ...point });
  return {
    calls,
    down: (id, point) => (calls.push(['down', id, copy(point)]), handled),
    move: (id, point, canHover) =>
      calls.push(['move', id, copy(point), canHover]),
    up: (id, point) => calls.push(['up', id, copy(point)]),
    cancelAll: () => calls.push(['cancelAll']),
    leave: () => calls.push(['leave']),
    // + 0: a zero delta may be -0.
    wheel: (point, x, y) => (
      calls.push(['wheel', copy(point), x + 0, y + 0]),
      handled
    ),
    context: (point) => (calls.push(['context', copy(point)]), handled),
  };
}

/** Counts the timers scheduled while `body` runs. */
function timers(body) {
  const names = ['setTimeout', 'setInterval', 'queueMicrotask'];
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

test('one listener takes the whole gesture, in scene units, reading the density once', () => {
  const scope = recorder();
  const fake = fakeView({ density: 2 });
  bindAndroidPointer(fake.view, scope);
  const first = { id: 0, x: 100, y: 40 };
  const second = { id: 1, x: 300, y: 60 };
  const results = [];
  const count = timers(() => {
    results.push(
      fake.touch(motion({ action: DOWN, time: 10, pointers: [first] })),
    );
    for (let t = 18; t <= 50; t += 8)
      results.push(
        fake.touch(
          motion({ action: MOVE, time: t, pointers: [{ ...first, y: t }] }),
        ),
      );
    results.push(
      fake.touch(
        motion({
          action: POINTER_DOWN,
          index: 1,
          time: 52,
          pointers: [first, second],
        }),
      ),
    );
    results.push(
      fake.touch(
        motion({
          action: POINTER_UP,
          index: 1,
          time: 60,
          pointers: [first, second],
        }),
      ),
    );
    results.push(
      fake.touch(motion({ action: UP, time: 68, pointers: [first] })),
    );
    results.push(fake.touch(motion({ action: CANCEL, time: 70 })));
  });
  assert.equal(count, 0);
  assert.ok(results.every((result) => result === true));
  assert.equal(fake.reads.density, 1);
  const [down, ...rest] = scope.calls;
  assert.deepEqual(down, ['down', 0, { x: 50, y: 20, time: 10 + OFFSET }]);
  assert.deepEqual(
    rest.slice(0, 5).map((call) => [call[0], call[2].y]),
    [
      ['move', 9],
      ['move', 13],
      ['move', 17],
      ['move', 21],
      ['move', 25],
    ],
  );
  // A finger does not hover.
  assert.ok(rest.slice(0, 5).every((call) => call[3] === false));
  assert.deepEqual(rest.slice(5), [
    ['down', 1, { x: 150, y: 30, time: 52 + OFFSET }],
    ['up', 1, { x: 150, y: 30, time: 60 + OFFSET }],
    ['up', 0, { x: 50, y: 20, time: 68 + OFFSET }],
    ['cancelAll'],
  ]);
});

test("a gesture's samples are as far apart as its events, whatever the clocks read", () => {
  // uptimeMillis() is truncated to the millisecond: the difference between
  // the clocks, read at any moment, is OFFSET plus up to 1 ms.
  let uptime = 0;
  const fake = fakeView({ density: 1, uptime: () => Math.floor(uptime) });
  const saved = performance.now;
  performance.now = () => uptime + OFFSET;
  try {
    const scope = recorder();
    bindAndroidPointer(fake.view, scope);
    /** An event stamped `time`, handled when the uptime is `handled`. */
    const event = (action, time, handled) => {
      uptime = handled;
      fake.touch(motion({ action, time }));
    };
    event(DOWN, 100, 100.95);
    event(MOVE, 108, 108.02);
    event(MOVE, 116, 116.9);
    // The up often has its last move's time; a clock read per event would
    // stamp it 0.85 ms before that move.
    event(UP, 116, 117.05);
    const times = scope.calls.map((call) => call[2].time);
    assert.deepEqual(
      times.map((time) => Math.round((time - times[0]) * 1e6) / 1e6),
      [0, 8, 16, 16],
    );
    // Within 1 ms of the event's time on the performance.now() clock.
    assert.ok(Math.abs(times[0] - (100 + OFFSET)) < 1);
    // The next gesture reads the clocks again.
    event(DOWN, 200, 200.1);
    const next = scope.calls.at(-1)[2].time;
    assert.ok(Math.abs(next - (200 + OFFSET)) < 1);
  } finally {
    performance.now = saved;
  }
});

/** A move of two pointers with three older samples in its history. */
const batched = () =>
  motion({
    action: MOVE,
    time: 40,
    pointers: [
      { id: 0, x: 40, y: 0 },
      { id: 3, x: 0, y: 40 },
    ],
    history: [16, 24, 32].map((time) => ({
      time,
      pointers: [
        { x: time, y: 0 },
        { x: 0, y: time },
      ],
    })),
  });

test("a move forwards each pointer's newest sample at the event's time", () => {
  assert.equal(REPLAY_HISTORY, false);
  const fake = fakeView({ density: 1 });
  const scope = recorder();
  bindAndroidPointer(fake.view, scope);
  fake.touch(batched());
  assert.deepEqual(scope.calls, [
    ['move', 0, { x: 40, y: 0, time: 40 + OFFSET }, false],
    ['move', 3, { x: 0, y: 40, time: 40 + OFFSET }, false],
  ]);
});

test('with the history replayed, every sample keeps its own event time', () => {
  const fake = fakeView({ density: 1 });
  const scope = recorder();
  bindAndroidPointer(fake.view, scope, { replayHistory: true });
  fake.touch(batched());
  for (const id of [0, 3]) {
    const samples = scope.calls.filter((call) => call[1] === id);
    assert.deepEqual(
      samples.map((call) => call[2].time),
      [16, 24, 32, 40].map((time) => time + OFFSET),
    );
    // The position is the one sampled at that time.
    assert.deepEqual(
      samples.map((call) => call[2].x + call[2].y),
      [16, 24, 32, 40],
    );
  }
  const times = scope.calls.map((call) => call[2].time);
  assert.ok(times.every((time, i) => i === 0 || time >= times[i - 1]));
});

test('a layout reads the density again', () => {
  const fake = fakeView({ density: 2 });
  const scope = recorder();
  bindAndroidPointer(fake.view, scope);
  fake.view.density = 4;
  fake.view.layout.onLayoutChange(fake.view, 0, 0, 1, 1, 0, 0, 1, 1);
  fake.touch(motion({ action: DOWN, pointers: [{ id: 0, x: 400, y: 80 }] }));
  assert.equal(fake.reads.density, 2);
  assert.deepEqual(scope.calls[0][2], { x: 100, y: 20, time: OFFSET });
});

test('a mouse: wheel, hover, leave and secondary click; a press with another button is no press', () => {
  const fake = fakeView({ density: 2, scrollFactor: 128 });
  const scope = recorder();
  bindAndroidPointer(fake.view, scope);
  const mouse = { source: SOURCE_MOUSE, tool: MOUSE };
  const at = [{ id: 0, x: 200, y: 100 }];
  // One notch towards the user scrolls down: positive y, as a browser's.
  assert.equal(
    fake.generic(
      motion({
        ...mouse,
        action: SCROLL,
        pointers: at,
        axes: { [VSCROLL]: -1 },
      }),
    ),
    true,
  );
  fake.generic(
    motion({
      ...mouse,
      action: SCROLL,
      pointers: at,
      axes: { [HSCROLL]: 0.5 },
    }),
  );
  assert.equal(
    fake.generic(motion({ ...mouse, action: HOVER_ENTER, pointers: at })),
    true,
  );
  assert.equal(
    fake.generic(motion({ ...mouse, action: HOVER_MOVE, pointers: at })),
    true,
  );
  // A press ends the hover with its button down; leaving ends it with none.
  assert.equal(
    fake.generic(
      motion({ ...mouse, action: HOVER_EXIT, pointers: at, buttons: 1 }),
    ),
    true,
  );
  assert.equal(
    fake.generic(motion({ ...mouse, action: HOVER_EXIT, pointers: at })),
    true,
  );
  assert.equal(
    fake.generic(
      motion({ ...mouse, action: BUTTON_PRESS, pointers: at, actionButton: 2 }),
    ),
    true,
  );
  assert.equal(
    fake.generic(
      motion({ ...mouse, action: BUTTON_PRESS, pointers: at, actionButton: 1 }),
    ),
    false,
  );
  const point = { x: 100, y: 50 };
  assert.deepEqual(scope.calls, [
    ['wheel', point, 0, 64],
    ['wheel', point, 32, 0],
    ['move', HOVER_ID, point, true],
    ['move', HOVER_ID, point, true],
    ['leave'],
    ['context', point],
  ]);

  // The secondary button's own touch stream is ignored to its end.
  scope.calls.length = 0;
  assert.equal(
    fake.touch(motion({ ...mouse, action: DOWN, pointers: at, buttons: 2 })),
    true,
  );
  assert.equal(
    fake.touch(motion({ ...mouse, action: MOVE, pointers: at, buttons: 2 })),
    true,
  );
  assert.equal(
    fake.touch(motion({ ...mouse, action: UP, pointers: at })),
    true,
  );
  assert.deepEqual(scope.calls, []);
  // A primary press is a press, and the mouse hovers while it moves.
  fake.touch(
    motion({ ...mouse, action: DOWN, pointers: at, buttons: 1, time: 5 }),
  );
  fake.touch(
    motion({ ...mouse, action: MOVE, pointers: at, buttons: 1, time: 9 }),
  );
  fake.touch(motion({ ...mouse, action: UP, pointers: at, time: 12 }));
  assert.deepEqual(scope.calls, [
    ['down', 0, { ...point, time: 5 + OFFSET }],
    ['move', 0, { ...point, time: 9 + OFFSET }, true],
    ['up', 0, { ...point, time: 12 + OFFSET }],
  ]);
});

test("a finger's or a stylus's hover is not consumed: it is TalkBack's", () => {
  const fake = fakeView();
  const scope = recorder();
  bindAndroidPointer(fake.view, scope);
  for (const [source, tool] of [
    [TOUCHSCREEN, FINGER],
    [SOURCE_STYLUS, STYLUS],
  ]) {
    for (const action of [HOVER_ENTER, HOVER_MOVE, HOVER_EXIT, BUTTON_PRESS])
      assert.equal(
        fake.generic(motion({ action, source, tool, actionButton: 2 })),
        false,
      );
  }
  // A joystick's or a rotary encoder's scroll has no position.
  assert.equal(
    fake.generic(
      motion({ action: SCROLL, source: JOYSTICK, axes: { [VSCROLL]: 1 } }),
    ),
    false,
  );
  assert.deepEqual(scope.calls, []);
});

test('unbinding removes every listener', () => {
  const fake = fakeView();
  const unbind = bindAndroidPointer(fake.view, recorder());
  unbind();
  assert.equal(fake.view.touch, null);
  assert.equal(fake.view.generic, null);
  assert.equal(fake.view.layout, null);
});
