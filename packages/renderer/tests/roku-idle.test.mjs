// 'idle' on the Roku SceneGraph backend means settled (contracts.ts: "a frame
// ends with nothing left to draw"): no dirty node, no flush pending, no
// JavaScript-clock run and no native run in flight. It fires once per settle,
// and once it has fired the renderer schedules nothing until something changes.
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
const { SceneGraphRenderer, CompositorAnimation } = await import('../dist/roku/index.js');
const { Flight } = await import('../dist/roku/motion/flight.js');

const RED = 0xff0000ff;
const realTimeout = globalThis.setTimeout;
const sleep = (ms) => new Promise((resolve) => realTimeout(resolve, ms));

/**
 * A host whose native x/y/alpha runs report only when the test replies through
 * `sinks`. As the Roku host does, a sink hands its prop back to the JS flush
 * when it reports stopped.
 */
function nativeHost() {
  const sinks = [];
  const host = {
    createNativeAnimation(node, key, target, settings) {
      if (!node.nativeMotionRoot) return undefined;
      if (key !== 'x' && key !== 'y' && key !== 'alpha') return undefined;
      const sink = {
        key,
        serial: 0,
        prepare() {},
        reply: null,
        send(action, serial, to, duration, easing, reply) {
          this.serial = serial;
          this.reply = (feedback) => {
            reply(feedback);
            if (feedback.state === 'stopped') node.releaseNativeMotion(key);
          };
          if (action === 'start') node.holdNativeMotion(key);
        },
        dispose() {
          node.releaseNativeMotion(key);
        },
      };
      sinks.push(sink);
      return new CompositorAnimation(
        node[key],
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

/** A renderer and the number of 'idle' events it has emitted. */
function scene(t, { host, settings = { flushBudgetMs: Infinity } } = {}) {
  const renderer = new SceneGraphRenderer(settings, createElement('group'), host);
  t.after(() => renderer.destroy());
  const idle = { count: 0 };
  renderer.on('idle', () => idle.count++);
  return { renderer, idle };
}

/** Lets the timer queue run until the renderer's scheduled flushes are done. */
async function settle() {
  for (let i = 0; i < 4; i++) await sleep(0);
}

/** Counts setTimeout/setInterval calls until `stop()`. */
function countTimers(t) {
  const set = globalThis.setTimeout;
  const every = globalThis.setInterval;
  const counts = { calls: 0 };
  globalThis.setTimeout = (...args) => {
    counts.calls++;
    return set(...args);
  };
  globalThis.setInterval = (...args) => {
    counts.calls++;
    return every(...args);
  };
  const stop = () => {
    globalThis.setTimeout = set;
    globalThis.setInterval = every;
  };
  t.after(stop);
  return { counts, stop };
}

test('a flush that wrote nodes emits one idle; a flush with nothing dirty emits none', async (t) => {
  const { renderer, idle } = scene(t);
  renderer.createNode({ x: 0, y: 0, w: 10, h: 10, color: RED, parent: renderer.root });
  renderer.flush();
  assert.equal(idle.count, 1);
  renderer.flush();
  assert.equal(idle.count, 1, 'a flush with nothing dirty emitted idle');
  await settle();
  assert.equal(idle.count, 1, 'the flush scheduled by the write emitted idle again');
});

test('a flush split by the budget is settled only after its last slice', async (t) => {
  // The clock moves 9 ms on every read, so each flush runs out of its 8 ms
  // after one node (as in roku-flush-budget.test.mjs).
  let now = 0;
  t.mock.method(performance, 'now', () => (now += 9));
  const { renderer, idle } = scene(t, { settings: {} });
  const nodes = Array.from({ length: 6 }, (_, i) =>
    renderer.createNode({ x: i * 10, y: 0, w: 8, h: 8, color: RED, parent: renderer.root }),
  );
  const written = () => nodes.filter((node) => node.dom.children.length > 0).length;
  renderer.flush();
  assert.ok(written() < nodes.length, 'one flush wrote the whole scene');
  assert.equal(idle.count, 0, 'idle fired with nodes left to write');
  for (let turn = 0; written() < nodes.length; turn++) {
    assert.ok(turn < 100, 'the renderer stopped flushing');
    assert.equal(idle.count, 0, 'idle fired after ' + written() + ' of ' + nodes.length + ' nodes');
    await sleep(0);
  }
  await settle();
  assert.equal(idle.count, 1);
});

test('a JavaScript-clock run holds idle until it ends, then idle fires once', async (t) => {
  const { renderer, idle } = scene(t);
  const node = renderer.createNode({ x: 0, y: 0, w: 10, h: 10, color: RED, parent: renderer.root });
  renderer.flush();
  await settle();
  assert.equal(idle.count, 1);

  const controller = node.animate({ x: 100 }, { duration: 200, easing: 'linear' }).start();
  // The run's state at every idle: only 'stopped' is settled.
  const states = [];
  renderer.on('idle', () => states.push(controller.state));
  // A write elsewhere flushes while the run goes on.
  const other = renderer.createNode({ x: 0, y: 50, w: 10, h: 10, color: RED, parent: renderer.root });
  other.x = 5;
  await sleep(30);
  if (controller.state === 'running') assert.equal(idle.count, 1, 'idle fired while the run was going');
  await controller.waitUntilStopped();
  await settle();
  assert.equal(node.x, 100);
  assert.equal(idle.count, 2, 'the end of the run emitted ' + (idle.count - 1) + ' idle events');
  assert.deepEqual(states, ['stopped']);
  await sleep(50);
  assert.equal(idle.count, 2);
});

test('a native run holds idle until its stopped report', async (t) => {
  const { host, sinks } = nativeHost();
  const { renderer, idle } = scene(t, { host });
  const node = renderer.createNode({ x: 0, y: 0, w: 10, h: 10, color: RED, parent: renderer.root });
  renderer.flush();
  assert.equal(idle.count, 1);

  const controller = node.animateProp('x', 90, { duration: 10_000, easing: 'linear' });
  assert.equal(sinks.length, 1);
  // Writes elsewhere flush while the render thread runs the animation.
  const other = renderer.createNode({ x: 0, y: 50, w: 10, h: 10, color: RED, parent: renderer.root });
  await settle();
  other.alpha = 0.5;
  renderer.requestRender();
  await settle();
  assert.equal(idle.count, 1, 'idle fired while a native run was in flight');
  assert.equal(controller.state, 'running');

  const sink = sinks[0];
  sink.reply({ serial: sink.serial, state: 'stopped', value: 90 });
  assert.equal(controller.state, 'stopped');
  assert.equal(idle.count, 1, 'idle fired before the reported value was written');
  await settle();
  assert.equal(node.x, 90);
  assert.equal(node.dom.props.translation[0], 90);
  assert.equal(idle.count, 2);
  await sleep(30);
  assert.equal(idle.count, 2);
});

test('a native run stopped by the app leaves flight at stop()', async (t) => {
  const { host } = nativeHost();
  const { renderer, idle } = scene(t, { host });
  const node = renderer.createNode({ x: 0, y: 0, w: 10, h: 10, color: RED, parent: renderer.root });
  renderer.flush();
  const controller = node.animateProp('x', 90, { duration: 10_000, easing: 'linear' });
  await settle();
  assert.equal(idle.count, 1);
  controller.stop();
  assert.equal(idle.count, 2);
  await settle();
  assert.equal(idle.count, 2);
});

test('a paused run lets idle fire', async (t) => {
  const { host } = nativeHost();
  const { renderer, idle } = scene(t, { host });
  const node = renderer.createNode({ x: 0, y: 0, w: 10, h: 10, color: RED, parent: renderer.root });
  renderer.flush();
  assert.equal(idle.count, 1);

  // On the render thread.
  const native = node.animateProp('x', 90, { duration: 10_000, easing: 'linear' });
  await settle();
  assert.equal(idle.count, 1);
  native.pause();
  await settle();
  assert.equal(idle.count, 2, 'a paused native run held idle');
  native.start();
  renderer.requestRender();
  await settle();
  assert.equal(idle.count, 2, 'a resumed native run let idle fire');
  native.stop();
  await settle();
  assert.equal(idle.count, 3);

  // On the JavaScript clock: scale is not a native prop.
  const js = node.animateProp('scale', 2, { duration: 10_000, easing: 'linear' });
  await sleep(40);
  assert.equal(idle.count, 3, 'idle fired during a JavaScript-clock run');
  js.pause();
  await sleep(40);
  assert.equal(idle.count, 4, 'a paused JavaScript-clock run held idle');
  js.stop();
});

test('once idle, nothing is scheduled', async (t) => {
  const { host } = nativeHost();
  const { renderer, idle } = scene(t, { host });
  const parent = renderer.root;
  renderer.createNode({ x: 0, y: 0, w: 10, h: 10, color: RED, parent });
  renderer.createTextNode({ x: 0, y: 20, text: 'Hello', parent });
  const sprite = renderer.createNode({
    x: 0, y: 60, w: 50, h: 50, parent, src: 'pkg:/assets/sheet.png', srcX: 50, srcY: 0, srcWidth: 50, srcHeight: 50,
  });
  const moving = renderer.createNode({ x: 0, y: 120, w: 10, h: 10, color: RED, parent });
  await settle();
  const poster = sprite.dom.children[0];
  poster.props.onBitmapWidth(200);
  poster.props.onBitmapHeight(50);
  poster.props.onLoadStatus('ready');
  // A JavaScript-clock run and a native run, both over.
  await moving.animateProp('scale', 1.5, { duration: 40 }).waitUntilStopped();
  const native = moving.animateProp('x', 30, { duration: 10_000 });
  native.stop();
  await settle();
  assert.ok(idle.count >= 1);

  const before = idle.count;
  const { counts, stop } = countTimers(t);
  await new Promise((resolve) => realTimeout(resolve, 500));
  stop();
  assert.equal(counts.calls, 0, counts.calls + ' timers were scheduled in 500 ms after idle');
  assert.equal(idle.count, before, 'idle fired again with nothing changed');
});

test('markDirty and requestRender after idle give exactly one more idle each', async (t) => {
  const { renderer, idle } = scene(t);
  const node = renderer.createNode({ x: 0, y: 0, w: 10, h: 10, color: RED, parent: renderer.root });
  await settle();
  assert.equal(idle.count, 1);
  renderer.requestRender();
  await settle();
  assert.equal(idle.count, 2);
  node.x = 20;
  await settle();
  assert.equal(idle.count, 3);
  renderer.markDirty(node);
  await settle();
  assert.equal(idle.count, 4);
  await sleep(30);
  assert.equal(idle.count, 4);
});

test('the flight registry: one timer at the earliest end, none for a loop, only due runs expire', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0;
  const events = [];
  const flight = new Flight(() => now, () => events.push('started'), () => events.push('landed'));
  const run = (name) => ({ expire: () => events.push('expired ' + name) });
  const loop = run('loop');
  const late = run('late');
  const early = run('early');
  flight.add(loop);
  assert.equal(flight.size, 1);
  flight.add(late, 1000);
  flight.add(early, 500);
  assert.deepEqual(events, ['started', 'started', 'started']);
  events.length = 0;
  // Fired early by the timer queue: nothing is due, and it is armed again.
  now = 499;
  t.mock.timers.tick(500);
  assert.deepEqual(events, []);
  now = 500;
  t.mock.timers.tick(1);
  assert.deepEqual(events, ['expired early', 'landed']);
  assert.equal(flight.size, 2);
  events.length = 0;
  flight.remove(late);
  assert.deepEqual(events, ['landed']);
  now = 5000;
  t.mock.timers.tick(5000);
  assert.deepEqual(events, ['landed'], 'a loop has no deadline');
  flight.remove(loop);
  assert.equal(flight.size, 0);
  assert.equal(flight.remove(loop), false);
});
