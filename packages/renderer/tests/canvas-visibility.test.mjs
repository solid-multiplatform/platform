// The Canvas backend's visibility model on a real Stage, with the frame and
// timer queues stubbed: a node out of the window holds back its subtree's
// updates and render list only when the window it closes shows nothing or
// every descendant lies inside its box (CoreNode.spills); any other leaves
// its children to classify themselves.
import assert from 'node:assert/strict';
import { test } from 'node:test';

const frames = [];
const timers = [];
let now = 1000;
let requested = 0;
// Color rects painted, in every canvas.
let fills = 0;
const drop = (queue, id) => {
  const at = queue.findIndex((entry) => entry.id === id);
  if (at !== -1) queue.splice(at, 1);
};
globalThis.requestAnimationFrame = (callback) => {
  frames.push({ id: ++requested, callback });
  return requested;
};
globalThis.cancelAnimationFrame = (id) => drop(frames, id);
globalThis.setTimeout = (callback, ms) => {
  timers.push({ id: ++requested, callback, at: now + ms });
  return requested;
};
globalThis.clearTimeout = (id) => drop(timers, id);
const canvas = () => {
  const surface = Object.assign(Object.create(HTMLCanvasElement.prototype), {
    width: 0,
    height: 0,
    getContext: () => context,
  });
  const context = new Proxy(
    {},
    {
      get(state, key) {
        if (key === 'measureText')
          return (text) => ({ width: text.length * 10 });
        if (key === 'fillRect') return () => fills++;
        return key in state ? state[key] : () => {};
      },
    },
  );
  return surface;
};
class Pixels {
  constructor(width, height) {
    this.width = width;
    this.height = height;
  }
}
globalThis.self = globalThis;
globalThis.location = { protocol: 'http:' };
globalThis.document = { createElement: canvas, hidden: false };
globalThis.ImageData = Pixels;
globalThis.ImageBitmap = class extends Pixels {
  close() {}
};
globalThis.HTMLImageElement = class {};
globalThis.HTMLCanvasElement = class {};
globalThis.FontFace = class {
  load() {
    return Promise.resolve(this);
  }
};

const { RendererMain, CanvasRenderer, CanvasTextRenderer } =
  await import('../dist/canvas/index.js');
const { WebPlatform } =
  await import('../dist/canvas/src/core/platforms/web/WebPlatform.js');
const { CoreNode } = await import('../dist/canvas/src/core/CoreNode.js');

class Platform extends WebPlatform {
  createCanvas() {
    return canvas();
  }
  addFont() {}
  getTimeStamp() {
    return now;
  }
}

// Each node's update calls, counted.
const updates = new Map();
const update = CoreNode.prototype.update;
CoreNode.prototype.update = function (...args) {
  updates.set(this, (updates.get(this) ?? 0) + 1);
  return update.apply(this, args);
};

const tasks = () => new Promise((resolve) => setImmediate(resolve));
/** Two frames: the write's, and one more with nothing written. */
const frame = async () => {
  for (let i = 0; i < 2; i++) {
    await tasks();
    now += 16;
    for (const timer of timers.splice(0)) timer.callback();
    for (const f of frames.splice(0)) f.callback(now);
  }
};

const IN_VIEWPORT = 8;
const OUT_OF_BOUNDS = 2;

const scene = async (t) => {
  const renderer = new RendererMain({
    appWidth: 1920,
    appHeight: 1080,
    canvas: canvas(),
    platform: Platform,
    renderEngine: CanvasRenderer,
    fontEngines: [CanvasTextRenderer],
    numImageWorkers: 0,
    createImageBitmapSupport: 'basic',
    devicePhysicalPixelRatio: 1,
    boundsMargin: [100, 100, 450, 50],
  });
  t.after(() => renderer.destroy());
  const box = (parent, x, y = 0, props = {}) =>
    renderer.createNode({
      x,
      y,
      w: 100,
      h: 100,
      color: 0xffffffff,
      parent,
      ...props,
    });
  const drawn = (node) => renderer.stage.renderList.includes(node);
  await frame();
  return { renderer, root: renderer.root, box, drawn };
};

test('rows out of the window, holding their tiles, are not updated below', async (t) => {
  const { root, box } = await scene(t);
  const column = box(root, 0, 0, { w: 1920, h: 20 * 350 });
  const rows = [];
  for (let r = 0; r < 20; r++) {
    // Sized to its tiles, as a flex row grows to its content.
    const row = box(column, 0, r * 350, { w: 3200, h: 300 });
    rows.push(row);
    for (let c = 0; c < 10; c++) box(row, c * 320, 0, { w: 300, h: 300 });
  }
  await frame();
  const far = rows[19].children[0];
  assert.equal(far.renderState, OUT_OF_BOUNDS);
  updates.clear();
  for (let i = 1; i <= 5; i++) {
    column.y = -i * 40;
    await frame();
  }
  assert.equal(updates.get(far) ?? 0, 0, 'a tile of a row far below');
  assert.ok((updates.get(rows[19]) ?? 0) > 0, 'its row is');
});

test('a tile past the box of its row out of the window is updated and drawn', async (t) => {
  const { root, box, drawn } = await scene(t);
  // A rail flung past its end: its box left the window, its last tile did
  // not.
  const row = box(root, -3000, 100, { w: 1920, h: 300 });
  const tile = box(row, 3100, 0);
  await frame();
  assert.equal(row.renderState, OUT_OF_BOUNDS);
  assert.equal(tile.renderState, IN_VIEWPORT);
  assert.equal(drawn(tile), true);
  row.x = -3050;
  await frame();
  assert.equal(tile.renderState, IN_VIEWPORT, 'it moves with the row');
  assert.equal(drawn(tile), true);
});

test('a clipping node resized while out seals nothing once it stops clipping', async (t) => {
  const { root, box, drawn } = await scene(t);
  const clip = box(root, -300, 100, { w: 400, h: 200, clipping: true });
  const child = box(clip, 250);
  await frame();
  assert.equal(child.renderState, IN_VIEWPORT);
  // Its box is [-300, -100]: the child, at x -50 to 50, is past it.
  clip.w = 200;
  await frame();
  assert.equal(clip.renderState, OUT_OF_BOUNDS);
  clip.clipping = false;
  await frame();
  assert.equal(child.renderState, IN_VIEWPORT, 'the child');
  assert.equal(drawn(child), true, 'the child is drawn');
});

test('a clipping node of zero width clips its children away', async (t) => {
  const { root, box } = await scene(t);
  // A drawer about to open. Its child is the only thing painted.
  const drawer = box(root, 100, 100, { w: 0, h: 300, clipping: true });
  const child = box(drawer, 0, 0);
  await frame();
  // No area: nothing in it is in the viewport, and nothing is painted.
  assert.notEqual(child.renderState, IN_VIEWPORT);
  fills = 0;
  child.color = 0x00ff00ff;
  await frame();
  assert.equal(fills, 0, 'nothing painted');
  drawer.w = 200;
  await frame();
  assert.equal(child.renderState, IN_VIEWPORT, 'once it opens');
  assert.ok(fills > 0, 'painted once it opens');
});
