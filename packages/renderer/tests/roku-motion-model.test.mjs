// Native x, y and alpha on Roku (roku/motion/channel.ts, R1-R10): the
// production renderer against the SDK fake's render thread, which runs a
// line-by-line model of the SolidMotion component. The renderer's clock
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
/** A linear run of `ms` from `from` to `to` that carries `v` (common/carry.ts, c = 1 for linear), at `t` ms. */
const carried = (from, to, v, ms, t) => {
  const p = t / ms;
  const h = p * (1 - p) ** 2;
  return to + (from - to) * (1 - p + h) + v * (ms / 1000) * h;
};

/**
 * A renderer with the motion component, on one clock: performance.now (the
 * renderer's) and the render thread's move together with `advance(ms)`.
 */
function setup(t) {
  const clock = { now: 10_000 };
  t.mock.method(performance, 'now', () => clock.now);
  device.manual();
  const renderer = new SceneGraphRenderer({ flushBudgetMs: Infinity }, createElement('group'));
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

const idOf = (node) => 's' + node.uid;

/** The requests the motion driver got in `log`, one per serial (the last write of it holds every op). */
function requestsOf(renderer, log) {
  const driver = renderer.motion.driver.node;
  const bySerial = new Map();
  for (const transaction of log)
    for (const op of transaction) if (op.k === 'set' && op.node === driver && op.name === 'request') bySerial.set(op.value.s, op.value);
  return [...bySerial.values()];
}

/** Every op on `field` of `node` the device got in `log`. */
const opsIn = (renderer, log, node, field) =>
  requestsOf(renderer, log)
    .flatMap((request) => request.ops)
    .filter((op) => op.id === idOf(node) && op.field === field);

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
  // The node's own writes, then the request: translation is in it, y held where the flush puts it.
  const writes = log[0].filter((op) => op.k === 'set');
  assert.deepEqual(setsOn(log[0], node), [['id', idOf(node)], ['opacity', 0.5]]);
  assert.equal(writes.at(-1).name, 'request', 'a write went after the request: ' + writes.map((op) => op.name).join(', '));
  const [op] = opsIn(renderer, log, node, 'translation');
  const [start, held] = op.comps;
  // The run's curve, baked (motion/curve.ts): keys over the run's time, played linearly.
  assert.deepEqual(
    { o: op.o, from: start.from, to: start.to, ms: op.ms, loop: op.loop, v: start.v },
    { o: 'start', from: 0, to: 200, ms: 1000, loop: false, v: 0 },
  );
  assert.deepEqual(held, { from: 30 });
  assert.deepEqual([op.key[0], op.key.at(-1), start.a[0], start.a.at(-1)], [0, 1, 1, 0]);
  assert.ok(op.key.length > 2 && op.key.length <= 240, op.key.length + ' keys');
  assert.deepEqual(translation(node), [0, 30]);

  // Mid-run reads are the device's curve at the turn clock, measured from the sending flush.
  for (const step of [16, 284, 300, 150]) {
    advance(step);
    await turn();
    const p = (clock.now - 10_000) / 1000;
    const expected = 50 + 200 * outCubic(p);
    assert.ok(Math.abs(node.x - expected) <= 200 / 1000, `x ${node.x} at ${p}, the curve is at ${expected}`);
    // A read is the curve itself; the device plays its keys, within 1/1000 of the run (roku-curve.test.mjs).
    assert.ok(Math.abs(translation(node)[0] + 50 - node.x) <= 200 / 1000, `the device presents ${translation(node)[0] + 50}, a read gives ${node.x}`);
  }

  // After stop() the device holds a value JS does not know: the next run starts from it.
  run.stop();
  renderer.flush();
  await turn();
  node.animateProp('x', 0, LINEAR);
  renderer.flush();
  await turn();
  const last = opsIn(renderer, log, node, 'translation').at(-1);
  assert.equal(last.o, 'start');
  assert.equal('from' in last.comps[0], false, 'a run after stop() sent from ' + last.comps[0].from);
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
  // One op: x and y on one curve.
  const [op] = opsIn(renderer, log, node, 'translation');
  const [x, y] = op.comps;
  assert.deepEqual([x.from, x.to], [750, 550]);
  assert.deepEqual([y.from, y.to], [-10, 30]);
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
  assert.deepEqual(requestsOf(renderer, log), [], 'the write reached the device');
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
  const start = opsIn(renderer, log, node, 'translation')[0];
  advance(400);
  await turn();
  run.stop();
  const frozen = node.x;
  assert.equal(frozen, 400);
  renderer.flush();
  await turn();
  assert.equal(opsIn(renderer, log, node, 'translation').at(-1).o, 'stop');
  for (let i = 0; i < 3; i++) {
    advance(100);
    await turn();
    await macrotask();
    assert.equal(node.x, frozen, 'a read after stop() moved');
  }
  assert.deepEqual(translation(node), [400, 0], 'the device did not hold where it was');
  // A report of the stopped run, after the fact.
  renderer.motion.driver.node.props.onReport({ s: 1e9, done: [start.r] });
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
  const retarget = opsIn(renderer, log, node, 'translation').at(-1);
  assert.equal(retarget.o, 'start');
  assert.equal('from' in retarget.comps[0], false);
  // It goes on at the old run's speed (common/carry.ts): 1000 px/s, away from 0.
  assert.equal(retarget.comps[0].v, 1000);
  advance(500);
  await turn();
  const expected = carried(before, 0, 1000, 1000, 500);
  assert.ok(Math.abs(node.x - expected) < 1e-9, `x ${node.x} at the carried curve's ${expected}`);
  // The device plays the curve's keys: within 1/1000 of the run.
  assert.ok(Math.abs(translation(node)[0] - node.x) <= 0.5, `the device presents ${translation(node)[0]}, a read gives ${node.x}`);

  // animate() takes it over from another run, at that run's speed.
  const mid = node.x;
  const speed = (carried(before, 0, 1000, 1000, 500.001) - carried(before, 0, 1000, 1000, 499.999)) / 0.002 * 1000;
  node.animate({ x: 500 }, { duration: 400, easing: 'linear' }).start();
  assert.equal(node.x, mid);
  renderer.flush();
  await turn();
  advance(200);
  await turn();
  const again = carried(mid, 500, speed, 400, 200);
  assert.ok(Math.abs(node.x - again) < 1e-6, `x ${node.x} at the carried curve's ${again}`);
  assert.ok(Math.abs(translation(node)[0] - node.x) <= 0.5, `the device presents ${translation(node)[0]}, a read gives ${node.x}`);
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
      // The keys follow the curve to 1/1000 of the run (roku-curve.test.mjs).
      assert.ok(Math.abs(at - previous) <= step + Math.abs(span) / 1000, `a jump of ${at - previous} at frame ${k}, the curve steps ${step}`);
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

test('R10: a mapping that changes after a stop, or as the next run starts, moves the value only the device knows', async (t) => {
  const { renderer, advance } = setup(t);
  const node = box(renderer);
  renderer.flush();
  await turn();
  const run = node.animateProp('x', 1000, LINEAR);
  renderer.flush();
  await turn();
  advance(400);
  run.stop();
  node.y = 30;
  renderer.flush();
  await turn();
  assert.deepEqual(translation(node), [400, 30]);
  node.translateX = 200;
  renderer.flush();
  await turn();
  assert.deepEqual(translation(node), [600, 30]);
  assert.equal(node.x, 400);
  // The next run starts from the device's value, under a new mount: -50.
  node.animateProp('x', 0, LINEAR);
  node.mountX = 0.5;
  renderer.flush();
  await turn();
  assert.deepEqual(translation(node), [550, 30]);
  advance(500);
  await turn();
  assert.ok(Math.abs(translation(node)[0] - (200 + 150)) < 0.5, 'half way at ' + translation(node)[0]);
});

test('R10: a mapping that changes under a run moves the run at once, and it ends where the flush puts it', async (t) => {
  const { renderer, advance } = setup(t);
  const node = box(renderer);
  renderer.flush();
  await turn();
  const run = node.animateProp('x', 100, LINEAR);
  renderer.flush();
  await turn();
  advance(500);
  node.mountX = 0.5;
  renderer.flush();
  await turn();
  // 50 into its run, moved by the new mount's -50.
  assert.deepEqual(translation(node), [0, 0]);
  assert.equal(node.x, 50);
  advance(250);
  await turn();
  assert.deepEqual(translation(node), [25, 0]);
  advance(250);
  await turn();
  await macrotask();
  assert.equal(run.state, 'stopped');
  assert.deepEqual(translation(node), [50, 0]);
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
    opsIn(renderer, log, node, 'translation').map((op) => op.o),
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
  assert.equal(renderer.motion.attached, 0);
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
  assert.deepEqual(requestsOf(renderer, log), []);
  assert.equal(renderer.motion.attached, 0);
  assert.equal(renderer.motion.live.size, 0);
});

test('stats() counts runs started on each clock and arms no timer', async (t) => {
  const renderer = new SceneGraphRenderer({ flushBudgetMs: Infinity }, createElement('group'));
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

test('while the JS clock steps a prop, a native run reads at its last frame: a scene reads at one time', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 50_000 });
  t.mock.method(performance, 'now', () => Date.now());
  device.manual();
  const renderer = new SceneGraphRenderer({ flushBudgetMs: Infinity }, createElement('group'));
  t.after(() => {
    renderer.destroy();
    device.reset();
  });
  const node = box(renderer, { scale: 1 });
  renderer.flush();
  await turn();
  // Started together, both linear over 400 ms: x on the render thread, scale on the JS clock.
  const x = node.animateProp('x', 400, { duration: 400, easing: 'linear' });
  const scale = node.animateProp('scale', 5, { duration: 400, easing: 'linear' });
  assert.equal(x.nativeClock, true);
  assert.equal(scale.nativeClock, false);
  t.mock.timers.tick(0);
  await turn();
  // Between the frames (1000/60 ms apart) the scale holds its last frame's
  // value, and x reads at that frame too.
  for (const ms of [10, 20, 30, 45, 70, 121]) {
    t.mock.timers.tick(ms - (Date.now() - 50_000));
    await turn();
    const xProgress = node.x / 400;
    const scaleProgress = (node.scaleX - 1) / 4;
    assert.ok(scaleProgress > 0 || ms < 1000 / 60, `the scale did not move by ${ms} ms`);
    assert.ok(Math.abs(xProgress - scaleProgress) < 1e-9, `at ${ms} ms x reads ${xProgress} of its way, the scale ${scaleProgress}`);
  }
  // A late JavaScript clock (its frame two frames old: a busy thread) is not
  // the time of anything: x reads at the turn clock.
  t.mock.timers.setTime(Date.now() + 40);
  await turn();
  assert.ok(Math.abs(node.x - (Date.now() - 50_000)) < 1e-9, `x ${node.x} at ${Date.now() - 50_000} ms, its clock late`);
  scale.stop();
  await turn();
  // With nothing on the JS clock, x reads at the turn clock again.
  assert.ok(Math.abs(node.x - (Date.now() - 50_000)) < 1e-9, `x ${node.x} at ${Date.now() - 50_000} ms`);
});

/** Steps the one clock `ms` at a time for `total` ms; at each step, the device's x and what JS reads. */
async function walk(advance, node, total, ms = 1) {
  const out = [];
  for (let t = 0; t < total; t += ms) {
    advance(ms);
    await turn();
    out.push([translation(node)[0], node.x]);
  }
  return out;
}

for (const rtl of [false, true])
  test(`baked curves: Row's Right then Left inside its run, the device goes on in place and at speed where JS reads it${rtl ? ' (RTL)' : ''}`, async (t) => {
    const { renderer, advance } = setup(t);
    const parent = renderer.createNode({ x: 0, y: 0, w: 1920, h: 200, parent: renderer.root, rtl });
    const node = renderer.createNode({ x: 0, y: 0, w: 3000, h: 50, parent });
    renderer.flush();
    await turn();
    // Device space: mirrored in the parent under RTL.
    const device = (x) => (rtl ? 1920 - x - 3000 : x);
    assert.equal(translation(node)[0], device(0));
    // Row's default curves (handleNavigation.ts): neither has a SceneGraph name.
    node.animateProp('x', -330, { duration: 180, easing: 'cubic-bezier(0.2, 0, 0, 1)' });
    renderer.flush();
    await turn();
    const out = await walk(advance, node, 60);
    for (const [shown, read] of out) assert.ok(Math.abs(shown - device(read)) < 0.5, `the device presents ${shown}, a read gives ${device(read)}`);
    const [d1] = out.at(-1);
    const speed = d1 - out.at(-2)[0];
    node.animateProp('x', 0, { duration: 180, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' });
    renderer.flush();
    await turn();
    const back = await walk(advance, node, 240);
    // The first ms after the takeover moves as the last one before it did: no jump, no stop.
    assert.ok(Math.abs(back[0][0] - d1 - speed) < 0.6, `${d1} then ${back[0][0]}, moving ${speed} a ms`);
    assert.ok(Math.abs(back[1][0] - back[0][0] - speed) < 0.6, `${speed} a ms, then ${back[1][0] - back[0][0]}`);
    for (const [shown, read] of back) assert.ok(Math.abs(shown - device(read)) < 0.5, `the device presents ${shown}, a read gives ${device(read)}`);
    assert.equal(node.x, 0);
    assert.equal(translation(node)[0], device(0));
  });

test('baked curves: a loop with a delay each way plays where JS reads it, holds where stop() leaves it, and takes a write', async (t) => {
  const { renderer, advance } = setup(t);
  const node = box(renderer);
  renderer.flush();
  await turn();
  const run = node.animate({ x: 500 }, { duration: 300, delay: 100, loop: true, stopMethod: 'reverse', easing: 'ease-in-out' }).start();
  renderer.flush();
  await turn();
  // Two and a half laps of 800 ms.
  for (const [shown, read] of await walk(advance, node, 2000, 7)) assert.ok(Math.abs(shown - read) < 0.5, `the device presents ${shown}, a read gives ${read}`);
  assert.equal(run.state, 'running');
  run.stop();
  const held = node.x;
  renderer.flush();
  await turn();
  advance(1000);
  await turn();
  assert.equal(node.x, held);
  assert.ok(Math.abs(translation(node)[0] - held) < 0.5, `stopped at ${held}, the device holds ${translation(node)[0]}`);
  node.x = 42;
  renderer.flush();
  await turn();
  assert.equal(translation(node)[0], 42);
});

test('baked curves: an underdamped spring on alpha plays where JS reads it, held in 0..1', async (t) => {
  const { renderer, advance } = setup(t);
  const node = box(renderer, { alpha: 1 });
  renderer.flush();
  await turn();
  const run = node.animateProp('alpha', 0, { spring: { stiffness: 400, damping: 10 } });
  renderer.flush();
  await turn();
  let low = 1;
  for (let ms = 0; ms < 2000 && run.state === 'running'; ms++) {
    advance(1);
    await turn();
    const shown = device(node.dom).opacity;
    low = Math.min(low, shown);
    assert.ok(shown >= 0 && shown <= 1, 'opacity ' + shown);
    assert.ok(Math.abs(shown - node.alpha) < 2e-3, `the device presents ${shown}, a read gives ${node.alpha}`);
  }
  // It overshot to 0 and was held there.
  assert.equal(low, 0);
  assert.equal(run.state, 'stopped');
  assert.equal(node.alpha, 0);
});

/** Random runs, writes, stops, pauses, replays and mapping changes on one node, by `seed`. */
function actor(renderer, seed) {
  const SETTINGS = [
    { duration: 300, easing: 'ease-in-out' },
    { duration: 170, easing: 'linear' },
    { duration: 200, delay: 60, easing: 'ease-out' },
    { duration: 120, loop: true, stopMethod: 'reverse', easing: 'linear' },
    { duration: 150, delay: 30, loop: true, easing: 'linear' },
    { duration: 100, repeat: 2, repeatDelay: 40, stopMethod: 'reverse', easing: 'ease-out' },
    { spring: { stiffness: 200, damping: 20 } },
  ];
  let state = seed;
  const random = () => (state = (state * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const pick = (list) => list[Math.floor(random() * list.length)];
  const parent = renderer.createNode({ w: 1000, h: 800, rtl: random() < 0.3, parent: renderer.root });
  const node = box(renderer, { x: 10, y: 20, parent });
  const runs = [];
  const ACTIONS = {
    animate() {
      const props = { [pick(['x', 'y'])]: Math.round(random() * 500) };
      if (random() < 0.4) props.x = Math.round(random() * 500);
      if (random() < 0.4) props.alpha = random();
      runs.push(node.animate(props, pick(SETTINGS)).start());
    },
    // The same settings object: a run of its own is retargeted.
    retarget: () => runs.push(node.animateProp(pick(['x', 'y']), Math.round(random() * 500), SETTINGS[0])),
    write: () => (node[pick(['x', 'y'])] = Math.round(random() * 500)),
    alpha: () => (node.alpha = random()),
    stop: (run) => run?.stop(),
    pause: (run) => (run?.state === 'paused' ? run.start() : run?.pause()),
    replay: (run) => run?.start(),
    restore: (run) => run?.restore(),
    background: () => (renderer.pause(), renderer.resume()),
    mountX: () => (node.mountX = pick([0, 0.5, 1])),
    translateX: () => (node.translateX = Math.round(random() * 100)),
    width: () => (node.w = 50 + Math.round(random() * 200)),
  };
  const NAMES = ['animate', 'animate', 'animate', 'animate', ...Object.keys(ACTIONS)];
  const act = () => {
    const name = pick(NAMES);
    ACTIONS[name](runs.length > 0 ? pick(runs) : undefined);
    return name;
  };
  return { node, parent, runs, random, act };
}

test('random runs, writes, stops, pauses, replays and mapping changes: after every flush the device shows what JS reads', async (t) => {
  const { renderer, clock, advance } = setup(t);
  // The renderer's flight timer runs on the test's clock too.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const step = async (ms) => {
    // The turn that read ends before the clock moves: the renderer has one time per turn.
    await turn();
    advance(ms);
    t.mock.timers.tick(ms);
    await turn();
    t.mock.timers.tick(0);
    await turn();
  };
  for (let seed = 1; seed <= 400; seed++) {
    const { node, parent, runs, random, act } = actor(renderer, seed);
    const off = () => {
      const { translation: [x, y], opacity } = device(node.dom);
      return Math.max(Math.abs(x - node.mapped('x', node.x)), Math.abs(y - node.mapped('y', node.y)), 500 * Math.abs(opacity - node.alpha));
    };
    // A read at the instant a loop or a repeat jumps may be on either side of it.
    const past = async () => {
      for (let k = 0; k < 3 && off() > 3; k++) await step(4);
    };
    for (let i = 0; i < 40; i++) {
      if (i > 0) await past();
      const done = [act()];
      if (random() < 0.5) done.push(act());
      renderer.flush();
      await turn();
      await past();
      assert.ok(off() <= 3, `seed ${seed}, step ${i} (${done.join(', ')}): the device is ${off()} off what JS reads`);
      await step(Math.floor(random() * 90));
    }
    for (const run of runs) run.stop();
    renderer.flush();
    await turn();
    assert.equal(device.animations, 0, `seed ${seed}: a pair still plays`);
    assert.deepEqual([renderer.motion.attached, renderer.motion.live.size], [0, 0]);
    parent.destroy();
    await step(1);
  }
  assert.ok(clock.now > 10_000);
});

test('the same on a render thread up to 40 ms behind: at rest the device is where JS reads it', async (t) => {
  const { renderer, clock } = setup(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let checked = 0;
  for (let seed = 1; seed <= 200; seed++) {
    const { node, parent, runs, random, act } = actor(renderer, seed);
    const step = async (ms, behind = Math.floor(random() * 40)) => {
      await turn();
      clock.now += ms;
      device.advance(Math.max(0, clock.now - behind - device.now()));
      t.mock.timers.tick(ms);
      await turn();
      t.mock.timers.tick(0);
      await turn();
    };
    for (let i = 0; i < 40; i++) {
      act();
      renderer.flush();
      await step(Math.floor(random() * 90));
    }
    // Every run that ends does; the loops are stopped.
    for (const run of runs) if (run.state === 'paused') run.start();
    for (let i = 0; i < 40; i++) await step(50);
    for (const run of runs) run.stop();
    await step(50, 0);
    const { translation: [x, y], opacity } = device(node.dom);
    const shown = { x, y, alpha: opacity };
    for (const key of ['x', 'y', 'alpha']) {
      // After a stop() the device keeps a value of its own (R3).
      if (node.motion === null || node.motion[key].truth) continue;
      checked++;
      assert.ok(Math.abs(shown[key] - node.mapped(key, node[key])) < 1e-6, `seed ${seed}: ${key} rests at ${shown[key]}, a read gives ${node.mapped(key, node[key])}`);
    }
    assert.equal(device.animations, 0, `seed ${seed}: a pair still plays`);
    parent.destroy();
    await step(1);
  }
  assert.ok(checked > 200, checked + ' props checked');
});
