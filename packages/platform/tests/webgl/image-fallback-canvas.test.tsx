/**
 * The Canvas 2D backend's `fallbackSrc` (scene contract R6, its
 * `capabilities.images.fallbackSrc`): drawn once `src` failed for good,
 * after the one `failed` event, with no event of its own; a new `src`
 * replaces it. Pixels read from the canvas.
 *
 *   pnpm test:webgl:chromium -- tests/webgl/image-fallback-canvas.test.tsx
 */
import { expect, test } from 'vitest';
import {
  CanvasRenderer,
  CanvasTextRenderer,
  RendererMain,
} from '@solid-multiplatform/renderer/canvas';
import { imageFixtures } from './image-fixtures';

const RED = [255, 0, 0, 255];
const BLUE = [0, 0, 255, 255];
const GREEN = [0, 255, 0, 255];

const frame = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => setTimeout(resolve, 0)),
  );

async function until(done: () => boolean, what: string): Promise<void> {
  const started = performance.now();
  while (!done()) {
    if (performance.now() - started > 8000)
      throw new Error(`${what} did not happen in 8 s`);
    await frame();
  }
}

test('Canvas: the fallback is drawn after the one failure, silently, until a new src', async () => {
  const target = document.body.appendChild(document.createElement('div'));
  const renderer = new RendererMain(
    {
      appWidth: 100,
      appHeight: 100,
      deviceLogicalPixelRatio: 1,
      devicePhysicalPixelRatio: 1,
      clearColor: 0x000000ff,
      numImageWorkers: 0,
      renderEngine: CanvasRenderer,
      fontEngines: [CanvasTextRenderer],
    },
    target,
  );
  const canvas = target.querySelector('canvas')!;
  const context = canvas.getContext('2d')!;
  const centre = () => [...context.getImageData(50, 50, 1, 1).data];
  try {
    expect(renderer.capabilities.images?.fallbackSrc).toBe(true);
    const node = renderer.createNode({
      x: 0,
      y: 0,
      w: 100,
      h: 100,
      color: 0xffffffff,
      placeholderColor: 0x00ff00ff,
      fallbackSrc: imageFixtures.wide,
      parent: renderer.root,
    });
    const loaded: unknown[] = [];
    const failed: unknown[] = [];
    node.on('loaded', (_target: unknown, payload: unknown) => {
      loaded.push(payload);
    });
    node.on('failed', (_target: unknown, payload: unknown) => {
      failed.push(payload);
    });
    node.src = imageFixtures.missing;
    await until(() => centre().join() === GREEN.join(), 'the placeholder');
    await until(() => failed.length === 1, 'the final failure');
    await until(() => centre().join() === RED.join(), 'the fallback drawn');
    for (let i = 0; i < 10; i++) await frame();
    expect(failed.length, 'failed events').toBe(1);
    expect(loaded, 'the fallback reports nothing').toEqual([]);
    expect(node.w, 'the fallback sizes nothing').toBe(100);

    node.src = imageFixtures.pixel;
    await until(() => loaded.length === 1, 'the new src loading');
    await until(() => centre().join() === BLUE.join(), 'the new src drawn');
    expect(loaded[0]).toEqual({
      type: 'texture',
      dimensions: { w: 1, h: 1 },
    });
  } finally {
    renderer.destroy();
    target.remove();
  }
});

test('Canvas: a src written by a failed listener wins over the fallback of the src that failed', async () => {
  const target = document.body.appendChild(document.createElement('div'));
  const renderer = new RendererMain(
    {
      appWidth: 100,
      appHeight: 100,
      deviceLogicalPixelRatio: 1,
      devicePhysicalPixelRatio: 1,
      clearColor: 0x000000ff,
      numImageWorkers: 0,
      renderEngine: CanvasRenderer,
      fontEngines: [CanvasTextRenderer],
    },
    target,
  );
  const canvas = target.querySelector('canvas')!;
  const context = canvas.getContext('2d')!;
  const centre = () => [...context.getImageData(50, 50, 1, 1).data];
  try {
    const node = renderer.createNode({
      x: 0,
      y: 0,
      w: 100,
      h: 100,
      color: 0xffffffff,
      fallbackSrc: imageFixtures.wide,
      parent: renderer.root,
    });
    const loaded: unknown[] = [];
    let failed = 0;
    node.on('loaded', (_target: unknown, payload: unknown) => {
      loaded.push(payload);
    });
    node.on('failed', () => {
      failed++;
      // The app moves on at once (a recycled tile, an Image's onError).
      node.src = imageFixtures.pixel;
    });
    node.src = `${imageFixtures.missing}?canvas-listener`;
    await until(() => failed === 1, 'the final failure');
    await until(() => loaded.length === 1, 'the new src loading');
    for (let i = 0; i < 10; i++) await frame();
    expect(node.src).toBe(imageFixtures.pixel);
    expect(centre(), 'the new src, not the fallback').toEqual(BLUE);
  } finally {
    renderer.destroy();
    target.remove();
  }
});
