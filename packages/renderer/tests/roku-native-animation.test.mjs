// A host that supplies native animations: the JS clock must not run for the
// properties it took, the controller keeps the contract's semantics, and a
// property it refuses falls back to the JavaScript animation.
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
const { createElement } = await import(sdk);
const { SceneGraphRenderer, CompositorAnimation, compositorEasing, nearestNativeEasing } = await import('../dist/roku/index.js');

const realTimeout = globalThis.setTimeout;
const sleep = (ms) => new Promise((resolve) => realTimeout(resolve, ms));

/** A host whose native animations report through `sinks`. */
function nativeHost() {
  const sinks = [];
  const host = {
    createNativeAnimation(node, key, target, settings) {
      // Only x/y/alpha on a motion root, and only without loop bookkeeping:
      // the same gate the Roku host applies.
      if (!node.nativeMotionRoot) return undefined;
      if (key !== 'x' && key !== 'y' && key !== 'alpha') return undefined;
      if (settings.loop || settings.repeat || settings.delay || settings.spring) return undefined;
      const sink = {
        key,
        calls: [],
        serial: 0,
        reply: null,
        disposed: false,
        prepare() {},
        send(action, serial, to, duration) {
          this.serial = serial;
          this.calls.push({ action, to, duration });
          if (action === 'start') node.holdNativeMotion(key);
          this.reply = arguments[5];
        },
        dispose() {
          this.disposed = true;
          node.releaseNativeMotion(key);
        },
      };
      sinks.push(sink);
      return new CompositorAnimation(
        key === 'alpha' ? node.alpha : node[key],
        target,
        settings.duration ?? 0,
        'linear',
        (value) => {
          node[key] = value;
          node.requestRender();
        },
        sink,
      );
    },
  };
  return { host, sinks };
}

// These tests read what one flush wrote. A flush writes for `flushBudgetMs`
// of wall time (8 ms by default) and leaves the rest of the dirty nodes to the
// next one, so on a busy machine one `flush()` is not the whole scene. The
// scenes here get a budget that cannot run out; roku-flush-budget.test.mjs
// covers the budget itself, on a clock the test moves.
function scene(t, host = nativeHost().host) {
  const renderer = new SceneGraphRenderer({ flushBudgetMs: Infinity }, createElement('group'), host);
  t.after(() => renderer.destroy());
  return renderer;
}

test('a native property runs without a JS frame timer', async (t) => {
  const { host, sinks } = nativeHost();
  const renderer = scene(t, host);
  const node = renderer.createNode({ x: 10, y: 20, w: 40, h: 40, color: 0xff0000ff, parent: renderer.root });
  renderer.flush();

  const armed = [];
  globalThis.setTimeout = (callback, ms, ...rest) => {
    armed.push(ms);
    return realTimeout(callback, ms, ...rest);
  };
  try {
    const controller = node.animateProp('x', 90, { duration: 1000, easing: 'linear' });
    await sleep(30);
    assert.equal(controller.state, 'running');
    // No frame clock: the one timer is the run's deadline, its duration and
    // 250 ms for an end report that never comes.
    assert.equal(armed.length, 1, 'timers armed for a native animation: ' + armed.join(', '));
    assert.ok(armed[0] > 1200 && armed[0] <= 1250, 'a timer of ' + armed[0] + ' ms');
    assert.equal(renderer.animator.running, false, 'the animator thinks a JS animation is running');
    assert.deepEqual(sinks.map((sink) => [sink.key, sink.calls[0].action, sink.calls[0].duration]), [['x', 'start', 1000]]);
    assert.equal(node.nativeMotionOwned?.has('x'), true, 'the render thread does not own the property');
    // The JS value stays at the start until the render thread reports the end.
    assert.equal(node.x, 10);
  } finally {
    globalThis.setTimeout = realTimeout;
  }

  const sink = sinks[0];
  sink.reply({ serial: sink.serial, state: 'stopped', value: 90 });
  assert.equal(node.x, 90);
  assert.equal(renderer.animator.running, false);
  assert.equal(sink.disposed, false);
});

/** Live timers armed with a delay (the flight deadline; not the 0 ms flush), and how many were armed. */
function delayedTimers(t) {
  const set = globalThis.setTimeout;
  const clear = globalThis.clearTimeout;
  const live = new Set();
  let armed = 0;
  globalThis.setTimeout = (fn, ms, ...rest) => {
    if (!(ms > 0)) return set(fn, ms, ...rest);
    armed++;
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
  return { live: () => live.size, armed: () => armed };
}

/** Lets promise callbacks run without letting the (mocked) timers run. */
const microtasks = () => new Promise((resolve) => setImmediate(resolve));

test('a native run whose stopped report is lost ends at its deadline, at its target', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  t.mock.method(performance, 'now', () => Date.now());
  const warnings = [];
  t.mock.method(console, 'warn', (...args) => warnings.push(args.join(' ')));
  const { host, sinks } = nativeHost();
  const renderer = scene(t, host);
  const node = renderer.createNode({ x: 10, y: 20, w: 40, h: 40, color: 0xff0000ff, parent: renderer.root });
  renderer.flush();
  let idles = 0;
  renderer.on('idle', () => idles++);

  const sent = Date.now();
  const controller = node.animateProp('x', 90, { duration: 1000, easing: 'linear' });
  let resolvedAt = null;
  void controller.waitUntilStopped().then(() => (resolvedAt = Date.now()));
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
  assert.equal(node.nativeMotionOwned?.has('x') ?? false, false, 'the render thread still owns x');
  t.mock.timers.tick(0);
  assert.deepEqual(node.dom.props.translation, [90, 20]);
  assert.equal(idles, 1);
  assert.deepEqual(warnings.filter((line) => line.includes('ROKU_MOTION_LOST')), ['ROKU_MOTION_LOST x']);

  // A report that comes after all changes nothing and is not logged again.
  const sink = sinks[0];
  sink.reply({ serial: sink.serial, state: 'stopped', value: 70 });
  t.mock.timers.tick(2000);
  assert.equal(node.x, 90);
  assert.equal(warnings.filter((line) => line.includes('ROKU_MOTION_LOST')).length, 1);
});

test('runs in flight share one timer, armed only while a run is in flight', async (t) => {
  const timers = delayedTimers(t);
  const { host, sinks } = nativeHost();
  const renderer = scene(t, host);
  const a = renderer.createNode({ x: 0, y: 0, w: 20, h: 20, parent: renderer.root });
  const b = renderer.createNode({ x: 0, y: 40, w: 20, h: 20, parent: renderer.root });
  renderer.flush();
  assert.equal(timers.live(), 0);

  const first = a.animateProp('x', 90, { duration: 10_000 });
  const second = b.animateProp('x', 90, { duration: 20_000 });
  assert.equal(timers.live(), 1);
  assert.equal(timers.armed(), 1, 'a later deadline armed a timer of its own');
  // An earlier deadline moves the one timer.
  const third = b.animateProp('y', 50, { duration: 5_000 });
  assert.equal(timers.live(), 1);
  first.stop();
  second.stop();
  assert.equal(timers.live(), 1);
  third.stop();
  assert.equal(timers.live(), 0, 'a timer is armed with nothing in flight');

  // A paused run is not in flight.
  const paused = a.animateProp('x', 0, { duration: 10_000 });
  assert.equal(timers.live(), 1);
  paused.pause();
  assert.equal(timers.live(), 0, 'a paused run kept a timer');
  paused.start();
  assert.equal(timers.live(), 1);
  const sink = sinks.at(-1);
  sink.reply({ serial: sink.serial, state: 'stopped', value: 0 });
  assert.equal(paused.state, 'stopped');
  assert.equal(timers.live(), 0, 'a timer is armed after the runs settled');
});

test('destroying a node mid-run resolves waitUntilStopped, on either clock', async (t) => {
  const { host } = nativeHost();
  const renderer = scene(t, host);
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

test('the props a host animates on the render thread are the backend\'s compositorProps', (t) => {
  // No host: every animation runs on the JavaScript clock.
  assert.deepEqual(scene(t, {}).capabilities.compositorProps, []);
  const { host } = nativeHost();
  host.compositorProps = ['x', 'y', 'alpha'];
  const capabilities = scene(t, host).capabilities;
  assert.deepEqual(capabilities.compositorProps, ['x', 'y', 'alpha']);
  assert.equal(capabilities.effects.length, 6);
});

test('a native run reports its progress and speed by the clock', async (t) => {
  const { host, sinks } = nativeHost();
  const renderer = scene(t, host);
  const node = renderer.createNode({ x: 10, y: 20, w: 40, h: 40, color: 0xff0000ff, parent: renderer.root });
  renderer.flush();

  // 1000 units in 20 s on the device's linear curve: 50 units per second all the way.
  const controller = node.animateProp('x', 1010, { duration: 20000, easing: 'linear' });
  await sleep(100);
  assert.ok(controller.progress >= 0.0049 && controller.progress < 1, `progress ${controller.progress} after 100 ms of 20 s`);
  assert.ok(Math.abs(controller.velocity - 50) < 1e-6, `velocity ${controller.velocity}`);
  // The JavaScript side still holds the starting value: the speed is an estimate from the curve.
  assert.equal(node.x, 10);

  controller.pause();
  assert.equal(controller.velocity, 0);
  controller.start();
  const sink = sinks[0];
  sink.reply({ serial: sink.serial, state: 'stopped', value: 1010 });
  assert.equal(controller.state, 'stopped');
  assert.equal(controller.velocity, 0);
  assert.equal(controller.progress, 0);
});

test('start() on a native run that is over plays it again from where it began', async (t) => {
  const { host, sinks } = nativeHost();
  const renderer = scene(t, host);
  const node = renderer.createNode({ x: 10, y: 20, w: 40, h: 40, color: 0xff0000ff, parent: renderer.root });
  renderer.flush();

  const controller = node.animate({ x: 90 }, { duration: 1000, easing: 'linear' }).start();
  const sink = sinks[0];
  const requests = [];
  const send = sink.send;
  sink.send = function (action, serial, to, duration, easing, reply, from) {
    requests.push({ action, to, duration, from });
    return send.apply(this, arguments);
  };
  sink.reply({ serial: sink.serial, state: 'stopped', value: 90 });
  assert.equal(controller.state, 'stopped');
  assert.equal(node.x, 90);

  controller.start();
  assert.equal(controller.state, 'running');
  // The render thread is told where to begin; without `from` it would begin at 90, where the node rests.
  assert.deepEqual(requests, [{ action: 'start', to: 90, duration: 1000, from: 10 }]);
  assert.equal(node.x, 10);
  sink.reply({ serial: sink.serial, state: 'stopped', value: 90 });
  assert.equal(controller.state, 'stopped');
  assert.equal(node.x, 90);
});

test('stop, pause, resume and restore reach the sink', async (t) => {
  const { host, sinks } = nativeHost();
  const renderer = scene(t, host);
  const node = renderer.createNode({ x: 0, y: 0, w: 20, h: 20, parent: renderer.root });
  renderer.flush();

  const controller = node.animateProp('alpha', 0, { duration: 500 });
  const sink = sinks[0];
  controller.pause();
  assert.equal(controller.state, 'paused');
  assert.equal(sink.calls.at(-1).action, 'pause');
  controller.start();
  assert.equal(sink.calls.at(-1).action, 'resume');
  sink.reply({ serial: sink.serial, state: 'paused', value: 0.75 });
  assert.equal(node.alpha, 0.75, 'a paused value is published');

  controller.stop();
  assert.equal(controller.state, 'stopped');
  assert.equal(sink.calls.at(-1).action, 'stop');

  // restore goes back to the value the run started from, at once.
  const second = node.animateProp('alpha', 0.2, { duration: 500 });
  const restoreSink = sinks.at(-1);
  second.restore();
  assert.equal(node.alpha, 0.75);
  assert.equal(restoreSink.calls.at(-1).action, 'start');
  assert.equal(restoreSink.calls.at(-1).duration, 0);
  assert.equal(second.state, 'stopped');
});

test('a property the host refuses falls back to the JS clock', async (t) => {
  const { host, sinks } = nativeHost();
  const renderer = scene(t, host);
  const node = renderer.createNode({ x: 0, y: 0, w: 20, h: 20, parent: renderer.root });
  renderer.flush();

  const controller = node.animateProp('scale', 2, { duration: 20, easing: 'linear' });
  assert.equal(sinks.length, 0, 'scale was handed to the render thread');
  assert.equal(renderer.animator.running, true, 'the JS animator did not take the fallback');
  await controller.waitUntilStopped();
  assert.equal(node.scaleX, 2);
  assert.equal(renderer.animator.running, false);
});

test('an x run on a named easing that takes over a running x run stays on the compositor', async (t) => {
  const { host, sinks } = nativeHost();
  const renderer = scene(t, host);
  const node = renderer.createNode({ x: 0, y: 0, w: 20, h: 20, parent: renderer.root });
  renderer.flush();

  // A spring runs on the JavaScript clock. The eased run that takes x from it
  // goes to the render thread (without the spring's speed), and the spring stops.
  const spring = node.animateProp('x', 500, { spring: { duration: 500 } });
  assert.equal(sinks.length, 0, 'a spring was handed to the render thread');
  await sleep(40);
  assert.equal(spring.state, 'running');
  assert.ok(spring.velocity > 0, `the spring is not moving: ${spring.velocity}`);
  const eased = node.animateProp('x', 200, { duration: 300, easing: 'ease-out' });
  assert.equal(sinks.length, 1, 'the run that took x from a spring fell back to the JS clock');
  assert.deepEqual(sinks[0].calls.map((call) => call.action), ['start']);
  assert.equal(spring.state, 'stopped');
  assert.equal(eased.state, 'running');
  assert.equal(renderer.animator.running, false, 'the stopped spring still runs on the JS clock');

  // A run on another named easing takes x from the native run: it stays on
  // the render thread too, and the run it took x from is stopped and let go.
  const next = node.animateProp('x', 50, { duration: 300, easing: 'ease-in-out' });
  assert.equal(sinks.length, 2, 'the run that took x from a native run fell back to the JS clock');
  assert.deepEqual(sinks[0].calls.map((call) => call.action), ['start', 'stop']);
  assert.equal(sinks[0].disposed, true);
  assert.deepEqual(sinks[1].calls.map((call) => call.action), ['start']);
  assert.equal(eased.state, 'stopped');
  assert.equal(next.state, 'running');
  assert.equal(node.nativeMotionOwned?.has('x'), true, 'the render thread does not own x');
  assert.equal(renderer.animator.running, false);
});

test('a loop stays on the JS clock', async (t) => {
  const { host, sinks } = nativeHost();
  const renderer = scene(t, host);
  const node = renderer.createNode({ x: 0, y: 0, w: 20, h: 20, parent: renderer.root });
  renderer.flush();

  const controller = node.animateProp('x', 10, { duration: 5, loop: true });
  assert.equal(sinks.length, 0, 'a looping animation was handed to the render thread');
  assert.equal(renderer.animator.running, true);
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
