// Native x, y and alpha on Roku (roku/motion/channel.ts, R1-R10): the
// production renderer against the SDK fake's render thread, which runs a
// line-by-line model of the SolidMotionGroup component. The renderer's clock
// and the render thread's are one mocked clock that the tests move, so a read
// can be checked against the device's presentation at the same time.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';

const sdk = new URL('./fakes/roku-sdk.mjs', import.meta.url).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@roku-sdk/solid' || specifier === '@roku-sdk/rsg-ts/runtime') {
      return { url: sdk, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
const { createElement, device } = await import(sdk);
const { SceneGraphRenderer } = await import('../dist/roku/index.js');

const realTimeout = globalThis.setTimeout;
/** Microtasks run: the SDK transaction commits, a report after a render-clock step arrives, the turn clock resets. */
const turn = () => new Promise((resolve) => setImmediate(resolve));
/** A report written in a commit reaches the renderer in a later macrotask, as the SDK's toTS does. */
const macrotask = () => new Promise((resolve) => realTimeout(resolve, 0));
const outCubic = (p) => 1 - (1 - p) ** 3;
const LINEAR = { duration: 1000, easing: 'linear' };

/**
 * A renderer with the motion component, on one clock: performance.now (the
 * renderer's) and the render thread's move together with `advance(ms)`.
 */
function setup(t) {
  const clock = { now: 10_000 };
  t.mock.method(performance, 'now', () => clock.now);
  device.manual();
  const renderer = new SceneGraphRenderer({ flushBudgetMs: Infinity }, createElement('group'), { nativeMotion: true });
  t.after(() => {
    renderer.destroy();
    device.reset();
  });
  const advance = (ms) => {
    clock.now += ms;
    device.advance(ms);
  };
  return { renderer, clock, advance };
}

const box = (renderer, props = {}) =>
  renderer.createNode({ x: 0, y: 0, w: 100, h: 50, color: 0xff0000ff, parent: renderer.root, ...props });

/** The `set` ops committed on `node` in `transaction`, as [field, value]. */
const setsOn = (transaction, node) => transaction.filter((op) => op.k === 'set' && op.node === node.dom).map((op) => [op.name, op.value]);

/** Every request of `field` the device got on `node` in `log`. */
const requestsIn = (log, node, field) =>
  log.flatMap((transaction) => setsOn(transaction, node).filter(([name]) => name === field).map(([, value]) => value));

const translation = (node) => device(node.dom).translation;

test('R1: a run starts from the JS model, after the node\'s own writes of the same flush', async (t) => {
  const { renderer, clock, advance } = setup(t);
  // Mounted at its centre: x 20 is translation -30.
  const node = box(renderer, { x: 20, y: 30, mountX: 0.5 });
  renderer.flush();
  await turn();
  assert.deepEqual(translation(node), [-30, 30]);

  const log = device.record();
  // A write in the same turn as the run: the run starts from it.
  node.x = 50;
  node.alpha = 0.5;
  const run = node.animateProp('x', 250, { duration: 1000, easing: 'cubicOut' });
  // Before the flush that sends it, reads are where it starts, whatever the time.
  assert.equal(node.x, 50);
  clock.now += 100;
  assert.equal(node.x, 50);
  clock.now -= 100;
  renderer.flush();
  await turn();

  assert.equal(log.length, 1, 'the flush committed ' + log.length + ' transactions');
  const ops = setsOn(log[0], node);
  const names = ops.map(([name]) => name);
  assert.deepEqual(ops.find(([name]) => name === 'translation'), ['translation', [0, 30]]);
  assert.ok(names.indexOf('translation') < names.indexOf('xRequest'), 'the request went before translation: ' + names.join(', '));
  assert.ok(names.indexOf('opacity') < names.indexOf('xRequest'), 'the request went before opacity: ' + names.join(', '));
  const [, start] = ops.find(([name]) => name === 'xRequest');
  assert.deepEqual(
    { action: start.action, from: start.from, to: start.to, duration: start.duration, easing: start.easing },
    { action: 'start', from: 0, to: 200, duration: 1, easing: 'outCubic' },
  );
  assert.deepEqual(translation(node), [0, 30]);

  // Mid-run reads are the device's curve at the turn clock, measured from the sending flush.
  for (const step of [16, 284, 300, 150]) {
    advance(step);
    await turn();
    const p = (clock.now - 10_000) / 1000;
    const expected = 50 + 200 * outCubic(p);
    assert.ok(Math.abs(node.x - expected) <= 200 / 1000, `x ${node.x} at ${p}, the curve is at ${expected}`);
    assert.ok(Math.abs(translation(node)[0] + 50 - node.x) < 1e-9, `the device presents ${translation(node)[0] + 50}, a read gives ${node.x}`);
  }

  // After stop() the device holds a value JS does not know: the next run starts from it.
  run.stop();
  renderer.flush();
  await turn();
  node.animateProp('x', 0, LINEAR);
  renderer.flush();
  await turn();
  const last = requestsIn(log, node, 'xRequest').at(-1);
  assert.equal(last.action, 'start');
  assert.equal('from' in last, false, 'a run after stop() sent from ' + last.from);
});

test('R1: a node made this turn starts from its first value, mapped through mount and RTL', async (t) => {
  const { renderer } = setup(t);
  const parent = box(renderer, { w: 1000, h: 500, rtl: true });
  renderer.flush();
  await turn();
  const log = device.record();
  const node = box(renderer, { x: 100, y: 40, mountX: 0.5, mountY: 1, parent });
  node.animate({ x: 300, y: 80 }, LINEAR).start();
  renderer.flush();
  await turn();
  // RTL: 1000 - 100 - 100 - 50 = 750; y: 40 - 50 = -10.
  const x = requestsIn(log, node, 'xRequest');
  const y = requestsIn(log, node, 'yRequest');
  assert.deepEqual([x[0].from, x[0].to], [750, 550]);
  assert.deepEqual([y[0].from, y[0].to], [-10, 30]);
  assert.deepEqual(translation(node), [750, -10]);
});

test('R2: a write under a run is read back until the flush, and not sent; the other axis is', async (t) => {
  const { renderer, advance } = setup(t);
  const node = box(renderer);
  renderer.flush();
  await turn();
  node.animateProp('x', 1000, LINEAR);
  renderer.flush();
  await turn();
  advance(200);
  await turn();
  assert.equal(node.x, 200);

  const log = device.record();
  node.x = 70;
  assert.equal(node.x, 70, 'a write under a run is read back');
  renderer.flush();
  await turn();
  assert.equal(node.x, 200, 'after the flush, reads are the run again');
  assert.deepEqual(log.flatMap((transaction) => setsOn(transaction, node)), [], 'the write reached the device');
  assert.deepEqual(translation(node), [200, 0]);

  // y has no run: its write goes out in this flush, and x goes on.
  node.y = 33;
  renderer.flush();
  await turn();
  assert.deepEqual(translation(node), [200, 33]);
  advance(100);
  await turn();
  assert.deepEqual(translation(node), [300, 33]);
  assert.equal(node.x, 300);

  // The same on a node made this turn.
  const fresh = box(renderer, { x: 5, y: 6 });
  fresh.animateProp('x', 105, LINEAR);
  fresh.y = 44;
  renderer.flush();
  await turn();
  assert.deepEqual(translation(fresh), [5, 44]);
  fresh.y = 55;
  renderer.flush();
  await turn();
  assert.deepEqual(translation(fresh), [5, 55]);
  advance(500);
  await turn();
  assert.deepEqual(translation(fresh), [55, 55]);
});

test('R3: stop() freezes what is presented; its reply and a late report change nothing; a write after it lands', async (t) => {
  const { renderer, clock, advance } = setup(t);
  const node = box(renderer);
  renderer.flush();
  await turn();
  const log = device.record();
  const run = node.animateProp('x', 1000, LINEAR);
  renderer.flush();
  await turn();
  const start = requestsIn(log, node, 'xRequest')[0];
  advance(400);
  await turn();
  run.stop();
  const frozen = node.x;
  assert.equal(frozen, 400);
  renderer.flush();
  await turn();
  assert.equal(requestsIn(log, node, 'xRequest').at(-1).action, 'stop');
  for (let i = 0; i < 3; i++) {
    advance(100);
    await turn();
    await macrotask();
    assert.equal(node.x, frozen, 'a read after stop() moved');
  }
  assert.deepEqual(translation(node), [400, 0], 'the device did not hold where it was');
  // A report of the stopped run, after the fact.
  node.dom.props.onXState({ serial: start.serial, state: 'stopped', value: 1000 });
  await turn();
  assert.equal(node.x, frozen);

  node.x = 10;
  renderer.flush();
  await turn();
  assert.deepEqual(translation(node), [10, 0]);
  // Even a write of the value it froze at lands: the device held its own.
  run.start();
  renderer.flush();
  await turn();
  advance(250);
  // The renderer's clock runs ahead of the render thread's.
  clock.now += 50;
  await turn();
  run.stop();
  const again = node.x;
  assert.equal(again, 300);
  renderer.flush();
  await turn();
  assert.deepEqual(translation(node), [250, 0]);
  node.x = again;
  renderer.flush();
  await turn();
  assert.deepEqual(translation(node), [300, 0]);
});

test('R6: a run that takes a moving prop over starts from where it is', async (t) => {
  const { renderer, advance } = setup(t);
  const node = box(renderer);
  renderer.flush();
  await turn();
  const log = device.record();
  // The same settings object: animateProp retargets the run.
  node.animateProp('x', 1000, LINEAR);
  renderer.flush();
  await turn();
  advance(300);
  await turn();
  const before = node.x;
  node.animateProp('x', 0, LINEAR);
  assert.equal(node.x, before, 'the first read after a retarget');
  renderer.flush();
  await turn();
  const retarget = requestsIn(log, node, 'xRequest').at(-1);
  assert.equal(retarget.action, 'start');
  assert.equal('from' in retarget, false);
  advance(500);
  await turn();
  assert.ok(Math.abs(node.x - before / 2) < 1e-9, `x ${node.x} half way from ${before} to 0`);
  assert.ok(Math.abs(translation(node)[0] - node.x) < 1e-9);

  // animate() takes it over from another run.
  const mid = node.x;
  node.animate({ x: 500 }, { duration: 400, easing: 'linear' }).start();
  assert.equal(node.x, mid);
  renderer.flush();
  await turn();
  advance(200);
  await turn();
  assert.ok(Math.abs(node.x - (mid + (500 - mid) / 2)) < 1e-9);
  assert.ok(Math.abs(translation(node)[0] - node.x) < 1e-9);
});

test('R8: destroying the node resolves its runs', async (t) => {
  const { renderer } = setup(t);
  const node = box(renderer);
  renderer.flush();
  const run = node.animate({ x: 100, alpha: 0 }, LINEAR).start();
  renderer.flush();
  await turn();
  const stopped = run.waitUntilStopped();
  node.destroy();
  assert.equal(run.state, 'stopped');
  await stopped;
});

test('R9: a run of no length lands at once, with or without a run before it', async (t) => {
  const { renderer, advance } = setup(t);
  const node = box(renderer);
  renderer.flush();
  await turn();
  const now = node.animateProp('x', 77, { duration: 0 });
  assert.equal(now.state, 'stopped');
  assert.equal(node.x, 77);
  renderer.flush();
  await turn();
  assert.deepEqual(translation(node), [77, 0]);

  node.animateProp('x', 1000, LINEAR);
  renderer.flush();
  await turn();
  advance(100);
  await turn();
  const jump = node.animate({ x: 5 }, { duration: 0 }).start();
  assert.equal(jump.state, 'stopped');
  assert.equal(node.x, 5);
  renderer.flush();
  await turn();
  advance(1000);
  await turn();
  assert.deepEqual(translation(node), [5, 0]);
  assert.equal(node.x, 5);
});

for (const rtl of [false, true])
  test(`mounted at its centre${rtl ? ' in an RTL parent' : ''}, a run moves on the device without a jump and ends where the flush puts it`, async (t) => {
    const { renderer, advance } = setup(t);
    const parent = box(renderer, { w: 1000, h: 500, rtl });
    const node = box(renderer, { x: 100, y: 0, mountX: 0.5, parent });
    renderer.flush();
    await turn();
    const map = (x) => (rtl ? 1000 - x - 100 : x) - 50;
    assert.equal(translation(node)[0], map(100));
    const run = node.animateProp('x', 600, { duration: 480, easing: 'cubicOut' });
    renderer.flush();
    await turn();
    let previous = translation(node)[0];
    assert.equal(previous, map(100), 'the device jumped at the start');
    const span = map(600) - map(100);
    for (let k = 1; k <= 30; k++) {
      advance(16);
      const at = translation(node)[0];
      const step = Math.abs(span * (outCubic(k / 30) - outCubic((k - 1) / 30)));
      assert.ok(Math.abs(at - previous) <= step + 1e-6, `a jump of ${at - previous} at frame ${k}, the curve steps ${step}`);
      previous = at;
    }
    await turn();
    assert.equal(run.state, 'stopped');
    assert.equal(node.x, 600);
    assert.equal(translation(node)[0], map(600));
    renderer.flush();
    await macrotask();
    assert.equal(translation(node)[0], map(600), 'the flush after the end moved the node');
  });

test('R10: a mapping that changes under a run lands when the run ends', async (t) => {
  const { renderer, advance } = setup(t);
  const node = box(renderer);
  renderer.flush();
  await turn();
  node.animateProp('x', 100, LINEAR);
  renderer.flush();
  await turn();
  advance(500);
  node.mountX = 0.5;
  renderer.flush();
  await turn();
  assert.deepEqual(translation(node), [50, 0], 'the run was disturbed');
  advance(500);
  await turn();
  assert.deepEqual(translation(node), [100, 0]);
  renderer.flush();
  await turn();
  assert.deepEqual(translation(node), [50, 0]);
});

test('R5: a pause holds the read and the device together, the app\'s and the renderer\'s; a start held before it went out starts from the JS value', async (t) => {
  const { renderer, advance } = setup(t);
  const node = box(renderer);
  renderer.flush();
  await turn();
  const run = node.animate({ x: 1000 }, LINEAR).start();
  renderer.flush();
  await turn();
  advance(300);
  await turn();
  run.pause();
  renderer.flush();
  await turn();
  advance(500);
  await turn();
  assert.equal(node.x, 300, 'a read moved while paused');
  assert.equal(translation(node)[0], 300, 'the device moved while paused');
  run.start();
  renderer.flush();
  await turn();
  advance(200);
  await turn();
  assert.equal(node.x, 500);
  assert.equal(translation(node)[0], 500);

  // The app goes to the background: the renderer holds every run.
  renderer.pause();
  renderer.flush();
  await turn();
  advance(5000);
  await turn();
  await macrotask();
  assert.equal(run.state, 'running');
  assert.equal(node.x, 500);
  assert.equal(translation(node)[0], 500);
  renderer.resume();
  renderer.flush();
  await turn();
  advance(250);
  await turn();
  assert.equal(node.x, 750);
  assert.equal(translation(node)[0], 750);
  advance(250);
  await turn();
  await macrotask();
  assert.equal(run.state, 'stopped');
  assert.equal(node.x, 1000);

  // Paused before its start went out: nothing moves, then it starts from where JS had it.
  const other = box(renderer, { x: 40 });
  const held = other.animate({ x: 1040 }, LINEAR).start();
  held.pause();
  renderer.flush();
  await turn();
  advance(400);
  await turn();
  assert.equal(translation(other)[0], 40);
  assert.equal(other.x, 40);
  held.start();
  renderer.flush();
  await turn();
  advance(500);
  await turn();
  assert.equal(other.x, 540);
  assert.equal(translation(other)[0], 540);
});

test('R3: a write made with stop() in the same turn lands, whichever comes first', async (t) => {
  const { renderer, advance } = setup(t);
  for (const writeFirst of [false, true]) {
    const node = box(renderer);
    renderer.flush();
    await turn();
    const run = node.animate({ x: 1000 }, LINEAR).start();
    renderer.flush();
    await turn();
    advance(400);
    await turn();
    if (writeFirst) node.x = 77;
    run.stop();
    if (!writeFirst) node.x = 77;
    assert.equal(node.x, 77);
    renderer.flush();
    await turn();
    assert.equal(translation(node)[0], 77, (writeFirst ? 'write, stop' : 'stop, write') + ': the device');
    advance(1000);
    await turn();
    await macrotask();
    renderer.flush();
    await turn();
    assert.equal(translation(node)[0], 77);
    assert.equal(node.x, 77);
  }
});

test('R4: a pause the app asks for as the run ends sends nothing after the end report', async (t) => {
  const { renderer, advance } = setup(t);
  const node = box(renderer);
  renderer.flush();
  await turn();
  const log = device.record();
  const run = node.animate({ x: 100 }, { duration: 100, easing: 'linear' }).start();
  renderer.flush();
  await turn();
  // The device ends the run; its report is on the way when the app pauses.
  advance(100);
  run.pause();
  await turn();
  await macrotask();
  assert.equal(run.state, 'stopped');
  renderer.flush();
  await turn();
  await macrotask();
  assert.deepEqual(
    requestsIn(log, node, 'xRequest').map((request) => request.action),
    ['start'],
    'a request went out for a run that had ended',
  );
  assert.equal(node.x, 100);
  assert.equal(translation(node)[0], 100);
});

test('absX and absY of a child follow a moving parent, and the world cache once it lands', async (t) => {
  const { renderer, advance } = setup(t);
  const parent = box(renderer, { w: 1000, h: 500 });
  const child = box(renderer, { x: 10, y: 5, parent });
  renderer.flush();
  await turn();
  assert.deepEqual([child.absX, child.absY], [10, 5]);
  parent.animate({ x: 100, y: 200 }, { duration: 100, easing: 'linear' }).start();
  renderer.flush();
  await turn();
  advance(50);
  await turn();
  assert.deepEqual([child.absX, child.absY], [60, 105]);
  advance(50);
  await turn();
  await macrotask();
  assert.equal(renderer.nativeMotion.attached, 0);
  assert.deepEqual([child.absX, child.absY], [110, 205]);
});

test('R8: a node destroyed with its start queued sends nothing, and no channel stays attached', async (t) => {
  const { renderer } = setup(t);
  const node = box(renderer);
  renderer.flush();
  await turn();
  const log = device.record();
  const run = node.animate({ x: 1000, alpha: 0 }, LINEAR).start();
  const stopped = run.waitUntilStopped();
  node.destroy();
  renderer.flush();
  await turn();
  await stopped;
  assert.deepEqual([...requestsIn(log, node, 'xRequest'), ...requestsIn(log, node, 'alphaRequest')], []);
  assert.equal(renderer.nativeMotion.attached, 0);
  assert.equal(renderer.nativeMotion.live.size, 0);
});

test('stats() counts runs started on each clock and arms no timer', async (t) => {
  const renderer = new SceneGraphRenderer({ flushBudgetMs: Infinity }, createElement('group'), { nativeMotion: true });
  t.after(() => {
    renderer.destroy();
    device.reset();
  });
  const before = renderer.stats();
  const node = box(renderer);
  const other = box(renderer);
  assert.equal(renderer.stats().nodes, before.nodes + 2);
  other.destroy();
  assert.equal(renderer.stats().nodes, before.nodes + 1);

  const native = node.animate({ x: 10, y: 20, alpha: 0.5 }, { duration: 30, easing: 'linear' }).start();
  const js = node.animateProp('scale', 2, { duration: 30, easing: 'linear' });
  assert.equal(native.nativeClock, true);
  assert.equal(js.nativeClock, false);
  await Promise.all([native.waitUntilStopped(), js.waitUntilStopped()]);
  const after = renderer.stats();
  assert.equal(after.nativeRuns - before.nativeRuns, 3);
  assert.equal(after.jsRuns - before.jsRuns, 1);
  assert.ok(after.jsFrames > before.jsFrames);
  assert.ok(after.flushes > before.flushes);
  assert.ok(after.flushMsSum >= 0 && after.flushMsMax >= 0);
  assert.deepEqual(after.landed, {});

  const set = globalThis.setTimeout;
  const every = globalThis.setInterval;
  const queue = globalThis.queueMicrotask;
  let armed = 0;
  globalThis.setTimeout = (...args) => (armed++, set(...args));
  globalThis.setInterval = (...args) => (armed++, every(...args));
  globalThis.queueMicrotask = (...args) => (armed++, queue(...args));
  let first;
  let second;
  try {
    first = renderer.stats();
    second = renderer.stats();
  } finally {
    globalThis.setTimeout = set;
    globalThis.setInterval = every;
    globalThis.queueMicrotask = queue;
  }
  assert.equal(armed, 0, 'stats() armed ' + armed + ' timers');
  assert.notEqual(first, second, 'stats() returned the same object twice');
  assert.deepEqual(first, second);
});
