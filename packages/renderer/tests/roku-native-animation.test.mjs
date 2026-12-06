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
      if (settings.loop || settings.repeat || settings.delay) return undefined;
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

  let armed = 0;
  globalThis.setTimeout = (...args) => {
    armed++;
    return realTimeout(...args);
  };
  try {
    const controller = node.animateProp('x', 90, { duration: 1000, easing: 'linear' });
    await sleep(30);
    assert.equal(controller.state, 'running');
    assert.equal(armed, 0, 'the JS clock armed a timer for a native animation');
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
