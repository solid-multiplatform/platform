import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STOP_AFTER_VSYNCS,
  createPresentation,
  offscreenCanvas,
  presentationSettings,
} from '../../hosts/android-tv/presentation.mjs';

/** A presentation over fakes: the writes it made, and the vsync callbacks it queued. */
function fake() {
  const writes = [];
  const queued = [];
  const presentation = createPresentation({
    setContinuous: (on) => writes.push(on),
    postVsync: (tick) => queued.push(tick),
  });
  const vsync = () => {
    const due = queued.splice(0);
    for (const tick of due) tick();
  };
  return { presentation, writes, queued, vsync };
}

/** Timers must not be used: counts every call while `body` runs. */
function withoutTimers(body) {
  const names = ['setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask'];
  const saved = names.map((name) => globalThis[name]);
  const calls = Object.fromEntries(names.map((name) => [name, 0]));
  names.forEach((name, i) => {
    globalThis[name] = (...args) => {
      calls[name]++;
      return saved[i](...args);
    };
  });
  try {
    body();
  } finally {
    names.forEach((name, i) => (globalThis[name] = saved[i]));
  }
  return calls;
}

test('the chain the plugin starts with the context is stopped until a frame is requested', () => {
  const { writes, queued } = fake();
  assert.deepEqual(writes, [false]);
  assert.equal(queued.length, 0);
});

test('100 frame requests start the chain once', () => {
  const { presentation, writes } = fake();
  writes.length = 0;
  for (let i = 0; i < 100; i++) presentation.frameRequested();
  assert.deepEqual(writes, [true]);
});

test('idle stops the chain only after the second vsync', () => {
  const { presentation, writes, queued, vsync } = fake();
  presentation.frameRequested();
  writes.length = 0;
  presentation.idle();
  assert.equal(STOP_AFTER_VSYNCS, 2);
  assert.equal(queued.length, 1, 'one vsync callback queued');
  vsync();
  assert.deepEqual(writes, [], 'still presenting after the first vsync');
  assert.equal(queued.length, 1);
  vsync();
  assert.deepEqual(writes, [false]);
  assert.equal(queued.length, 0, 'nothing queued once stopped');
  // Stopped: the next request starts it again.
  presentation.frameRequested();
  assert.deepEqual(writes, [false, true]);
});

test('a frame requested during the countdown cancels the stop', () => {
  for (const at of [0, 1]) {
    const { presentation, writes, queued, vsync } = fake();
    presentation.frameRequested();
    writes.length = 0;
    presentation.idle();
    for (let i = 0; i < at; i++) vsync();
    presentation.frameRequested();
    vsync();
    vsync();
    assert.deepEqual(writes, [], `cancelled after ${at} vsyncs`);
    assert.equal(queued.length, 0);
    // The next idle counts two whole vsyncs again.
    presentation.idle();
    vsync();
    assert.deepEqual(writes, []);
    vsync();
    assert.deepEqual(writes, [false]);
  }
});

test('an idle while a cancelled callback is still queued posts no second one', () => {
  const { presentation, writes, queued, vsync } = fake();
  presentation.frameRequested();
  writes.length = 0;
  presentation.idle();
  presentation.frameRequested();
  presentation.idle();
  assert.equal(queued.length, 1);
  vsync();
  assert.deepEqual(writes, []);
  vsync();
  assert.deepEqual(writes, [false]);
});

test('idle without a frame since the last stop changes nothing', () => {
  const { presentation, writes, queued } = fake();
  writes.length = 0;
  presentation.idle();
  assert.deepEqual(writes, []);
  assert.equal(queued.length, 0);
});

test('suspend stops at once and a request made while suspended waits for resume', () => {
  const { presentation, writes, queued, vsync } = fake();
  presentation.frameRequested();
  presentation.idle();
  writes.length = 0;
  presentation.suspend();
  assert.deepEqual(writes, [false]);
  // The renderer's pause asks for one frame to notice it is paused.
  presentation.frameRequested();
  vsync();
  vsync();
  assert.deepEqual(writes, [false], 'nothing restarts in the background');
  assert.equal(queued.length, 0);
  presentation.resume();
  assert.deepEqual(writes, [false, true], 'the frame asked for is presented');
});

test('resume without a request leaves the chain stopped until one comes', () => {
  const { presentation, writes } = fake();
  presentation.suspend();
  presentation.resume();
  assert.deepEqual(writes, [false]);
  presentation.frameRequested();
  assert.deepEqual(writes, [false, true]);
});

test('dispose stops for good', () => {
  const { presentation, writes, vsync } = fake();
  presentation.frameRequested();
  presentation.idle();
  writes.length = 0;
  presentation.dispose();
  assert.deepEqual(writes, [false]);
  vsync();
  presentation.frameRequested();
  presentation.idle();
  presentation.resume();
  vsync();
  assert.deepEqual(writes, [false]);
});

test('the vote follows every start and stop but the one at creation', () => {
  const writes = [];
  const votes = [];
  const queued = [];
  const presentation = createPresentation({
    setContinuous: (on) => writes.push(on),
    postVsync: (tick) => queued.push(tick),
    vote: (on) => votes.push(on),
  });
  assert.deepEqual(votes, [], 'nothing was voted before the first start');
  for (let frame = 0; frame < 100; frame++) presentation.frameRequested();
  presentation.idle();
  presentation.frameRequested();
  presentation.idle();
  queued.splice(0).forEach((tick) => tick());
  queued.splice(0).forEach((tick) => tick());
  presentation.frameRequested();
  presentation.suspend();
  presentation.frameRequested();
  presentation.resume();
  presentation.dispose();
  assert.deepEqual(writes, [false, true, false, true, false, true, false]);
  assert.deepEqual(votes, writes.slice(1));
});

test('a whole animation and idle cycle uses no timer', () => {
  const calls = withoutTimers(() => {
    const { presentation, vsync } = fake();
    for (let frame = 0; frame < 300; frame++) presentation.frameRequested();
    presentation.idle();
    vsync();
    vsync();
    presentation.suspend();
    presentation.resume();
    presentation.dispose();
  });
  assert.deepEqual(calls, {
    setTimeout: 0,
    setInterval: 0,
    setImmediate: 0,
    queueMicrotask: 0,
  });
});

test("a private canvas's context stops its own chain as it is created", () => {
  const made = [];
  const canvas = {
    getContext(type, attributes) {
      const context = {
        type,
        attributes,
        native: { continuousRenderMode: true },
      };
      made.push(context);
      return context;
    },
  };
  assert.equal(offscreenCanvas(canvas), canvas);
  const context = canvas.getContext('2d', { alpha: true });
  assert.equal(context, made[0]);
  assert.deepEqual(context.attributes, { alpha: true });
  assert.equal(context.native.continuousRenderMode, false);
  // A canvas that has no context of that kind answers null, untouched.
  const none = offscreenCanvas({ getContext: () => null });
  assert.equal(none.getContext('webgl'), null);
});

test("a loop error stops the presentation before the app's handler runs", () => {
  const calls = [];
  const idle = () => calls.push('idle');
  const own = presentationSettings({}, idle);
  assert.equal(own.presentOnIdle, true);
  own.handleLoopError(new Error('frame'));
  assert.deepEqual(calls, ['idle']);

  const error = new Error('frame');
  const app = presentationSettings(
    {
      handleLoopError: (seen) => {
        calls.push(seen);
        throw seen;
      },
    },
    idle,
  );
  calls.length = 0;
  assert.throws(() => app.handleLoopError(error), error);
  assert.deepEqual(
    calls,
    ['idle', error],
    'idle first, even when the handler rethrows',
  );
});
