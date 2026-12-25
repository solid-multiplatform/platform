/**
 * The image memory controls of the scene contract on WebGL: `trimMemory`
 * frees every texture no node wants at once, inside the grace period that
 * holds a cleanup back, and never one a node draws; `setImageMemoryBudget`
 * lowers the budget and frees down to it.
 *
 *   pnpm test:webgl:chromium -- tests/webgl/image-memory.test.tsx
 */
import { expect, test } from 'vitest';
import { RendererMain, type INode } from '@solid-multiplatform/renderer';
import { imageFixtures, posterFixture } from './image-fixtures';

// Keep the drawing buffer, so that a pixel can be read after a frame.
const getContext = HTMLCanvasElement.prototype.getContext;
HTMLCanvasElement.prototype.getContext = function (
  this: HTMLCanvasElement,
  type: string,
  attributes?: Record<string, unknown>,
) {
  return getContext.call(
    this,
    type,
    type.startsWith('webgl')
      ? { ...attributes, preserveDrawingBuffer: true }
      : attributes,
  );
} as typeof getContext;

const RED = [255, 0, 0, 255];
const MB = 1e6;

const frame = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => setTimeout(resolve, 0)),
  );
const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

async function until(done: () => boolean, what: string): Promise<void> {
  const started = performance.now();
  while (!done()) {
    if (performance.now() - started > 10000)
      throw new Error(`${what} did not happen in 10 s`);
    await frame();
  }
}

function scene() {
  const target = document.body.appendChild(document.createElement('div'));
  const renderer = new RendererMain(
    {
      appWidth: 100,
      appHeight: 100,
      deviceLogicalPixelRatio: 1,
      devicePhysicalPixelRatio: 1,
      clearColor: 0x000000ff,
    },
    target,
  );
  const canvas = target.querySelector('canvas')!;
  const gl = (canvas.getContext('webgl2') ??
    canvas.getContext('webgl')) as WebGLRenderingContext;
  const centre = () => {
    const out = new Uint8Array(4);
    gl.readPixels(50, canvas.height - 51, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
    return Array.from(out);
  };
  /** `count` small poster nodes along the top edge, all in view; resolves once loaded. */
  const posters = async (from: number, count: number): Promise<INode[]> => {
    let loaded = 0;
    const nodes = Array.from({ length: count }, (_, i) => {
      const node = renderer.createNode({
        x: (i % 20) * 5,
        y: 0,
        w: 5,
        h: 8,
        color: 0xffffffff,
        src: posterFixture(from + i),
        // Decoded whole, 256 x 384 each, not at their 5 x 8 box.
        textureOptions: { decodeSize: 'source' },
        parent: renderer.root,
      });
      node.on('loaded', () => loaded++);
      return node;
    });
    await until(() => loaded === count, `${count} posters loading`);
    return nodes;
  };
  const done = () => {
    renderer.destroy();
    target.remove();
  };
  return { renderer, centre, posters, done };
}

test('trimMemory frees what no node wants at once, never what a node draws', async () => {
  const { renderer, centre, posters, done } = scene();
  try {
    expect(renderer.capabilities.images?.trim).toBe(true);
    const shown = renderer.createNode({
      x: 25,
      y: 25,
      w: 50,
      h: 50,
      color: 0xffffffff,
      src: imageFixtures.wide,
      parent: renderer.root,
    });
    let loaded = false;
    shown.on('loaded', () => (loaded = true));
    await until(() => loaded, 'the shown image');
    await frame();
    expect(centre()).toEqual(RED);
    const before = renderer.memoryInfo().memUsed;

    const nodes = await posters(1000, 20);
    expect(renderer.memoryInfo().memUsed - before).toBeGreaterThan(
      20 * 256 * 384 * 4,
    );
    for (const node of nodes) node.destroy();
    // Within the grace period a cleanup keeps them.
    renderer.cleanup(false);
    expect(renderer.memoryInfo().memUsed - before).toBeGreaterThan(
      20 * 256 * 384 * 4,
    );
    renderer.trimMemory('moderate');
    expect(Math.abs(renderer.memoryInfo().memUsed - before)).toBeLessThan(MB);
    await frame();
    expect(centre(), 'the shown image after the trim').toEqual(RED);

    // A critical trim too keeps what a node draws.
    renderer.trimMemory('critical');
    await frame();
    expect(centre()).toEqual(RED);
    expect(renderer.memoryInfo().renderableTexturesLoaded).toBeGreaterThan(0);
  } finally {
    done();
  }
});

test('setImageMemoryBudget lowers the budget and frees every unwanted texture', async () => {
  const { renderer, centre, posters, done } = scene();
  try {
    const shown = renderer.createNode({
      x: 25,
      y: 25,
      w: 50,
      h: 50,
      color: 0xffffffff,
      src: imageFixtures.wide,
      parent: renderer.root,
    });
    let loaded = false;
    shown.on('loaded', () => (loaded = true));
    await until(() => loaded, 'the shown image');
    const nodes = await posters(2000, 5);
    for (const node of nodes) node.destroy();
    // Past the grace period: a cleanup may free them.
    await sleep(2100);
    const unwanted = () => {
      const info = renderer.memoryInfo();
      return info.memUsed - info.renderableMemUsed - info.decodedBytes;
    };
    expect(unwanted()).toBeGreaterThan(5 * 256 * 384 * 4);
    renderer.setImageMemoryBudget(1);
    await frame();
    expect(renderer.memoryInfo().criticalThreshold).toBe(1);
    expect(unwanted()).toBe(0);
    expect(centre(), 'the shown image').toEqual(RED);
    // Kept in the settings: a later textureMemory change leaves it.
    renderer.setOptions({ textureMemory: { cleanupInterval: 1000 } });
    expect(renderer.memoryInfo().criticalThreshold).toBe(1);
    // Not a positive number: ignored.
    renderer.setImageMemoryBudget(0);
    renderer.setImageMemoryBudget(Number.NaN);
    expect(renderer.memoryInfo().criticalThreshold).toBe(1);
  } finally {
    done();
  }
});
