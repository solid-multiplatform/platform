// The Roku SDK fake itself (tests/fakes/roku-sdk.mjs): writes reach the render
// thread at the microtask commit, in order; Animations are event-driven (no
// timer unless one runs, one per running Animation); the SolidMotion model
// does what its BrightScript does.
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { createElement, setProp, insertNode, tmTransaction, device } = await import('./fakes/roku-sdk.mjs');

const microtask = () => Promise.resolve();
/** After the commit, the macrotask that brings output fields to the TS side. */
const macrotask = async () => {
  await microtask();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

/** Counts timers armed and live until the test ends. */
function timers(t) {
  const set = globalThis.setTimeout;
  const clear = globalThis.clearTimeout;
  const live = new Set();
  const counts = { armed: 0, get live() { return live.size; } };
  globalThis.setTimeout = (fn, ms, ...rest) => {
    counts.armed++;
    const id = set(() => {
      live.delete(id);
      fn(...rest);
    }, ms);
    live.add(id);
    return id;
  };
  globalThis.clearTimeout = (id) => {
    live.delete(id);
    clear(id);
  };
  t.after(() => {
    globalThis.setTimeout = set;
    globalThis.clearTimeout = clear;
  });
  return counts;
}

/** An op's keys for a linear run: two over `ms`. */
const linear = (ms) => ({ key: [0, 1], ms, loop: false });

test('writes reach the render thread at the microtask commit, in write order', async (t) => {
  t.after(() => device.reset());
  const root = createElement('group');
  const box = createElement('group');
  insertNode(root, box);
  setProp(box, 'translation', [1, 2]);
  setProp(box, 'translation', [3, 4]);
  setProp(box, 'opacity', 0.5);
  // The mirror has it at once; the render thread has nothing yet.
  assert.deepEqual(box.props.translation, [3, 4]);
  assert.equal(device(box), undefined);
  const log = device.record();
  await microtask();
  assert.deepEqual(device(box).translation, [3, 4]);
  assert.equal(device(box).opacity, 0.5);
  assert.equal(device(root).children[0], box);
  assert.deepEqual(
    log[0].filter((op) => op.k === 'set').map((op) => [op.name, op.value]),
    [['translation', [1, 2]], ['translation', [3, 4]], ['opacity', 0.5]],
  );
  // A removal waits for the transaction that commits it, after its writes.
  tmTransaction.removeNode(root, box);
  setProp(box, 'opacity', 1);
  assert.equal(device(root).children.length, 1);
  await microtask();
  assert.equal(device(root).children.length, 0);
  assert.equal(device(box).opacity, 1);
  device.record(false);
});

/** A SolidMotion driver in `root`, as the renderer makes it: it and its holder are children of the root group. */
function motion(root) {
  const holder = createElement('group');
  const node = createElement('SolidMotion');
  insertNode(root, holder);
  insertNode(root, node);
  setProp(node, 'holder', holder);
  let s = 0;
  return { node, holder, send: (...ops) => setProp(node, 'request', { s: ++s, ops }) };
}

let nextOp = 0;
/** A start op on `field` of node `id`, on `curve`. */
const start = (id, field, comps, curve) => ({ o: 'start', r: ++nextOp, id, field, kind: field === 'opacity' ? 'f' : 'v2', ...curve, comps });

/** A plain Group with an id in `root`. */
function group(root, id) {
  const node = createElement('group');
  setProp(node, 'id', id);
  insertNode(root, node);
  return node;
}

test('an Animation is event-driven: one timer while it runs, none otherwise', async (t) => {
  t.after(() => device.reset());
  const counts = timers(t);
  const root = createElement('group');
  const box = group(root, 's1');
  const driver = motion(root);
  await microtask();
  assert.equal(counts.armed, 0, 'the driver armed a timer');
  const reports = [];
  setProp(driver.node, 'onReport', (report) => reports.push(report));
  const op = start('s1', 'translation', [{ from: 0, to: 100, v: 0, a: [1, 0] }, {}], linear(200));
  driver.send(op);
  await microtask();
  assert.equal(device.animations, 1);
  assert.equal(counts.live, 1, 'a running Animation has one end timer');
  const before = device(box).translation[0];
  assert.ok(before >= 0 && before < 100);
  // A pause clears the timer; a resume arms one again.
  driver.send({ o: 'pause', id: 's1', field: 'translation' });
  await microtask();
  assert.equal(counts.live, 0, 'a paused Animation kept its timer');
  driver.send({ o: 'resume', id: 's1', field: 'translation' });
  await microtask();
  assert.equal(counts.live, 1);
  await new Promise((resolve) => setTimeout(resolve, 260));
  assert.deepEqual(device(box).translation, [100, 0]);
  assert.equal(counts.live, 0, 'a timer outlived the run');
  assert.deepEqual(reports, [{ s: 1, done: [op.r] }]);
});

test('the manual render clock: values at the clock, ends in order, one report each, no timers', async (t) => {
  t.after(() => device.reset());
  const counts = timers(t);
  device.manual(0);
  const root = createElement('group');
  const a = group(root, 's1');
  const b = group(root, 's2');
  const driver = motion(root);
  const reports = [];
  setProp(driver.node, 'onReport', (report) => reports.push(report.done));
  const first = start('s1', 'opacity', [{ from: 0, to: 1, v: 0, a: [1, 0] }], linear(300));
  // Three keys: half way in time, a quarter of the way to go.
  const second = start('s2', 'opacity', [{ from: 1, to: 0, v: 0, a: [1, 0.25, 0] }], { key: [0, 0.5, 1], ms: 100, loop: false });
  driver.send(first, second);
  await microtask();
  assert.equal(device(a).opacity, 0);
  device.advance(50);
  assert.equal(device(a).opacity, 50 / 300);
  assert.equal(device(b).opacity, 0.25);
  device.advance(250);
  await microtask();
  assert.deepEqual(reports, [[second.r], [first.r]]);
  assert.equal(device(a).opacity, 1);
  assert.equal(device(b).opacity, 0);
  assert.equal(counts.armed, 0, 'the manual clock armed timers');
});

test('the SolidMotion model: set beside the live value, stop pins, start takes from', async (t) => {
  t.after(() => device.reset());
  device.manual(0);
  const root = createElement('group');
  const node = group(root, 's9');
  setProp(node, 'translation', [10, 20]);
  const driver = motion(root);
  const reports = [];
  setProp(driver.node, 'onReport', (report) => reports.push(report));
  // A set with no pair: y lands, x is the device's own.
  driver.send({ o: 'set', id: 's9', field: 'translation', kind: 'v2', comps: [{}, { from: 55 }] });
  await microtask();
  assert.deepEqual(device(node).translation, [10, 55]);
  // A start with `from` begins there, not where the node is on screen.
  driver.send(start('s9', 'translation', [{ from: 100, to: 200, v: 0, a: [1, 0] }, {}], linear(1000)));
  await microtask();
  assert.deepEqual(device(node).translation, [100, 55]);
  device.advance(250);
  assert.deepEqual(device(node).translation, [125, 55]);
  // A stop holds the live value; nothing jumps back to the first key.
  driver.send({ o: 'stop', id: 's9', field: 'translation' });
  await microtask();
  device.advance(500);
  assert.deepEqual(device(node).translation, [125, 55]);
  // A start without `from` takes over from the screen.
  driver.send(start('s9', 'translation', [{ to: 25, v: 0, a: [1, 0] }, {}], linear(1000)));
  await microtask();
  device.advance(500);
  assert.deepEqual(device(node).translation, [75, 55]);
  await macrotask();
  assert.deepEqual(reports, [], 'a stopped pair reported its end');
  // Forget: the pair stops, the handle goes.
  driver.send({ o: 'forget', ids: ['s9'] });
  await microtask();
  assert.equal(device.animations, 0);
});

test('a start plays its keys: to + (start - to) * a + v * b, from the live value plus shift, clamped, a loop repeats', async (t) => {
  t.after(() => device.reset());
  device.manual(0);
  const root = createElement('group');
  const node = group(root, 's7');
  const other = group(root, 's8');
  setProp(node, 'translation', [0, 0]);
  setProp(node, 'opacity', 0.5);
  setProp(other, 'translation', [40, 0]);
  const driver = motion(root);
  driver.send(
    // A curve with a speed basis: at the middle key, half way plus 0.1 s of v.
    start('s7', 'translation', [{ from: 0, to: 100, a: [1, 0.5, 0], b: [0, 0.1, 0], v: 200 }, { from: 0 }], { key: [0, 0.5, 1], ms: 400, loop: true }),
    // From the live opacity past 1 and back: the device shows 1 at the top.
    start('s7', 'opacity', [{ to: 1, a: [1, -1, 0], v: 0, clamp: [0, 1] }], { key: [0, 0.5, 1], ms: 400, loop: false }),
    // From the live value moved by 10.
    start('s8', 'translation', [{ to: 0, shift: 10, v: 0, a: [1, 0] }, {}], linear(100)),
  );
  await microtask();
  assert.deepEqual(device(other).translation, [50, 0]);
  device.advance(50);
  assert.deepEqual(device(other).translation, [25, 0]);
  device.advance(150);
  assert.deepEqual(device(node).translation, [100 - 100 * 0.5 + 200 * 0.1, 0]);
  assert.equal(device(node).opacity, 1);
  device.advance(200);
  assert.equal(device(node).opacity, 1);
  // The loop starts its lap over.
  device.advance(200);
  assert.deepEqual(device(node).translation, [70, 0]);
});

test('a request written again with more ops runs each op once', async (t) => {
  t.after(() => device.reset());
  device.manual(0);
  const root = createElement('group');
  const a = group(root, 's1');
  const b = group(root, 's2');
  const driver = motion(root);
  const first = start('s1', 'opacity', [{ from: 0, to: 1, v: 0, a: [1, 0] }], linear(100));
  const second = start('s2', 'opacity', [{ from: 0, to: 1, v: 0, a: [1, 0] }], linear(100));
  setProp(driver.node, 'request', { s: 5, ops: [first] });
  await microtask();
  device.advance(50);
  // The same serial in a later commit: the first op is not run again.
  setProp(driver.node, 'request', { s: 5, ops: [first, second] });
  await microtask();
  assert.equal(device(a).opacity, 0.5);
  assert.equal(device(b).opacity, 0);
  assert.equal(device.animations, 2);
});

test('the firmware quirk: an Animation restarted in the pass that stopped it never reports stopped', async (t) => {
  t.after(() => device.reset());
  device.manual(0);
  const node = createElement('group');
  setProp(node, 'id', 'q');
  await microtask();
  // An Animation driven from the TS side, so the test plays the script.
  const states = [];
  const animHandle = createElement('Animation');
  const interp = createElement('FloatFieldInterpolator');
  insertNode(animHandle, interp);
  insertNode(node, animHandle);
  setProp(interp, 'key', [0, 1]);
  setProp(interp, 'keyValue', [0, 1]);
  setProp(interp, 'fieldToInterp', 'q.opacity');
  setProp(animHandle, 'duration', 0.1);
  setProp(animHandle, 'onState', (state) => states.push(state));
  setProp(animHandle, 'control', 'start');
  await macrotask();
  assert.deepEqual(states, ['running']);
  // Stopped after a frame, and started again in one pass (one transaction).
  device.advance(16);
  setProp(animHandle, 'control', 'stop');
  setProp(animHandle, 'control', 'start');
  await macrotask();
  assert.deepEqual(states, ['running', 'stopped']);
  device.advance(200);
  await macrotask();
  assert.equal(device(node).opacity, 1, 'the restarted run did not play');
  assert.deepEqual(states, ['running', 'stopped'], 'the restarted run reported its end');
  // Off, the same sequence reports the end.
  device.quirk = false;
  setProp(animHandle, 'control', 'start');
  await macrotask();
  device.advance(16);
  setProp(animHandle, 'control', 'stop');
  setProp(animHandle, 'control', 'start');
  device.advance(0);
  await macrotask();
  device.advance(200);
  await macrotask();
  assert.deepEqual(states.slice(2), ['running', 'stopped', 'running', 'stopped']);
});
