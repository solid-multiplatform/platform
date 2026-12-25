// The WebGL scene pass's visibility model on a headless RendererCore: a node
// out of the window culls its subtree when it closes a clip window (it
// clips, unrotated) or when every descendant lies inside its box; a node
// that does neither leaves its children to classify themselves. Runs as a
// development build (__DEV__), for the warning a rotated clipping node
// gives.
import assert from 'node:assert/strict';
import { test } from 'node:test';

globalThis.__DEV__ = true;
const { RendererCore } = await import('../dist/webgl/src/core/RendererCore.js');

const IN_VIEWPORT = 8;
const OUT_OF_BOUNDS = 2;

function scene() {
  const core = new RendererCore({ appWidth: 1920, appHeight: 1080 });
  const box = (parent, x, y = 0, props = {}) =>
    core.createNode({ x, y, w: 100, h: 100, color: 0xffffffff, parent, ...props });
  return { core, box };
}

test('a child in the window is drawn under a non-clipping parent out of it', () => {
  const { core, box } = scene();
  const parent = box(core.root, -10000, 100);
  const child = box(parent, 10100);
  core.update();
  assert.equal(parent.renderState, OUT_OF_BOUNDS);
  assert.equal(child.renderState, IN_VIEWPORT);
  assert.equal(core.scene.emitted, 1, 'the child is drawn');
  // A frame where only something else changed: the walk goes on below the
  // clean parent, and draws the clean child.
  const other = box(core.root, 500, 500);
  core.update();
  other.color = 0xff0000ff;
  core.update();
  assert.equal(child.renderState, IN_VIEWPORT);
  assert.equal(core.scene.emitted, 2, 'the child and the other node');
});

test('clipping turned on for a node out of the window takes its children out', () => {
  const { core, box } = scene();
  const parent = box(core.root, -10000, 100);
  const child = box(parent, 10100);
  const grandchild = box(child, 10);
  core.update();
  assert.equal(grandchild.renderState, IN_VIEWPORT);
  parent.clipping = true;
  core.update();
  assert.equal(child.renderState, OUT_OF_BOUNDS, 'the child');
  assert.equal(grandchild.renderState, OUT_OF_BOUNDS, 'the grandchild');
  assert.equal(core.scene.emitted, 0, 'nothing is drawn');
  // And off again: they classify themselves.
  parent.clipping = false;
  core.update();
  assert.equal(child.renderState, IN_VIEWPORT);
  assert.equal(grandchild.renderState, IN_VIEWPORT);
});

test('a clipping node that leaves takes out children under a non-clipping one', () => {
  const { core, box } = scene();
  const clip = box(core.root, 100, 100, { w: 1000, h: 500, clipping: true });
  const wrapper = box(clip, -5000);
  const child = box(wrapper, 5100);
  core.update();
  assert.equal(wrapper.renderState, OUT_OF_BOUNDS);
  assert.equal(child.renderState, IN_VIEWPORT);
  clip.x = -20000;
  core.update();
  assert.equal(child.renderState, OUT_OF_BOUNDS, 'swept through the wrapper');
  clip.x = 100;
  core.update();
  assert.equal(child.renderState, IN_VIEWPORT, 'back with the clip');
});

test('world alpha 0 on a non-clipping node out of the window hides its children', () => {
  const { core, box } = scene();
  const parent = box(core.root, -10000, 100);
  box(parent, 10100);
  core.update();
  assert.equal(core.scene.emitted, 1);
  parent.alpha = 0;
  core.update();
  assert.equal(core.scene.emitted, 0, 'the child is not drawn');
  parent.alpha = 1;
  core.update();
  assert.equal(core.scene.emitted, 1, 'shown again');
});

test('a rotated clipping node does not clip, and a development build warns once', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const { core, box } = scene();
  const clip = box(core.root, 100, 100, { w: 200, h: 200, clipping: true });
  // On screen, past the clip's right edge.
  const past = box(clip, 1000);
  core.update();
  assert.notEqual(past.renderState, IN_VIEWPORT, 'clipped while unrotated');
  assert.equal(warn.mock.callCount(), 0);
  clip.rotation = 0.1;
  core.update();
  assert.equal(past.renderState, IN_VIEWPORT, "the parent's window applies");
  clip.rotation = 0.2;
  core.update();
  assert.equal(warn.mock.callCount(), 1, 'warned once');
  assert.match(String(warn.mock.calls[0].arguments[0]), /rotated or skewed/);
});

test('a node out of the window with every child inside its box culls them', () => {
  const { core, box } = scene();
  // A column of rows grown to their content: one in the window, one below.
  const column = box(core.root, 0, 0, { w: 0, h: 0 });
  const shown = box(column, 0, 200, { w: 2000, h: 100 });
  const row = box(column, 0, 3000, { w: 2000, h: 100 });
  const tiles = Array.from({ length: 20 }, (_, i) => box(row, i * 100));
  core.update();
  assert.equal(tiles[0].renderState, OUT_OF_BOUNDS);
  shown.color = 0xff0000ff;
  core.update();
  assert.equal(core.scene.visited, 4, 'the root, the column and two rows');
  // Scrolled by the column: the row comes in, then goes out again.
  column.y = -2800;
  core.update();
  assert.equal(tiles[0].renderState, IN_VIEWPORT);
  column.y = 0;
  core.update();
  assert.equal(tiles[0].renderState, OUT_OF_BOUNDS, 'swept out with the row');
  assert.equal(core.scene.visited, 4, 'not walked below the row');
  column.y = 10;
  core.update();
  assert.equal(core.scene.visited, 4, 'nor in a frame the column moves');
});

test('a parent whose children came back inside its box culls them again', () => {
  const { core, box } = scene();
  const column = box(core.root, 0, 0, { w: 0, h: 0 });
  const row = box(column, 0, 3000, { w: 2000, h: 100 });
  const tile = box(row, 0);
  core.update();
  tile.y = -2900;
  core.update();
  assert.equal(tile.renderState, IN_VIEWPORT);
  tile.y = 0;
  core.update();
  assert.equal(tile.renderState, OUT_OF_BOUNDS);
  // The row reached past its box: it is walked until it is composed again.
  core.update();
  assert.equal(core.scene.visited, 4, 'the root, the column, the row, the tile');
  column.x = 1;
  core.update();
  core.update();
  assert.equal(core.scene.visited, 3, 'the root, the column, the row');
});

test('a child that leaves the box of its culled parent for the window is drawn', () => {
  const { core, box } = scene();
  const row = box(core.root, 0, 3000, { w: 2000, h: 100 });
  const tile = box(row, 0);
  const inner = box(tile, 0, 0, { w: 50, h: 50 });
  core.update();
  core.update();
  assert.equal(core.scene.visited, 2, 'the root and the row');
  tile.y = -2900;
  core.update();
  assert.equal(tile.renderState, IN_VIEWPORT, 'the child');
  assert.equal(inner.renderState, IN_VIEWPORT, 'its child');
  assert.equal(core.scene.emitted, 2);
  // A grandchild alone, past both boxes.
  tile.y = 0;
  core.update();
  assert.equal(inner.renderState, OUT_OF_BOUNDS);
  inner.y = -2900;
  core.update();
  assert.equal(inner.renderState, IN_VIEWPORT, 'the grandchild');
  core.update();
  assert.equal(inner.renderState, IN_VIEWPORT, 'and on the next frame');
  assert.equal(core.scene.emitted, 1);
});

test('a parent out of the window that shrinks off its children brings them in', () => {
  const { core, box } = scene();
  // Mounted at its bottom edge: its box is [-1200, -200], the child's is
  // [-300, -200].
  const parent = box(core.root, 0, -200, { w: 1000, h: 1000, mountY: 1 });
  const child = box(parent, 0, 900);
  core.update();
  core.update();
  assert.equal(child.renderState, OUT_OF_BOUNDS);
  assert.equal(core.scene.visited, 2, 'the root and the parent');
  // Its box is [-300, -200] now: the child, 900 below its top, is in.
  parent.h = 100;
  core.update();
  assert.equal(child.renderState, IN_VIEWPORT);
});

test('a clipping node out of the window that stops clipping brings in a child past its box', () => {
  const { core, box } = scene();
  // In the window while it clips: its child, past its box, is clipped away.
  const clip = box(core.root, -300, 100, { w: 400, h: 200, clipping: true });
  const child = box(clip, 1000);
  core.update();
  assert.equal(clip.renderState, IN_VIEWPORT);
  assert.notEqual(child.renderState, IN_VIEWPORT, 'clipped away');
  // Narrowed out of the window: its box is [-300, -100]; the child does not
  // move.
  clip.w = 200;
  core.update();
  assert.equal(clip.renderState, OUT_OF_BOUNDS);
  core.update();
  // Its clipping ends: the child, at x 700, paints in the window.
  clip.clipping = false;
  core.update();
  assert.equal(child.renderState, IN_VIEWPORT, 'the child');
  assert.equal(core.scene.emitted, 1, 'the child is drawn');
  core.update();
  assert.equal(child.renderState, IN_VIEWPORT, 'and on the next frame');
});

test('a clipping node resized while culled by its window seals nothing once it stops clipping', () => {
  const { core, box } = scene();
  // Its child, at x 250 to 350 in its box, is inside it.
  const clip = box(core.root, -300, 100, { w: 400, h: 200, clipping: true });
  const child = box(clip, 250);
  core.update();
  assert.equal(child.renderState, IN_VIEWPORT);
  // Narrowed out of the window, its box is [-300, -100]: the child, now at
  // x -50 to 50 and past its box, is clipped away with it.
  clip.w = 200;
  core.update();
  core.update();
  assert.equal(child.renderState, OUT_OF_BOUNDS);
  clip.clipping = false;
  core.update();
  assert.equal(child.renderState, IN_VIEWPORT, 'the child');
  assert.equal(core.scene.emitted, 1, 'the child is drawn');
});

test('a node resized while hidden by alpha 0 brings in a child past its box when shown', () => {
  const { core, box } = scene();
  const parent = box(core.root, -300, 100, { w: 400, h: 200 });
  const child = box(parent, 250);
  core.update();
  parent.alpha = 0;
  core.update();
  // Hidden, it narrows out of the window; its child is past its box, at x
  // -50 to 50.
  parent.w = 200;
  core.update();
  core.update();
  parent.alpha = 1;
  core.update();
  assert.equal(parent.renderState, OUT_OF_BOUNDS);
  assert.equal(child.renderState, IN_VIEWPORT, 'the child');
  assert.equal(core.scene.emitted, 1, 'the child is drawn');
});
