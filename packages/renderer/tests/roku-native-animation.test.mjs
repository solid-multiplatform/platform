// x, y and alpha of a SolidMotionGroup node run on the render thread (the
// SDK fake's model of the component): the JS clock does not run for them, the
// controller keeps the contract's semantics, and a prop or setting the device
// cannot run stays on the JavaScript clock.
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
const { SceneGraphRenderer, compositorEasing, nearestNativeEasing } = await import('../dist/roku/index.js');

const realTimeout = globalThis.setTimeout;
const sleep = (ms) => new Promise((resolve) => realTimeout(resolve, ms));
/** Lets the SDK's transaction commit and a report reach the renderer, without letting timers run. */
const microtasks = () => new Promise((resolve) => setImmediate(resolve));

const NATIVE = { nativeMotion: true };

// These tests read what one flush wrote. A flush writes for `flushBudgetMs`
// of wall time (8 ms by default) and leaves the rest of the dirty nodes to the
// next one, so on a busy machine one `flush()` is not the whole scene. The
// scenes here get a budget that cannot run out; roku-flush-budget.test.mjs
// covers the budget itself, on a clock the test moves.
function scene(t, host = NATIVE) {
  const renderer = new SceneGraphRenderer({ flushBudgetMs: Infinity }, createElement('group'), host);
  t.after(() => {
    renderer.destroy();
    device.reset();
  });
  return renderer;
}

/** The requests the device got for `field` of `node` from now on. */
function requests(node, field) {
  const log = device.record();
  return () =>
    log.flatMap((transaction) => transaction.filter((op) => op.k === 'set' && op.node === node.dom && op.name === field).map((op) => op.value));
}

/** Live timers armed with a delay (the flight deadline; not a 0 ms flush), and the delays armed. */
function delayedTimers(t) {
  const set = globalThis.setTimeout;
  const clear = globalThis.clearTimeout;
  const live = new Set();
  const armed = [];
  globalThis.setTimeout = (fn, ms, ...rest) => {
    if (!(ms > 0)) return set(fn, ms, ...rest);
    armed.push(ms);
    const id = set(() => {
      live.delete(id);
      fn(...rest);
    }, ms);
    live.add(id);
    return id;
  };
  globalThis.clearTimeout = (id) => {
    live.delete(id);
    return clear(id);
  };
  t.after(() => {
    globalThis.setTimeout = set;
    globalThis.clearTimeout = clear;
  });
  return { live: () => live.size, armed };
}

test('a native property runs without a JS frame timer', async (t) => {
  // The render clock moves only when the test says, so the fake device arms nothing either.
  device.manual();
  const renderer = scene(t);
  const node = renderer.createNode({ x: 10, y: 20, w: 40, h: 40, color: 0xff0000ff, parent: renderer.root });
  renderer.flush();
  const sent = requests(node, 'xRequest');
  const timers = delayedTimers(t);

  const controller = node.animateProp('x', 90, { duration: 1000, easing: 'linear' });
  await sleep(30);
  assert.equal(controller.state, 'running');
  // No frame clock: the one timer is the run's deadline, its duration and
  // 250 ms for an end report that never comes.
  assert.equal(timers.armed.length, 1, 'timers armed for a native animation: ' + timers.armed.join(', '));
  assert.ok(timers.armed[0] > 1200 && timers.armed[0] <= 1250, 'a timer of ' + timers.armed[0] + ' ms');
  assert.equal(renderer.animator.running, false, 'the animator thinks a JS animation is running');
  assert.equal(renderer.stats().jsFrames, 0);
  assert.deepEqual(
    sent().map(({ action, to, from, duration, easing }) => ({ action, to, from, duration, easing })),
    [{ action: 'start', to: 90, from: 10, duration: 1, easing: 'linear' }],
  );
  // Reads are the presentation, estimated from the curve between the start and the target.
  assert.ok(node.x > 10 && node.x < 90, 'x read ' + node.x + ' 30 ms into a 1 s run');

  device.advance(1000);
  await microtasks();
  assert.equal(controller.state, 'stopped');
  assert.equal(node.x, 90);
  assert.equal(device(node.dom).translation[0], 90);
  assert.equal(renderer.animator.running, false);
});

test('a native run whose stopped report is lost ends at its deadline, at its target', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  t.mock.method(performance, 'now', () => Date.now());
  const warnings = [];
  t.mock.method(console, 'warn', (...args) => warnings.push(args.join(' ')));
  const renderer = scene(t);
  const node = renderer.createNode({ x: 10, y: 20, w: 40, h: 40, color: 0xff0000ff, parent: renderer.root });
  renderer.flush();
  await microtasks();
  let idles = 0;
  renderer.on('idle', () => idles++);
  // The device ends the run; its report never reaches the renderer.
  device.lose = (handle, field, value) => handle === node.dom && field === 'xState' && value.state === 'stopped';

  const sent = Date.now();
  const controller = node.animateProp('x', 90, { duration: 1000, easing: 'linear' });
  let resolvedAt = null;
  void controller.waitUntilStopped().then(() => (resolvedAt = Date.now()));
  t.mock.timers.tick(0);
  await microtasks();
  t.mock.timers.tick(1249);
  await microtasks();
  assert.equal(resolvedAt, null, 'the run ended before its deadline');
  assert.equal(controller.state, 'running');
  assert.equal(idles, 0);
  t.mock.timers.tick(1);
  await microtasks();
  assert.equal(resolvedAt, sent + 1000 + 250);
  assert.equal(controller.state, 'stopped');
  assert.equal(node.x, 90);
  t.mock.timers.tick(0);
  await microtasks();
  assert.deepEqual(device(node.dom).translation, [90, 20]);
  assert.equal(idles, 1);
  assert.deepEqual(warnings.filter((line) => line.includes('ROKU_MOTION_LOST')), ['ROKU_MOTION_LOST x']);

  // A report that comes after all changes nothing and is not logged again.
  const start = node.dom.props.xRequest;
  node.dom.props.onXState({ serial: start.serial, state: 'stopped', value: 70 });
  t.mock.timers.tick(2000);
  await microtasks();
  assert.equal(node.x, 90);
  assert.equal(warnings.filter((line) => line.includes('ROKU_MOTION_LOST')).length, 1);
});

test('runs in flight share one timer, armed only while a run is in flight', async (t) => {
  device.manual();
  const renderer = scene(t);
  const a = renderer.createNode({ x: 0, y: 0, w: 20, h: 20, parent: renderer.root });
  const b = renderer.createNode({ x: 0, y: 40, w: 20, h: 20, parent: renderer.root });
  renderer.flush();
  const timers = delayedTimers(t);
  assert.equal(timers.live(), 0);

  const first = a.animateProp('x', 90, { duration: 10_000 });
  const second = b.animateProp('x', 90, { duration: 20_000 });
  // In flight from the flush that sends them.
  assert.equal(timers.live(), 0);
  renderer.flush();
  assert.equal(timers.live(), 1);
  assert.equal(timers.armed.length, 1, 'a later deadline armed a timer of its own');
  // An earlier deadline moves the one timer.
  const third = b.animateProp('y', 50, { duration: 5_000 });
  renderer.flush();
  assert.equal(timers.live(), 1);
  first.stop();
  second.stop();
  assert.equal(timers.live(), 1);
  third.stop();
  assert.equal(timers.live(), 0, 'a timer is armed with nothing in flight');

  // A paused run is not in flight. (Its target is not where the device has
  // x: a start that is already there is over at once.)
  const paused = a.animateProp('x', 45, { duration: 10_000 });
  renderer.flush();
  assert.equal(timers.live(), 1);
  paused.pause();
  assert.equal(timers.live(), 0, 'a paused run kept a timer');
  paused.start();
  assert.equal(timers.live(), 1);
  renderer.flush();
  await microtasks();
  assert.equal(paused.state, 'running');
  device.advance(10_000);
  await microtasks();
  assert.equal(paused.state, 'stopped');
  assert.equal(timers.live(), 0, 'a timer is armed after the runs settled');
});

test('destroying a node mid-run resolves waitUntilStopped, on either clock', async (t) => {
  const renderer = scene(t);
  const node = renderer.createNode({ x: 0, y: 0, w: 20, h: 20, parent: renderer.root });
  renderer.flush();
  const js = node.animateProp('scale', 2, { duration: 10_000 });
  const native = node.animateProp('x', 90, { duration: 10_000 });
  assert.equal(native.nativeClock, true);
  assert.equal(js.nativeClock, false);
  const both = Promise.all([js.waitUntilStopped(), native.waitUntilStopped()]);
  node.destroy();
  const outcome = await Promise.race([both.then(() => 'resolved'), sleep(500).then(() => 'pending')]);
  assert.equal(outcome, 'resolved');
  assert.deepEqual([js.state, native.state], ['stopped', 'stopped']);
  assert.equal(renderer.animator.running, false);

  // Destroying the renderer ends what is left on the JavaScript clock.
  const other = new SceneGraphRenderer({ flushBudgetMs: Infinity }, createElement('group'));
  const box = other.createNode({ x: 0, y: 0, w: 20, h: 20, parent: other.root });
  const run = box.animateProp('x', 50, { duration: 10_000 });
  const ended = run.waitUntilStopped();
  other.destroy();
  assert.equal(await Promise.race([ended.then(() => 'resolved'), sleep(500).then(() => 'pending')]), 'resolved');
});

test("the props the render thread animates are the backend's compositorProps", (t) => {
  // No motion component: every animation runs on the JavaScript clock.
  assert.deepEqual(scene(t, {}).capabilities.compositorProps, []);
  const capabilities = scene(t, NATIVE).capabilities;
  assert.deepEqual(capabilities.compositorProps, ['x', 'y', 'alpha']);
  assert.equal(capabilities.effects.length, 6);
});

test('a native run reports its progress and speed by the clock', async (t) => {
  device.manual();
  const renderer = scene(t);
  const node = renderer.createNode({ x: 10, y: 20, w: 40, h: 40, color: 0xff0000ff, parent: renderer.root });
  renderer.flush();

  // 1000 units in 20 s on the device's linear curve: 50 units per second all the way.
  const controller = node.animateProp('x', 1010, { duration: 20000, easing: 'linear' });
  renderer.flush();
  await sleep(100);
  assert.ok(controller.progress >= 0.0049 && controller.progress < 1, `progress ${controller.progress} after 100 ms of 20 s`);
  assert.ok(Math.abs(controller.velocity - 50) < 1e-6, `velocity ${controller.velocity}`);
  // A read in the same turn is the curve at the same clock.
  assert.ok(Math.abs(node.x - (10 + 1000 * controller.progress)) < 1e-9, `x ${node.x} at progress ${controller.progress}`);

  controller.pause();
  assert.equal(controller.velocity, 0);
  controller.start();
  renderer.flush();
  await microtasks();
  device.advance(20_000);
  await microtasks();
  assert.equal(controller.state, 'stopped');
  assert.equal(controller.velocity, 0);
  assert.equal(controller.progress, 0);
  assert.equal(node.x, 1010);
});

test('start() on a native run that is over plays it again from where it began', async (t) => {
  device.manual();
  const renderer = scene(t);
  const node = renderer.createNode({ x: 10, y: 20, w: 40, h: 40, color: 0xff0000ff, parent: renderer.root });
  renderer.flush();

  const controller = node.animate({ x: 90 }, { duration: 1000, easing: 'linear' }).start();
  renderer.flush();
  await microtasks();
  device.advance(1000);
  await microtasks();
  assert.equal(controller.state, 'stopped');
  assert.equal(node.x, 90);

  const sent = requests(node, 'xRequest');
  controller.start();
  assert.equal(controller.state, 'running');
  assert.equal(node.x, 10);
  renderer.flush();
  await microtasks();
  // The render thread is told where to begin; without `from` it would begin at 90, where the node rests.
  assert.deepEqual(sent().map(({ action, to, duration, from }) => ({ action, to, duration, from })), [
    { action: 'start', to: 90, duration: 1, from: 10 },
  ]);
  assert.equal(device(node.dom).translation[0], 10);
  device.advance(1000);
  await microtasks();
  assert.equal(controller.state, 'stopped');
  assert.equal(node.x, 90);
  assert.equal(device(node.dom).translation[0], 90);
});

test('stop, pause, resume and restore reach the device', async (t) => {
  device.manual();
  const renderer = scene(t);
  const node = renderer.createNode({ x: 0, y: 0, w: 20, h: 20, parent: renderer.root });
  renderer.flush();

  const sent = requests(node, 'alphaRequest');
  const controller = node.animateProp('alpha', 0, { duration: 500 });
  renderer.flush();
  controller.pause();
  assert.equal(controller.state, 'paused');
  renderer.flush();
  const held = node.alpha;
  await sleep(20);
  assert.equal(node.alpha, held, 'a paused run moved');
  controller.start();
  renderer.flush();
  await sleep(20);
  controller.stop();
  assert.equal(controller.state, 'stopped');
  renderer.flush();
  await microtasks();
  assert.deepEqual(sent().map((request) => request.action), ['start', 'pause', 'resume', 'stop']);
  const stoppedAt = node.alpha;
  assert.ok(stoppedAt > 0 && stoppedAt < 1, 'alpha ' + stoppedAt + ' after stop()');

  // restore goes back to the value the run started from, at once.
  const second = node.animateProp('alpha', 0.2, { duration: 500 });
  second.restore();
  assert.equal(second.state, 'stopped');
  assert.equal(node.alpha, stoppedAt);
  renderer.flush();
  await microtasks();
  // The start never went out; the value it began at is written.
  assert.deepEqual(sent().map((request) => request.action), ['start', 'pause', 'resume', 'stop']);
  assert.equal(device(node.dom).opacity, stoppedAt);
});

/** The motion requests `node` was sent. */
const motionRequests = (node) => ['xRequest', 'yRequest', 'alphaRequest'].filter((field) => node.dom.props[field] !== undefined);

test('a prop the render thread does not run stays on the JS clock', async (t) => {
  const renderer = scene(t);
  const node = renderer.createNode({ x: 0, y: 0, w: 20, h: 20, parent: renderer.root });
  renderer.flush();

  const controller = node.animateProp('scale', 2, { duration: 20, easing: 'linear' });
  assert.equal(renderer.animator.running, true, 'the JS animator did not take the prop');
  await controller.waitUntilStopped();
  assert.deepEqual(motionRequests(node), [], 'scale was handed to the render thread');
  assert.equal(node.scaleX, 2);
  assert.equal(renderer.animator.running, false);
});

test('an x run on a named easing that takes over a running x run stays on the render thread', async (t) => {
  const renderer = scene(t);
  const node = renderer.createNode({ x: 0, y: 0, w: 20, h: 20, parent: renderer.root });
  renderer.flush();
  const sent = requests(node, 'xRequest');

  // A spring runs on the JavaScript clock. The eased run that takes x from it
  // goes to the render thread (without the spring's speed), and the spring stops.
  const spring = node.animateProp('x', 500, { spring: { duration: 500 } });
  assert.equal(spring.nativeClock, false, 'a spring was handed to the render thread');
  await sleep(40);
  assert.equal(spring.state, 'running');
  assert.ok(spring.velocity > 0, `the spring is not moving: ${spring.velocity}`);
  const eased = node.animateProp('x', 200, { duration: 300, easing: 'ease-out' });
  assert.equal(eased.nativeClock, true, 'the run that took x from a spring fell back to the JS clock');
  assert.equal(spring.state, 'stopped');
  assert.equal(eased.state, 'running');
  assert.equal(renderer.animator.running, false, 'the stopped spring still runs on the JS clock');
  // Where the spring left x: the run's start, read before the flush sends it.
  const taken = node.x;
  renderer.flush();
  await microtasks();
  assert.deepEqual(sent().map((request) => [request.action, request.from]), [['start', taken]]);

  // A run on another named easing takes x from the native run: it stays on
  // the render thread too, and starts where the device has x.
  const next = node.animateProp('x', 50, { duration: 300, easing: 'ease-in-out' });
  assert.equal(next.nativeClock, true, 'the run that took x from a native run fell back to the JS clock');
  assert.equal(eased.state, 'stopped');
  assert.equal(next.state, 'running');
  renderer.flush();
  await microtasks();
  const requests_ = sent();
  assert.deepEqual(requests_.map((request) => request.action), ['start', 'start']);
  assert.equal('from' in requests_[1], false, 'the run that took x over sent from ' + requests_[1].from);
  assert.equal(renderer.animator.running, false);
});

test('a loop stays on the JS clock', async (t) => {
  const renderer = scene(t);
  const node = renderer.createNode({ x: 0, y: 0, w: 20, h: 20, parent: renderer.root });
  renderer.flush();

  const controller = node.animateProp('x', 10, { duration: 5, loop: true });
  assert.equal(renderer.animator.running, true);
  renderer.flush();
  assert.deepEqual(motionRequests(node), [], 'a looping animation was handed to the render thread');
  controller.stop();
  assert.equal(controller.state, 'stopped');
});

// The easing name goes to `Animation.easeFunction` as it is. These are the
// names the device has; one it does not know is not reported as an error.
const ROKU_EASE_FUNCTIONS = new Set([
  'linear',
  'inQuad', 'inCubic', 'inQuartic', 'inQuintic', 'inExpo',
  'outQuad', 'outCubic', 'outQuartic', 'outQuintic', 'outExpo',
  'inOutQuad', 'inOutCubic', 'inOutQuartic', 'inOutQuintic', 'inOutExpo',
]);

test('a bezier near a SceneGraph curve takes that curve, and the framework defaults map as documented', () => {
  const easing = (value) => compositorEasing({ duration: 200, easing: value });
  // Row and Column's default transitions: packages/platform handleNavigation.ts.
  assert.equal(easing('cubic-bezier(0.2, 0, 0, 1)'), 'outCubic');
  assert.equal(easing('cubic-bezier(0.2, 1, 0.8, 1)'), 'outCubic');
  assert.equal(easing('cubic-bezier(0.3, 0, 0.2, 1)'), 'outQuad');
  // Nearest is outQuad at 9.9% RMS, past the tolerance: the JavaScript clock keeps it exact.
  assert.equal(easing('cubic-bezier(0.4, 0, 0.2, 1)'), undefined);
  // The CSS keywords' own beziers.
  assert.equal(easing('cubic-bezier(0.42, 0, 0.58, 1)'), 'inOutQuad');
  assert.equal(easing('cubic-bezier(0, 0, 1, 1)'), 'linear');
  // An overshoot is no named curve, though outQuintic is within the tolerance on average.
  assert.equal(easing('cubic-bezier(0.34, 1.56, 0.64, 1)'), undefined);
  assert.equal(easing('cubic-bezier(nonsense)'), undefined);
  assert.equal(easing('steps(4)'), undefined);
});

test('a contract easing name takes the SceneGraph curve nearest its CSS curve', () => {
  const easing = (value) => compositorEasing({ duration: 200, easing: value });
  assert.equal(easing('linear'), 'linear');
  // CSS `ease` starts fast: the device's inOutQuad, its name here before, is 21% RMS away.
  assert.equal(easing('ease'), 'outQuad');
  assert.equal(easing('ease-in'), 'inQuad');
  assert.equal(easing('ease-out'), 'outQuad');
  assert.equal(easing('ease-in-out'), 'inOutQuad');
  assert.equal(easing('ease-out-cubic'), 'outCubic');
  assert.equal(easing('ease-in-out-circ'), 'inOutQuintic');
  // An overshoot and a step are no SceneGraph curve: the JavaScript clock runs them.
  assert.equal(easing('ease-out-back'), undefined);
  assert.equal(easing('step-end'), undefined);
  assert.equal(easing('no-such-easing'), undefined);
});

test('every easing sent to the device is one of its own names', () => {
  const grid = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1];
  let matched = 0;
  for (const x1 of grid)
    for (const y1 of grid)
      for (const x2 of grid)
        for (const y2 of grid) {
          const name = nearestNativeEasing(`cubic-bezier(${x1}, ${y1}, ${x2}, ${y2})`);
          if (name === undefined) continue;
          matched++;
          assert.ok(ROKU_EASE_FUNCTIONS.has(name), `${name} is not a SceneGraph easeFunction`);
        }
  assert.ok(matched > 0);
  for (const keyword of ['linear', 'ease', 'ease-in', 'ease-out', 'ease-in-out', 'cubicOut']) {
    const name = compositorEasing({ duration: 200, easing: keyword });
    assert.ok(ROKU_EASE_FUNCTIONS.has(name), `${keyword} maps to ${name}`);
  }
});

test('a setting the device cannot run keeps the JavaScript clock whatever the easing', () => {
  for (const extra of [{ delay: 10 }, { loop: true }, { repeat: 2 }, { stopMethod: 'reverse' }]) {
    assert.equal(compositorEasing({ duration: 200, easing: 'cubic-bezier(0.2, 0, 0, 1)', ...extra }), undefined);
  }
});
