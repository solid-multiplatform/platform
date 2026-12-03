// The Roku renderer's flush budget. A flush writes dirty nodes for at most
// `flushBudgetMs` of wall time (8 ms unless the settings say otherwise), so a
// large change never holds the device's one thread for a whole frame; what is
// left is written by the flushes that follow.
//
// The other Roku tests give their scenes a budget that cannot run out, since
// they read what one flush wrote. Here the clock is the test's own: it moves
// 9 ms every time the renderer reads it, so every flush is out of budget after
// its first node, whatever the machine is doing.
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
const { SceneGraphRenderer } = await import('../dist/roku/index.js');

const RED = 0xff0000ff;

/** A scene of `count` rectangles and a clock that outruns the budget. */
function slowScene(t, settings, count = 6) {
  let now = 0;
  t.mock.method(performance, 'now', () => (now += 9));
  const renderer = new SceneGraphRenderer(settings, createElement('group'));
  t.after(() => renderer.destroy());
  const nodes = Array.from({ length: count }, (_, i) =>
    renderer.createNode({ x: i * 10, y: 0, w: 8, h: 8, color: RED, parent: renderer.root }),
  );
  /** How many of the rectangles have reached SceneGraph. */
  const written = () => nodes.filter((node) => node.dom.children.length > 0).length;
  return { renderer, nodes, written };
}

test('a flush out of budget writes part of the scene and the next ones write the rest', (t) => {
  const { renderer, nodes, written } = slowScene(t, {});
  renderer.flush();
  const first = written();
  assert.ok(first < nodes.length, 'one flush wrote all ' + nodes.length + ' nodes');
  // Each further flush gets as far as its own budget: one more node at least.
  let flushes = 1;
  while (written() < nodes.length) {
    const before = written();
    renderer.flush();
    flushes++;
    assert.ok(written() > before, 'flush ' + flushes + ' wrote nothing');
  }
  assert.ok(flushes > 1);
});

test('the rest is written without another call: the renderer schedules its own flush', async (t) => {
  const { renderer, nodes, written } = slowScene(t, {});
  renderer.flush();
  assert.ok(written() < nodes.length);
  // Wait for the scene, not for a duration: a turn of the timer queue at a
  // time, until every node is written. The count bounds a renderer that
  // stopped scheduling, which would otherwise hang the test.
  for (let turn = 0; written() < nodes.length; turn++) {
    assert.ok(turn < 100, 'the renderer stopped flushing with ' + written() + ' of ' + nodes.length + ' written');
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  assert.equal(written(), nodes.length);
});

test('with a budget that cannot run out, one flush writes everything, on any clock', (t) => {
  const { renderer, nodes, written } = slowScene(t, { flushBudgetMs: Infinity }, 40);
  renderer.flush();
  assert.equal(written(), nodes.length);
});
