// The Roku SDK fake itself (tests/fakes/roku-sdk.mjs): writes reach the render
// thread at the microtask commit, in order; Animations are event-driven (no
// timer unless one runs, one per running Animation); the SolidMotionGroup
// model does what its BrightScript does.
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

test('an Animation is event-driven: one timer while it runs, none otherwise', async (t) => {
  t.after(() => device.reset());
  const counts = timers(t);
  const root = createElement('SolidMotionGroup');
  setProp(root, 'id', 's1');
  await microtask();
  assert.equal(counts.armed, 0, 'a node with no Animation armed a timer');
  // The model's own Animation, from a request.
  setProp(root, 'xRequest', { serial: 1, action: 'start', from: 0, to: 100, duration: 0.2, easing: 'linear' });
  await microtask();
  assert.equal(device.animations, 1);
  assert.equal(counts.live, 1, 'a running Animation has one end timer');
  const before = device(root).translation[0];
  assert.ok(before >= 0 && before < 100);
  // A pause clears the timer; a resume arms one again.
  setProp(root, 'xRequest', { serial: 2, action: 'pause' });
  await microtask();
  assert.equal(counts.live, 0, 'a paused Animation kept its timer');
  setProp(root, 'xRequest', { serial: 3, action: 'resume' });
  await microtask();
  assert.equal(counts.live, 1);
  const reports = [];
  setProp(root, 'onXState', (state) => reports.push(state));
  await new Promise((resolve) => setTimeout(resolve, 260));
  assert.deepEqual(device(root).translation, [100, 0]);
  assert.equal(counts.live, 0, 'a timer outlived the run');
  assert.deepEqual(reports.map((r) => [r.serial, r.state, r.value]).at(-1), [3, 'stopped', 100]);
});

test('the manual render clock: values at the clock, ends in order, no timers', async (t) => {
  t.after(() => device.reset());
  const counts = timers(t);
  device.manual(0);
  const root = createElement('group');
  const a = createElement('SolidMotionGroup');
  const b = createElement('SolidMotionGroup');
  setProp(a, 'id', 's1');
  setProp(b, 'id', 's2');
  insertNode(root, a);
  insertNode(root, b);
  const reports = [];
  setProp(a, 'onAlphaState', (state) => reports.push(['a', state.state]));
  setProp(b, 'onAlphaState', (state) => reports.push(['b', state.state]));
  setProp(a, 'alphaRequest', { serial: 1, action: 'start', from: 0, to: 1, duration: 0.3, easing: 'linear' });
  setProp(b, 'alphaRequest', { serial: 2, action: 'start', from: 1, to: 0, duration: 0.1, easing: 'outQuad' });
  await microtask();
  assert.equal(device(a).opacity, 0);
  device.advance(50);
  assert.equal(device(a).opacity, 50 / 300);
  assert.equal(device(b).opacity, 1 - (1 - (1 - 0.5) ** 2));
  device.advance(250);
  await microtask();
  assert.deepEqual(reports, [['b', 'stopped'], ['a', 'stopped']]);
  assert.equal(device(a).opacity, 1);
  assert.equal(device(b).opacity, 0);
  assert.equal(counts.armed, 0, 'the manual clock armed timers');
});

test('the SolidMotionGroup model: snap without an Animation, stop pins, start takes from', async (t) => {
  t.after(() => device.reset());
  device.manual(0);
  const node = createElement('SolidMotionGroup');
  setProp(node, 'id', 's9');
  setProp(node, 'translation', [10, 20]);
  const reports = [];
  setProp(node, 'onYState', (state) => reports.push(state));
  // A snap of an axis that never animated lands (it used to be dropped).
  setProp(node, 'yRequest', { serial: 1, action: 'snap', to: 55 });
  await microtask();
  assert.deepEqual(device(node).translation, [10, 55]);
  // A start with `from` begins there, not where the node is on screen.
  setProp(node, 'xRequest', { serial: 2, action: 'start', from: 100, to: 200, duration: 1, easing: 'linear' });
  await microtask();
  assert.deepEqual(device(node).translation, [100, 55]);
  device.advance(250);
  assert.deepEqual(device(node).translation, [125, 55]);
  // A stop holds the live value; nothing jumps back to the first key.
  setProp(node, 'xRequest', { serial: 3, action: 'stop' });
  await microtask();
  device.advance(500);
  assert.deepEqual(device(node).translation, [125, 55]);
  // A start without `from` takes over from the screen.
  setProp(node, 'xRequest', { serial: 4, action: 'start', to: 25, duration: 1, easing: 'linear' });
  await microtask();
  device.advance(500);
  assert.deepEqual(device(node).translation, [75, 55]);
  await macrotask();
  assert.deepEqual(reports, [], 'a snap reported a state');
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
  // Stopped and started again in one pass (one transaction).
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
  setProp(animHandle, 'control', 'stop');
  setProp(animHandle, 'control', 'start');
  device.advance(0);
  await macrotask();
  device.advance(200);
  await macrotask();
  assert.deepEqual(states.slice(2), ['running', 'stopped']);
});
