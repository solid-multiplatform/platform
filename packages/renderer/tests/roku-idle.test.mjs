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
  // Settled by the flush that follows, not inside stop(): the app may start
  // the next run in the same turn.
  assert.equal(idle.count, 1, 'idle fired inside stop()');
  await settle();
  assert.equal(idle.count, 2);
  await sleep(30);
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

// ---- review: adversarial cases ------------------------------------------

test('a native run replaced or stopped and restarted in the same turn emits no idle in between', async (t) => {
  const { host, sinks } = nativeHost();
  const { renderer, idle } = scene(t, { host });
  const node = renderer.createNode({ x: 0, y: 0, w: 10, h: 10, color: RED, parent: renderer.root });
  await settle();
  assert.equal(idle.count, 1);
  node.animateProp('x', 90, { duration: 10_000, easing: 'linear' });
  await settle();
  assert.equal(idle.count, 1);
  // Another settings object: the run in flight is stopped and a new one starts.
  node.animateProp('x', 40, { duration: 10_000, easing: 'linear' });
  assert.equal(idle.count, 1, 'idle fired between a run and the run that replaced it');
  node.animate({ x: 10 }, { duration: 10_000, easing: 'linear' }).start();
  assert.equal(idle.count, 1, 'idle fired between a run and the animate() that replaced it');
  // The app stops a run and starts the next itself.
  node.animation('x').stop();
  node.animateProp('x', 70, { duration: 10_000, easing: 'linear' });
  assert.equal(idle.count, 1, 'idle fired between stop() and the next start');
  await settle();
  assert.equal(idle.count, 1, 'idle fired with a run in flight');
  const last = sinks.at(-1);
  last.reply({ serial: last.serial, state: 'stopped', value: 70 });
  await settle();
  assert.equal(idle.count, 2);
});

test('a native run with a NaN duration ends at once and does not hold idle', async (t) => {
  const { host } = nativeHost();
  const { renderer, idle } = scene(t, { host });
  const node = renderer.createNode({ x: 0, y: 0, w: 10, h: 10, color: RED, parent: renderer.root });
  await settle();
  assert.equal(idle.count, 1);
  const controller = node.animateProp('x', 50, { duration: NaN, easing: 'linear' });
  assert.equal(controller.state, 'stopped');
  assert.equal(node.x, 50);
  await settle();
  assert.equal(idle.count, 2, 'a NaN duration held idle');
});

test('a native run longer than the timer range arms one deadline timer, not a spin', async (t) => {
  const { host } = nativeHost();
  const { renderer } = scene(t, { host });
  const node = renderer.createNode({ x: 0, y: 0, w: 10, h: 10, color: RED, parent: renderer.root });
  await settle();
  const { counts, stop } = countTimers(t);
  const controller = node.animateProp('x', 50, { duration: 3e9, easing: 'linear' });
  await new Promise((resolve) => realTimeout(resolve, 60));
  stop();
  assert.equal(controller.state, 'running');
  assert.ok(counts.calls <= 1, counts.calls + ' timers in 60 ms for one run in flight');
  controller.stop();
});

test('the renderer root animates on the JavaScript clock with a motion host, and finishes', async (t) => {
  const { host, sinks } = nativeHost();
  const { renderer, idle } = scene(t, { host });
  renderer.createNode({ x: 0, y: 0, w: 10, h: 10, color: RED, parent: renderer.root });
  await settle();
  const root = renderer.root;
  assert.equal(root.nativeMotionRoot, false);
  const controller = root.animateProp('x', 30, { duration: 40, easing: 'linear' });
  assert.equal(controller.nativeClock, false);
  assert.equal(sinks.length, 0, 'the plain root Group got a native request');
  const ended = await Promise.race([controller.waitUntilStopped().then(() => 'stopped'), sleep(1000).then(() => 'pending')]);
  assert.equal(ended, 'stopped');
  await settle();
  assert.equal(root.x, 30);
  assert.equal(root.dom.props.translation[0], 30);
  assert.equal(idle.count, 2);
});

test('a lost report on one axis ends that run only; idle waits for the other', async (t) => {
  const { host, sinks } = nativeHost();
  const { renderer, idle } = scene(t, { host });
  t.mock.method(console, 'warn', () => {});
  const node = renderer.createNode({ x: 0, y: 0, w: 10, h: 10, color: RED, parent: renderer.root });
  await settle();
  const x = node.animateProp('x', 50, { duration: 20, easing: 'linear' });
  const y = node.animateProp('y', 60, { duration: 10_000, easing: 'linear' });
  // The deadline is 20 + 250 ms away; a loaded machine may run the timer late.
  const lost = await Promise.race([x.waitUntilStopped().then(() => true), sleep(3000).then(() => false)]);
  assert.ok(lost, 'the lost x run did not end at its deadline');
  await settle();
  assert.equal(node.x, 50);
  assert.equal(y.state, 'running');
  assert.equal(idle.count, 1, 'idle fired with the y run in flight');
  const sink = sinks.find((s) => s.key === 'y');
  sink.reply({ serial: sink.serial, state: 'stopped', value: 60 });
  await settle();
  assert.equal(idle.count, 2);
  assert.deepEqual(node.dom.props.translation, [50, 60]);
});

test('a node destroyed with a native run in flight lets idle fire once', async (t) => {
  const { host } = nativeHost();
  const { renderer, idle } = scene(t, { host });
  const node = renderer.createNode({ x: 0, y: 0, w: 10, h: 10, color: RED, parent: renderer.root });
  await settle();
  const run = node.animateProp('x', 50, { duration: 10_000, easing: 'linear' });
  await settle();
  assert.equal(idle.count, 1);
  node.destroy();
  assert.equal(run.state, 'stopped');
  await settle();
  assert.equal(idle.count, 2);
  const { counts, stop } = countTimers(t);
  await sleep(100);
  stop();
  assert.equal(counts.calls, 0);
});

test('a crop redraws once when the bitmap size changes after the load, then schedules nothing', async (t) => {
  const { renderer, idle } = scene(t);
  const sprite = renderer.createNode({
    x: 0, y: 0, w: 50, h: 50, parent: renderer.root, src: 'pkg:/assets/sheet.png', srcX: 50, srcY: 0, srcWidth: 50, srcHeight: 50,
  });
  await settle();
  const poster = sprite.dom.children[0];
  poster.props.onBitmapWidth(200);
  poster.props.onBitmapHeight(50);
  poster.props.onLoadStatus('ready');
  await settle();
  assert.equal(poster.props.width, 200);
  const before = idle.count;
  poster.props.onBitmapWidth(400);
  await settle();
  assert.equal(poster.props.width, 400);
  assert.equal(idle.count, before + 1);
  const { counts, stop } = countTimers(t);
  await sleep(100);
  stop();
  assert.equal(counts.calls, 0, counts.calls + ' timers after the crop settled');
});

test('a run started on a destroyed node ends at once, so a chain that goes on after destroy settles', async (t) => {
  const { host } = nativeHost();
  const { renderer, idle } = scene(t, { host });
  const node = renderer.createNode({ x: 0, y: 0, w: 10, h: 10, color: RED, parent: renderer.root });
  await settle();
  const first = node.animate({ x: 50 }, { duration: 10_000 }).start();
  node.destroy();
  await first.waitUntilStopped();
  // What ElementNode.start() does next: the chain's following step.
  const loop = node.animate({ scale: 2 }, { duration: 100, loop: true }).start();
  const native = node.animate({ x: 0 }, { duration: 10_000 }).start();
  assert.deepEqual([loop.state, native.state], ['stopped', 'stopped']);
  assert.equal(renderer.animator.running, false);
  await settle();
  const before = idle.count;
  assert.ok(before >= 2);
  const { counts, stop } = countTimers(t);
  await sleep(100);
  stop();
  assert.equal(counts.calls, 0, counts.calls + ' timers for runs on a destroyed node');
  assert.equal(idle.count, before);
});
