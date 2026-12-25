// The motion driver (roku/motion/driver.ts, channel.ts) against the SDK fake's
// render thread, which runs a line-by-line model of the SolidMotion component
// (fakes/solid-motion.mjs): every node a plain Group, one request per flush
// after its node writes, pooled pairs that report once each, runs of x and y
// on one translation composed in JS, and the JS clock never running for
// them.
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
const { createElement, created, device } = await import(sdk);
const { SolidMotion } = await import('./fakes/solid-motion.mjs');
const { SceneGraphRenderer } = await import('../dist/roku/index.js');

// Each SolidMotion the fake makes: its `m` and how many request callbacks ran.
const models = [];
const script = SolidMotion.script;
SolidMotion.script = (m, env) => {
  const subs = script(m, env);
  const model = { m, requests: 0 };
  models.push(model);
  const onRequest = subs.onRequest;
  subs.onRequest = () => {
    model.requests++;
    onRequest();
  };
  return subs;
};

const realTimeout = globalThis.setTimeout;
const sleep = (ms) => new Promise((resolve) => realTimeout(resolve, ms));
/** Microtasks run: the SDK transaction commits, a report after a render-clock step arrives, the turn clock resets. */
const turn = () => new Promise((resolve) => setImmediate(resolve));
/** A report written in a commit reaches the renderer in a later macrotask, as the SDK's toTS does. */
const macrotask = () => new Promise((resolve) => realTimeout(resolve, 0));
const LINEAR = { duration: 1000, easing: 'linear' };

/**
 * A renderer on one clock: performance.now (the renderer's) and the render
 * thread's move together with `advance(ms)`. Its flight timer is real.
 */
async function setup(t) {
  const clock = { now: 10_000 };
  t.mock.method(performance, 'now', () => clock.now);
  device.manual();
  const renderer = new SceneGraphRenderer({ flushBudgetMs: Infinity }, createElement('group'));
  t.after(() => {
    renderer.destroy();
    device.reset();
  });
  await turn();
  const advance = (ms) => {
    clock.now += ms;
    device.advance(ms);
  };
  return { renderer, clock, advance, model: models.at(-1) };
}

/**
 * The same with mocked timers: the renderer's clock, its flight timer and the
 * render thread's move together, a ms at a time if need be.
 */
async function timed(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  t.mock.method(performance, 'now', () => Date.now());
  device.manual(1_000_000);
  const renderer = new SceneGraphRenderer({ flushBudgetMs: Infinity }, createElement('group'));
  t.after(() => {
    renderer.destroy();
    device.reset();
  });
  await turn();
  const advance = async (ms) => {
    device.advance(ms);
    t.mock.timers.tick(ms);
    await turn();
    // A report written in a commit is delivered on a (mocked) 0 ms timer.
    t.mock.timers.tick(0);
    await turn();
  };
  return { renderer, advance, model: models.at(-1) };
}

const box = (renderer, props = {}) =>
  renderer.createNode({ x: 0, y: 0, w: 100, h: 50, color: 0xff0000ff, parent: renderer.root, ...props });

const idOf = (node) => 's' + node.uid;

/** The requests the driver got in `log`, one per serial (the last write of it holds every op). */
function requestsIn(renderer, log) {
  const driver = renderer.motion.driver.node;
  const bySerial = new Map();
  for (const transaction of log)
    for (const op of transaction) if (op.k === 'set' && op.node === driver && op.name === 'request') bySerial.set(op.value.s, op.value);
  return [...bySerial.values()];
}

/** The ops on `node` in `log`, of `field` if given. */
const opsOn = (renderer, log, node, field) =>
  requestsIn(renderer, log)
    .flatMap((request) => request.ops)
    .filter((op) => op.id === idOf(node) && (field === undefined || op.field === field));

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

const translation = (node) => device(node.dom).translation;

// ---- the wire ------------------------------------------------------------------

test('one request per flush, written after that flush\'s node writes, whatever the number of runs', async (t) => {
  const { renderer, model } = await setup(t);
  const nodes = Array.from({ length: 12 }, (_, i) => box(renderer, { x: i * 10 }));
  renderer.flush();
  await turn();
  const log = device.record();
  const callbacks = model.requests;
  // Runs on ten nodes, x, y and alpha in one animate(), and plain writes beside them.
  for (let i = 0; i < 10; i++) {
    nodes[i].color = 0x00ff00ff;
    nodes[i].animate({ x: 500 + i, y: 100, alpha: 0.5 }, LINEAR).start();
  }
  nodes[10].y = 70;
  nodes[11].w = 300;
  renderer.flush();
  await turn();

  assert.equal(log.length, 1, 'the flush committed ' + log.length + ' transactions');
  const writes = log[0].filter((op) => op.k === 'set' || op.k === 'insert');
  const requests = writes.filter((op) => op.name === 'request');
  assert.equal(requests.length, 1, requests.length + ' requests in one flush');
  assert.equal(writes.at(-1), requests[0], 'a node write went after the request');
  // Each animate() is two ops of that request (translation and opacity), handled in one callback.
  const request = requests[0].value;
  assert.equal(request.ops.length, 20);
  for (let i = 0; i < 10; i++)
    assert.deepEqual(
      opsOn(renderer, log, nodes[i]).map((op) => [op.o, op.field, op.kind]),
      [
        ['start', 'translation', 'v2'],
        ['start', 'opacity', 'f'],
      ],
    );
  assert.equal(model.requests - callbacks, 1, 'the request took ' + (model.requests - callbacks) + ' callbacks');
  assert.equal(device.animations, 20);

  // A second flush in the same turn adds to that transaction's request: the device runs each op once.
  const more = device.record();
  nodes[10].animateProp('x', 900, LINEAR);
  renderer.flush();
  nodes[11].animateProp('alpha', 0, LINEAR);
  renderer.flush();
  await turn();
  assert.equal(more.length, 1);
  const rewritten = more[0].filter((op) => op.name === 'request');
  assert.equal(rewritten.length, 2);
  assert.equal(rewritten[0].value.s, rewritten[1].value.s);
  assert.deepEqual(rewritten[0].value.ops.length, 1, 'the first write of the request changed after it was written');
  assert.deepEqual(rewritten[1].value.ops.map((op) => [op.id, op.field]), [
    [idOf(nodes[10]), 'translation'],
    [idOf(nodes[11]), 'opacity'],
  ]);
  assert.equal(device.animations, 22);
});

test('every node is a plain Group; only a node that has run gets an id', async (t) => {
  const before = { group: created.group ?? 0, motion: created.SolidMotion ?? 0 };
  const { renderer } = await setup(t);
  const nodes = [box(renderer), box(renderer), renderer.createTextNode({ text: 'a', parent: renderer.root })];
  const moved = box(renderer);
  renderer.flush();
  await turn();
  for (const node of [...nodes, moved]) {
    assert.equal(node.dom.type, 'group');
    assert.equal('id' in node.dom.props, false, 'a node that never ran has an id');
  }
  assert.equal(created.SolidMotion - before.motion, 1, 'one driver per renderer');
  moved.animateProp('x', 10, LINEAR);
  assert.equal(moved.dom.props.id, idOf(moved));
  renderer.flush();
  await turn();
  for (const node of nodes) assert.equal('id' in node.dom.props, false);
  // The driver and its holder are the root group's first children; the app's nodes follow.
  const root = device(renderer.root.dom);
  assert.equal(root.children[0], renderer.motion.driver.holder);
  assert.equal(root.children[1], renderer.motion.driver.node);
});

test('a node with runs writes its own translation and opacity only when no run plays them', async (t) => {
  const { renderer, advance } = await setup(t);
  const node = box(renderer, { x: 5, y: 6 });
  renderer.flush();
  await turn();
  node.animateProp('x', 105, { duration: 100, easing: 'linear' });
  renderer.flush();
  await turn();
  advance(100);
  await turn();
  await macrotask();
  assert.equal(node.x, 105);
  const log = device.record();
  node.y = 20;
  node.alpha = 0.25;
  renderer.flush();
  await turn();
  assert.deepEqual(requestsIn(renderer, log), [], 'a write with no run went through the driver');
  const sets = log.flat().filter((op) => op.k === 'set' && op.node === node.dom);
  assert.deepEqual(
    sets.map((op) => [op.name, op.value]).filter(([name]) => name === 'translation' || name === 'opacity'),
    [
      ['translation', [105, 20]],
      ['opacity', 0.25],
    ],
  );
  assert.deepEqual(translation(node), [105, 20]);
});

test('a run shows its start in the pass that starts it, before the Animation has a frame', async (t) => {
  const { renderer, advance } = await setup(t);
  // Made and run in one turn: the device's own node starts at 0,0 and opaque.
  const node = box(renderer, { x: 0, y: 500, alpha: 1 });
  node.y = 900;
  node.alpha = 0;
  node.animate({ y: 500, alpha: 1 }, LINEAR).start();
  renderer.flush();
  await turn();
  // The render clock has not moved: an Animation has written nothing yet.
  assert.deepEqual([translation(node), device(node.dom).opacity], [[0, 900], 0]);
  advance(250);
  await turn();
  assert.deepEqual([translation(node), device(node.dom).opacity], [[0, 800], 0.25]);
  // A write that takes a field from its pair lands in its pass too, and stays.
  node.stopAnimations();
  node.alpha = 0.75;
  renderer.flush();
  await turn();
  assert.equal(device(node.dom).opacity, 0.75);
  advance(250);
  await turn();
  assert.deepEqual([translation(node), device(node.dom).opacity], [[0, 800], 0.75]);
});

// ---- the pool and the firmware quirk ------------------------------------------------

test('a burst of 20 retargets inside one frame resolves every run, reports none lost, and pools a pair only once it cooled', async (t) => {
  const warnings = [];
  t.mock.method(console, 'warn', (...args) => warnings.push(args.join(' ')));
  const { renderer, advance, model } = await setup(t);
  assert.equal(device.quirk, true);
  const node = box(renderer);
  const other = box(renderer);
  renderer.flush();
  await turn();
  const runs = [];
  const settings = { duration: 200, easing: 'ease-out' };
  // A flush and a commit per retarget, the render clock still.
  for (let i = 0; i < 20; i++) {
    runs.push(node.animate({ x: 100 + i * 10 }, settings).start());
    renderer.flush();
    await turn();
  }
  // And 20 in one turn: one request that starts the field 20 times.
  for (let i = 0; i < 20; i++) {
    runs.push(other.animate({ x: 300 + i, alpha: i / 20 }, settings).start());
    renderer.flush();
  }
  await turn();
  const m = model.m;
  // No pair that an op stopped is back in the pool in the frame that stopped it.
  assert.equal(m.free.v2.length + m.free.f.length, 0);
  assert.equal(m.cooling.length, 19 + 2 * 19);
  for (const pair of m.cooling) assert.equal(Object.values(m.active).includes(pair), false);
  assert.equal(Object.keys(m.active).length, 3);
  assert.equal(device.animations, 3);

  advance(200);
  await turn();
  await macrotask();
  for (const run of runs) assert.equal(run.state, 'stopped');
  await Promise.all(runs.map((run) => run.waitUntilStopped()));
  assert.deepEqual(warnings.filter((line) => line.includes('ROKU_MOTION_LOST')), []);
  assert.equal(node.x, 290);
  assert.equal(translation(node)[0], 290);
  assert.equal(other.x, 319);
  assert.equal(device(other.dom).opacity, 19 / 20);
  assert.equal(renderer.motion.attached, 0);
  // Every pair stopped: none was restarted in the pass that stopped it.
  assert.equal(device.animations, 0);
  assert.equal(Object.keys(m.active).length, 0);

  // Those stopped before their first frame told no observer: they go back too.
  const count = m.count;
  assert.equal(count, 60);
  node.animateProp('x', 0, settings);
  renderer.flush();
  await turn();
  // Only the three that just played to their end still cool, and no new Animation was made.
  assert.equal(m.cooling.length, 3);
  // 38 of x and y (32 kept, one of them taken now) and 19 of alpha.
  assert.deepEqual([m.free.v2.length, m.free.f.length], [31, 19]);
  assert.equal(m.count, count);
});

test('the pool keeps at most 32 idle pairs of each kind', async (t) => {
  const { renderer, advance, model } = await setup(t);
  const nodes = Array.from({ length: 40 }, (_, i) => box(renderer, { y: i }));
  renderer.flush();
  await turn();
  for (const node of nodes) node.animate({ x: 50, alpha: 0.5 }, { duration: 100, easing: 'linear' }).start();
  renderer.flush();
  await turn();
  const m = model.m;
  assert.equal(m.count, 80);
  advance(100);
  await turn();
  await macrotask();
  assert.equal(device.animations, 0);
  // They go back at a request 100 ms or more after they stopped, here one that only forgets a node.
  nodes[0].destroy();
  await macrotask();
  await turn();
  assert.deepEqual([m.free.v2.length, m.free.f.length, m.cooling.length], [0, 0, 80]);
  advance(100);
  nodes[1].destroy();
  await macrotask();
  await turn();
  assert.equal(m.free.v2.length, 32);
  assert.equal(m.free.f.length, 32);
  assert.equal(device(renderer.motion.driver.holder).children.length, 64);
  assert.equal(Object.keys(m.byId).length, 64);
  for (const node of nodes.slice(2)) assert.deepEqual([node.x, node.alpha], [50, 0.5]);
});

test('destroying a node sends forget: its pairs stop and the device drops its handle', async (t) => {
  const { renderer, model } = await setup(t);
  const node = box(renderer);
  const child = box(renderer, { parent: node });
  const still = box(renderer);
  renderer.flush();
  await turn();
  const run = node.animate({ x: 500, alpha: 0 }, LINEAR).start();
  child.animateProp('y', 40, LINEAR);
  renderer.flush();
  await turn();
  assert.equal(device.animations, 3);
  assert.ok(idOf(node) in model.m.nodes);
  const log = device.record();
  node.destroy();
  still.destroy();
  assert.equal(run.state, 'stopped');
  // The forget goes out in a flush of its own if none follows.
  await macrotask();
  await turn();
  const ops = requestsIn(renderer, log).flatMap((request) => request.ops);
  // A node that never ran was never named: nothing to forget.
  assert.deepEqual(ops, [{ o: 'forget', ids: [idOf(node), idOf(child)] }]);
  assert.equal(device.animations, 0);
  assert.deepEqual(Object.keys(model.m.nodes), []);
  assert.deepEqual(Object.keys(model.m.active), []);
});

// ---- two runs on one translation ----------------------------------------------------

test('an eased x and a linear y started 50 ms later play their own curves, and each resolves at its own end', async (t) => {
  const { renderer, advance } = await timed(t);
  const node = box(renderer, { x: 0, y: 0 });
  const alone = box(renderer, { x: 0, y: 300 });
  renderer.flush();
  await turn();
  const ends = {};
  const start = Date.now();
  const x = node.animateProp('x', 600, { duration: 300, easing: 'ease-in-out' });
  const reference = alone.animateProp('x', 600, { duration: 300, easing: 'ease-in-out' });
  void x.waitUntilStopped().then(() => (ends.x = Date.now() - start));
  t.mock.timers.tick(0);
  await turn();
  const xs = [];
  for (let ms = 0; ms < 50; ms++) {
    await advance(1);
    xs.push([translation(node)[0], translation(alone)[0]]);
  }
  const y = node.animateProp('y', 200, { duration: 100, easing: 'linear' });
  void y.waitUntilStopped().then(() => (ends.y = Date.now() - start));
  t.mock.timers.tick(0);
  await turn();
  const ys = [];
  for (let ms = 50; ms < 340; ms++) {
    await advance(1);
    const [tx, ty] = translation(node);
    xs.push([tx, translation(alone)[0]]);
    ys.push([ms + 1 - 50, ty]);
  }
  for (const [shown, own] of xs) assert.ok(Math.abs(shown - own) <= 600 / 1000, `x is at ${shown} beside y, ${own} alone`);
  for (const [ms, shown] of ys) {
    const expected = 200 * Math.min(1, ms / 100);
    assert.ok(Math.abs(shown - expected) <= 200 / 1000, `y at ${shown} ${ms} ms in, its curve at ${expected}`);
  }
  assert.ok(Math.abs(ends.y - 150) <= 17, 'y resolved at ' + ends.y + ' ms');
  assert.ok(Math.abs(ends.x - 300) <= 17, 'x resolved at ' + ends.x + ' ms');
  assert.equal(reference.state, 'stopped');
  assert.deepEqual([node.x, node.y], [600, 200]);
  assert.deepEqual(translation(node), [600, 200]);
});

test('a write of y while x runs leaves x on its curve', async (t) => {
  const { renderer, advance } = await setup(t);
  const node = box(renderer);
  renderer.flush();
  await turn();
  node.animateProp('x', 1000, LINEAR);
  renderer.flush();
  await turn();
  advance(300);
  await turn();
  node.y = 50;
  renderer.flush();
  await turn();
  assert.deepEqual(translation(node), [300, 50]);
  for (let ms = 307; ms <= 1000; ms += 7) {
    advance(7);
    await turn();
    const [tx, ty] = translation(node);
    assert.ok(Math.abs(tx - ms) <= 1, `x at ${tx} ${ms} ms in`);
    assert.equal(ty, 50);
  }
});

test('a mount change under a run shifts it at once, and the run goes on from there to its end', async (t) => {
  const { renderer, advance } = await setup(t);
  const node = box(renderer);
  renderer.flush();
  await turn();
  const run = node.animateProp('x', 1000, LINEAR);
  renderer.flush();
  await turn();
  const shown = [];
  for (let i = 0; i < 25; i++) {
    advance(20);
    await turn();
    shown.push(translation(node)[0]);
  }
  node.mountX = 0.5;
  renderer.flush();
  await turn();
  // The map moved by -50: the device moves with it, no more.
  assert.ok(Math.abs(translation(node)[0] - (500 - 50)) <= 1, 'after the mount change the device shows ' + translation(node)[0]);
  for (let i = 0; i < 25; i++) {
    advance(20);
    await turn();
    shown.push(translation(node)[0]);
  }
  for (let i = 1; i < shown.length; i++) {
    const step = shown[i] - shown[i - 1] - (i === 25 ? -50 : 0);
    assert.ok(Math.abs(step - 20) <= 1, `a step of ${shown[i] - shown[i - 1]} at ${i}`);
  }
  await macrotask();
  assert.equal(run.state, 'stopped');
  assert.equal(node.x, 1000);
  renderer.flush();
  await turn();
  assert.equal(translation(node)[0], 950);
});

test('a visual offset written under a run moves it at once and leaves x and its end alone', async (t) => {
  const { renderer, advance } = await setup(t);
  const node = box(renderer, { y: 40 });
  renderer.flush();
  await turn();
  const run = node.animateProp('x', 1000, LINEAR);
  renderer.flush();
  await turn();
  advance(400);
  await turn();
  node.translateX = 30;
  node.translateY = -10;
  renderer.flush();
  await turn();
  const near = (got, want) => got.forEach((v, i) => assert.ok(Math.abs(v - want[i]) <= 1, `at ${got}, want ${want}`));
  near(translation(node), [430, 30]);
  assert.equal(node.x, 400);
  advance(300);
  await turn();
  near(translation(node), [730, 30]);
  advance(300);
  await turn();
  await macrotask();
  assert.equal(run.state, 'stopped');
  assert.equal(node.x, 1000);
  assert.deepEqual(translation(node), [1030, 30]);
});

/** Where the device has x and y at each ms of `ms`. */
async function track(advance, node, ms) {
  const out = [];
  for (let i = 0; i < ms; i++) {
    await advance(1);
    out.push(translation(node));
  }
  return out;
}

test('a run stopped and written where it was going, beside another, is there at once', async (t) => {
  const { renderer, advance } = await setup(t);
  const node = box(renderer);
  renderer.flush();
  await turn();
  const x = node.animateProp('x', 600, LINEAR);
  node.animateProp('y', 300, LINEAR);
  renderer.flush();
  await turn();
  advance(100);
  await turn();
  x.stop();
  node.x = 600;
  renderer.flush();
  await turn();
  assert.deepEqual(translation(node), [600, 30]);
  // The same beside a paused run: a loop put back where it began, which is where its lap ends.
  const other = box(renderer, { y: 40 });
  renderer.flush();
  await turn();
  const paused = other.animateProp('x', 600, LINEAR);
  const loop = other.animateProp('y', 140, { duration: 200, loop: true, stopMethod: 'reverse', easing: 'linear' });
  renderer.flush();
  await turn();
  advance(100);
  await turn();
  paused.pause();
  loop.restore();
  renderer.flush();
  await turn();
  assert.equal(other.y, 40);
  assert.equal(translation(other)[1], 40);
  assert.ok(Math.abs(translation(other)[0] - 60) < 1e-6 && Math.abs(other.x - 60) < 1e-6);
});

test('a run stopped in the turn that took a moving prop over leaves it where it is', async (t) => {
  const { renderer, advance } = await setup(t);
  const node = box(renderer);
  renderer.flush();
  await turn();
  for (const again of [LINEAR, { duration: 300 }]) {
    node.alpha = 1;
    node.animateProp('alpha', 0, LINEAR);
    renderer.flush();
    await turn();
    advance(400);
    await turn();
    // The same settings retarget the run; others take the prop from it.
    node.animateProp('alpha', 0.8, again).stop();
    renderer.flush();
    await turn();
    assert.ok(Math.abs(node.alpha - 0.6) < 1e-9, 'alpha reads ' + node.alpha);
    assert.ok(Math.abs(device(node.dom).opacity - 0.6) < 1e-6, 'the device shows ' + device(node.dom).opacity);
  }
});

test('a loop beside a run that ends keeps its lap and does not stop when that run ends', async (t) => {
  const { renderer, advance } = await timed(t);
  const node = box(renderer);
  renderer.flush();
  await turn();
  // 200 px in 400 ms, then a jump back.
  const loop = node.animateProp('x', 200, { duration: 400, easing: 'linear', loop: true });
  t.mock.timers.tick(0);
  await turn();
  await advance(130);
  node.animateProp('y', 90, { duration: 150, easing: 'linear' });
  t.mock.timers.tick(0);
  await turn();
  const shown = await track(advance, node, 1000);
  assert.deepEqual(translation(node)[1], 90);
  assert.equal(loop.state, 'running');
  let jumps = 0;
  for (let i = 1; i < shown.length; i++) {
    const step = shown[i][0] - shown[i - 1][0];
    // A frame at the jump itself is on neither side of it.
    if (step < 0) jumps++;
    else if (Math.abs(130 + i + 1 - 400 * Math.round((131 + i) / 400)) > 2) assert.ok(step > 0 && step < 1.1, `x moved ${step} at ${i} ms`);
  }
  assert.ok(jumps >= 2 && jumps <= 4, jumps + ' frames went back in two laps');
});

test('loops of two lengths on one translation each keep their lap', async (t) => {
  const { renderer, advance } = await setup(t);
  const node = box(renderer);
  renderer.flush();
  await turn();
  const log = device.record();
  node.animateProp('x', 200, { duration: 200, easing: 'linear', loop: true });
  node.animateProp('y', 300, { duration: 300, easing: 'linear', loop: true });
  renderer.flush();
  await turn();
  for (let ms = 7; ms < 2000; ms += 7) {
    advance(7);
    await turn();
    if (ms % 200 < 2 || ms % 300 < 2 || ms % 200 > 198 || ms % 300 > 298) continue;
    const [x, y] = translation(node);
    assert.ok(Math.abs(x - (ms % 200)) < 0.01 && Math.abs(y - (ms % 300)) < 0.01, `at ${x}, ${y} after ${ms} ms`);
  }
  // One op: the time both laps fit in, repeated.
  assert.deepEqual(opsOn(renderer, log, node).map((op) => [op.ms, op.loop]), [[600, true]]);
});

test('a loop of no length lands: nothing is left playing', async (t) => {
  const { renderer } = await setup(t);
  const node = box(renderer);
  renderer.flush();
  await turn();
  const run = node.animateProp('x', 100, { duration: 0, loop: true });
  renderer.flush();
  await turn();
  assert.equal(run.state, 'stopped');
  assert.deepEqual(translation(node), [100, 0]);
  assert.equal(device.animations, 0);
});

test('a run there and back that took x from another ends where it reads, on a device behind JavaScript', async (t) => {
  const { renderer, clock, advance } = await setup(t);
  const node = box(renderer);
  renderer.flush();
  await turn();
  node.animateProp('x', 1000, LINEAR);
  renderer.flush();
  await turn();
  advance(100);
  // The render thread is two frames behind.
  clock.now += 32;
  await turn();
  node.animateProp('x', 500, { duration: 200, easing: 'linear', stopMethod: 'reverse' });
  renderer.flush();
  await turn();
  assert.equal(translation(node)[0], 100);
  advance(400);
  await turn();
  await macrotask();
  renderer.flush();
  await turn();
  assert.equal(node.x, 132);
  assert.equal(translation(node)[0], 132);
});

test('a run of a node out of the scene ends on time, and the node is there when it comes in', async (t) => {
  const warnings = [];
  t.mock.method(console, 'warn', (...args) => warnings.push(args.join(' ')));
  const { renderer, advance } = await timed(t);
  const list = renderer.createNode({ x: 0, y: 0, w: 500, h: 500 });
  const node = box(renderer, { parent: list });
  const seen = box(renderer);
  seen.animateProp('x', 10, { duration: 50 });
  t.mock.timers.tick(0);
  await turn();
  await advance(50);
  // Out of the scene with a handle the driver knows, and never in it.
  seen.parent = null;
  const runs = [node.animate({ x: 300, alpha: 0.5 }, { duration: 100 }).start(), seen.animateProp('x', 400, { duration: 100 })];
  t.mock.timers.tick(0);
  await turn();
  assert.equal(device.animations, 0);
  await advance(99);
  assert.deepEqual(runs.map((run) => run.state), ['running', 'running']);
  await advance(1);
  assert.deepEqual(runs.map((run) => run.state), ['stopped', 'stopped']);
  list.parent = renderer.root;
  seen.parent = renderer.root;
  t.mock.timers.tick(0);
  await turn();
  assert.deepEqual([translation(node), device(node.dom).opacity, translation(seen)], [[300, 0], 0.5, [400, 0]]);
  // In the scene, its next run plays.
  node.animateProp('x', 0, { duration: 100, easing: 'linear' });
  t.mock.timers.tick(0);
  await turn();
  await advance(50);
  assert.equal(translation(node)[0], 150);
  await advance(50);
  assert.deepEqual(warnings.filter((line) => line.includes('ROKU_MOTION_LOST')), []);
});

// ---- the controller on the render thread -----------------------------------------------

test('a native property runs without a JS frame timer', async (t) => {
  const { renderer, advance } = await setup(t);
  const node = box(renderer, { x: 10, y: 20, w: 40, h: 40 });
  renderer.flush();
  await turn();
  const log = device.record();
  const timers = delayedTimers(t);

  const controller = node.animateProp('x', 90, LINEAR);
  await sleep(30);
  assert.equal(controller.state, 'running');
  // No frame clock: the one timer is the run's deadline, its duration and
  // 250 ms for an end report that never comes.
  assert.deepEqual(timers.armed, [1250]);
  assert.equal(renderer.animator.running, false, 'the animator thinks a JS animation is running');
  assert.equal(renderer.stats().jsFrames, 0);
  // A linear run is two keys, played linearly over its time; y is held where it is.
  assert.deepEqual(opsOn(renderer, log, node), [
    {
      o: 'start',
      r: opsOn(renderer, log, node)[0].r,
      id: idOf(node),
      field: 'translation',
      kind: 'v2',
      key: [0, 1],
      ms: 1000,
      loop: false,
      comps: [{ to: 90, from: 10, v: 0, a: [1, 0] }, { from: 20 }],
    },
  ]);
  advance(500);
  await turn();
  assert.equal(node.x, 50);
  advance(500);
  await turn();
  await macrotask();
  assert.equal(controller.state, 'stopped');
  assert.equal(node.x, 90);
  assert.deepEqual(translation(node), [90, 20]);
  assert.equal(renderer.animator.running, false);
});

test('a run whose report is lost ends at its deadline, at its target; a run that ends inside another\'s op ends on time, not lost', async (t) => {
  const warnings = [];
  t.mock.method(console, 'warn', (...args) => warnings.push(args.join(' ')));
  const { renderer, advance } = await timed(t);
  const node = box(renderer, { x: 10, y: 20, w: 40, h: 40 });
  renderer.flush();
  await turn();
  let idles = 0;
  renderer.on('idle', () => idles++);
  // The device ends the run; its report never reaches the renderer.
  const driver = renderer.motion.driver.node;
  device.lose = (handle, field) => handle === driver && field === 'report';

  const sent = Date.now();
  const x = node.animateProp('x', 90, LINEAR);
  const y = node.animateProp('y', 0, { duration: 400, easing: 'linear' });
  const resolved = {};
  void x.waitUntilStopped().then(() => (resolved.x = Date.now() - sent));
  void y.waitUntilStopped().then(() => (resolved.y = Date.now() - sent));
  t.mock.timers.tick(0);
  await turn();
  await advance(399);
  assert.equal(resolved.y, undefined, 'y ended before its end');
  await advance(1);
  assert.equal(resolved.y, 400, 'y ended at ' + resolved.y);
  assert.deepEqual(warnings, []);
  await advance(849);
  assert.equal(resolved.x, undefined, 'x ended before its deadline');
  assert.equal(x.state, 'running');
  assert.equal(idles, 0);
  await advance(1);
  assert.equal(resolved.x, 1250);
  assert.equal(x.state, 'stopped');
  assert.deepEqual([node.x, node.y], [90, 0]);
  assert.deepEqual(translation(node), [90, 0]);
  assert.equal(idles, 1);
  assert.deepEqual(warnings.filter((line) => line.includes('ROKU_MOTION_LOST')), ['ROKU_MOTION_LOST x']);
});

test('runs in flight share one timer, armed only while a run is in flight', async (t) => {
  const { renderer, advance } = await setup(t);
  const a = box(renderer, { w: 20, h: 20 });
  const b = box(renderer, { y: 40, w: 20, h: 20 });
  renderer.flush();
  await turn();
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

  // A paused run is not in flight.
  const paused = a.animateProp('x', 45, { duration: 10_000 });
  renderer.flush();
  assert.equal(timers.live(), 1);
  paused.pause();
  assert.equal(timers.live(), 0, 'a paused run kept a timer');
  paused.start();
  assert.equal(timers.live(), 1);
  renderer.flush();
  await turn();
  assert.equal(paused.state, 'running');
  advance(10_000);
  await turn();
  await macrotask();
  assert.equal(paused.state, 'stopped');
  assert.equal(timers.live(), 0, 'a timer is armed after the runs settled');
});

test('destroying a node mid-run resolves waitUntilStopped, on either clock', async (t) => {
  const { renderer } = await setup(t);
  const node = box(renderer, { w: 20, h: 20 });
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

  // Destroying the renderer ends what is left.
  const other = new SceneGraphRenderer({ flushBudgetMs: Infinity }, createElement('group'));
  const run = box(other).animateProp('x', 50, { duration: 10_000 });
  const ended = run.waitUntilStopped();
  other.destroy();
  assert.equal(await Promise.race([ended.then(() => 'resolved'), sleep(500).then(() => 'pending')]), 'resolved');
});

test("the props the render thread animates are the backend's compositorProps", async (t) => {
  const { renderer } = await setup(t);
  assert.deepEqual(renderer.capabilities.compositorProps, ['x', 'y', 'alpha']);
  assert.equal(renderer.capabilities.effects.length, 6);
});

test('a native run reports its progress and speed by the clock', async (t) => {
  const { renderer, clock, advance } = await setup(t);
  const node = box(renderer, { x: 10, y: 20, w: 40, h: 40 });
  renderer.flush();
  // 1000 units in 20 s on the device's linear curve: 50 units per second all the way.
  const controller = node.animateProp('x', 1010, { duration: 20000, easing: 'linear' });
  renderer.flush();
  await turn();
  clock.now += 100;
  await turn();
  assert.ok(Math.abs(controller.progress - 0.005) < 1e-9, `progress ${controller.progress} after 100 ms of 20 s`);
  assert.ok(Math.abs(controller.velocity - 50) < 1e-6, `velocity ${controller.velocity}`);
  assert.ok(Math.abs(node.x - (10 + 1000 * controller.progress)) < 1e-9, `x ${node.x} at progress ${controller.progress}`);
  controller.pause();
  assert.equal(controller.velocity, 0);
  controller.start();
  renderer.flush();
  await turn();
  advance(20_000);
  await turn();
  await macrotask();
  assert.equal(controller.state, 'stopped');
  assert.equal(controller.velocity, 0);
  assert.equal(controller.progress, 0);
  assert.equal(node.x, 1010);
});

test('start() on a native run that is over plays it again from where it began', async (t) => {
  const { renderer, advance } = await setup(t);
  const node = box(renderer, { x: 10, y: 20, w: 40, h: 40 });
  renderer.flush();
  const controller = node.animate({ x: 90 }, LINEAR).start();
  renderer.flush();
  await turn();
  advance(1000);
  await turn();
  await macrotask();
  assert.equal(controller.state, 'stopped');
  assert.equal(node.x, 90);

  const log = device.record();
  controller.start();
  assert.equal(controller.state, 'running');
  assert.equal(node.x, 10);
  renderer.flush();
  await turn();
  // The render thread is told where to begin; without `from` it would begin at 90, where the node rests.
  const [start] = opsOn(renderer, log, node);
  assert.deepEqual([start.o, start.ms, start.comps[0].to, start.comps[0].from], ['start', 1000, 90, 10]);
  assert.equal(translation(node)[0], 10);
  advance(1000);
  await turn();
  await macrotask();
  assert.equal(controller.state, 'stopped');
  assert.equal(node.x, 90);
  assert.equal(translation(node)[0], 90);
});

test('stop, pause, resume and restore reach the device', async (t) => {
  const { renderer, advance } = await setup(t);
  const node = box(renderer, { w: 20, h: 20 });
  renderer.flush();
  await turn();
  const log = device.record();
  const controller = node.animateProp('alpha', 0, { duration: 500 });
  renderer.flush();
  await turn();
  advance(100);
  controller.pause();
  assert.equal(controller.state, 'paused');
  renderer.flush();
  await turn();
  const held = node.alpha;
  advance(100);
  await turn();
  assert.equal(node.alpha, held, 'a paused run moved');
  assert.equal(device(node.dom).opacity, held);
  controller.start();
  renderer.flush();
  await turn();
  advance(100);
  await turn();
  controller.stop();
  assert.equal(controller.state, 'stopped');
  renderer.flush();
  await turn();
  assert.deepEqual(opsOn(renderer, log, node, 'opacity').map((op) => op.o), ['start', 'pause', 'resume', 'stop']);
  const stoppedAt = node.alpha;
  assert.ok(stoppedAt > 0 && stoppedAt < 1, 'alpha ' + stoppedAt + ' after stop()');
  assert.ok(Math.abs(device(node.dom).opacity - stoppedAt) < 1e-3);

  // restore goes back to the value the run started from, at once.
  const second = node.animateProp('alpha', 0.2, { duration: 500 });
  second.restore();
  assert.equal(second.state, 'stopped');
  assert.equal(node.alpha, stoppedAt);
  renderer.flush();
  await turn();
  // The start never went out; the value it began at is written.
  assert.deepEqual(opsOn(renderer, log, node, 'opacity').map((op) => op.o), ['start', 'pause', 'resume', 'stop']);
  assert.equal(device(node.dom).opacity, stoppedAt);
});

test('a prop the render thread does not run stays on the JS clock', async (t) => {
  // The JavaScript clock runs in real time.
  const renderer = new SceneGraphRenderer({ flushBudgetMs: Infinity }, createElement('group'));
  t.after(() => {
    renderer.destroy();
    device.reset();
  });
  const node = box(renderer, { w: 20, h: 20 });
  renderer.flush();
  const log = device.record();
  const controller = node.animateProp('scale', 2, { duration: 20, easing: 'linear' });
  assert.equal(renderer.animator.running, true, 'the JS animator did not take the prop');
  await controller.waitUntilStopped();
  assert.deepEqual(requestsIn(renderer, log), [], 'scale was handed to the render thread');
  assert.equal(node.scaleX, 2);
  assert.equal(renderer.animator.running, false);
  assert.equal('id' in node.dom.props, false);
});

test('every x run goes to the render thread: a spring, a loop, a function easing, a delay, a repeat', async (t) => {
  const { renderer } = await setup(t);
  const node = box(renderer, { w: 20, h: 20 });
  renderer.flush();
  const log = device.record();
  const settings = [
    { spring: { duration: 500 } },
    { duration: 300, loop: true, stopMethod: 'reverse' },
    { duration: 300, easing: (p) => p * p },
    { duration: 300, delay: 100, repeat: 3, repeatDelay: 50 },
    { duration: 300, easing: 'ease-out-back' },
  ];
  for (const [i, setting] of settings.entries()) {
    const run = node.animateProp('x', 100 + i, setting);
    assert.equal(run.nativeClock, true, JSON.stringify(setting) + ' stayed on the JS clock');
    assert.equal(renderer.animator.running, false);
    renderer.flush();
    await turn();
    const op = opsOn(renderer, log, node).at(-1);
    assert.equal(op.o, 'start');
    assert.equal(op.comps[0].to, 100 + i);
    assert.ok(op.key.length >= 2 && op.key.length <= 240);
    assert.equal(op.key.length, op.comps[0].a.length);
    assert.equal(op.loop, setting.loop === true);
    run.stop();
  }
  assert.equal(renderer.stats().jsFrames, 0);
  assert.equal(renderer.stats().jsRuns, 0);
  assert.equal(renderer.stats().nativeRuns, settings.length);
});

test('an x run that takes over a running x run stays on the render thread and goes on at its speed', async (t) => {
  const { renderer, clock } = await setup(t);
  const node = box(renderer, { w: 20, h: 20 });
  renderer.flush();
  const log = device.record();
  // A spring on the render thread; the eased run that takes x from it goes
  // there too, and carries the spring's speed (common/carry.ts).
  const spring = node.animateProp('x', 500, { spring: { duration: 500 } });
  renderer.flush();
  await turn();
  clock.now += 40;
  await turn();
  assert.equal(spring.state, 'running');
  assert.ok(spring.velocity > 0, `the spring is not moving: ${spring.velocity}`);
  const eased = node.animateProp('x', 200, { duration: 300, easing: 'ease-out' });
  assert.equal(eased.nativeClock, true);
  assert.equal(spring.state, 'stopped');
  assert.equal(eased.state, 'running');
  renderer.flush();
  await turn();
  const [first, second] = opsOn(renderer, log, node).map((op) => op.comps[0]);
  // The spring's curve has a speed basis; the run that took over starts where the device has x.
  assert.equal(first.b.length, first.a.length);
  assert.equal('from' in second, false, 'the run that took x over sent from ' + second.from);
  assert.ok(second.v > 0, 'the run that took x over dropped its speed: ' + second.v);
  assert.equal(renderer.animator.running, false);
  assert.equal(renderer.stats().jsFrames, 0);
});

test('a loop runs on the render thread, one lap baked and repeated until it is stopped', async (t) => {
  const { renderer, advance } = await setup(t);
  const node = box(renderer, { w: 20, h: 20 });
  renderer.flush();
  const log = device.record();
  const controller = node.animateProp('x', 10, { duration: 5, loop: true });
  assert.equal(renderer.animator.running, false);
  renderer.flush();
  await turn();
  assert.deepEqual(opsOn(renderer, log, node).map(({ o, loop, ms }) => ({ o, loop, ms })), [{ o: 'start', loop: true, ms: 5 }]);
  advance(1000);
  await turn();
  await macrotask();
  assert.equal(controller.state, 'running');
  controller.stop();
  assert.equal(controller.state, 'stopped');
});

test('remove: a native fade to 0 takes its node at the end, as the JS clock does', async (t) => {
  const { renderer, advance } = await setup(t);
  const node = box(renderer, { w: 20, h: 20 });
  const kept = box(renderer, { w: 20, h: 20 });
  renderer.flush();
  await turn();
  const fade = node.animate({ alpha: 0 }, { duration: 100, remove: true }).start();
  const move = kept.animate({ x: 50 }, { duration: 100, remove: true }).start();
  assert.deepEqual([fade.nativeClock, move.nativeClock], [true, true]);
  renderer.flush();
  await turn();
  assert.equal(node.destroyed, false);
  advance(100);
  await turn();
  await macrotask();
  assert.equal(fade.state, 'stopped');
  assert.equal(node.destroyed, true, 'the faded node was kept');
  assert.equal(kept.destroyed, false, 'a node that only moved was taken');
  assert.equal(kept.x, 50);
});

test('the renderer root runs on the render thread too', async (t) => {
  const { renderer, advance } = await setup(t);
  const run = renderer.root.animateProp('x', 100, { duration: 100, easing: 'linear' });
  assert.equal(run.nativeClock, true);
  renderer.flush();
  await turn();
  advance(50);
  await turn();
  assert.equal(translation(renderer.root)[0], 50);
  advance(50);
  await turn();
  await macrotask();
  assert.equal(run.state, 'stopped');
  assert.equal(renderer.root.x, 100);
});
