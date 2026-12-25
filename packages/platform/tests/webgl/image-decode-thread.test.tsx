/**
 * No image decodes on the UI thread where createImageBitmap exists: a
 * decode that waits a long time for the platform's decoder is not timed out
 * and decoded again through an `<img>` (whose decode would run inside the
 * upload, on the main thread), and a decode that fails fails the image
 * ('decode') without an `<img>` attempt. GatedPlatform decodes on the main
 * thread's createImageBitmap (no worker), which a test can hold.
 *
 *   pnpm test:webgl:chromium -- tests/webgl/image-decode-thread.test.tsx
 */
import { expect, test, vi } from 'vitest';
import { RendererMain } from '@solid-multiplatform/renderer';
import { GatedPlatform, imageFixtures } from './image-fixtures';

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

test('a slow decode waits for createImageBitmap; a failed one fails; neither uses an <img>', async () => {
  const target = document.body.appendChild(document.createElement('div'));
  const renderer = new RendererMain(
    {
      appWidth: 100,
      appHeight: 100,
      deviceLogicalPixelRatio: 1,
      devicePhysicalPixelRatio: 1,
      platform: GatedPlatform,
    },
    target,
  );
  const platform = renderer.platform as GatedPlatform;
  try {
    const node = renderer.createNode({
      w: 100,
      h: 100,
      color: 0xffffffff,
      parent: renderer.root,
    });
    const loaded: unknown[] = [];
    const failed: { error: { reason?: string } }[] = [];
    node.on('loaded', (_node: unknown, payload: unknown) =>
      loaded.push(payload),
    );
    node.on('failed', (_node: unknown, payload: unknown) =>
      failed.push(payload as { error: { reason?: string } }),
    );
    // The startup probes decode first; the loader is ready once an image
    // has loaded.
    node.src = imageFixtures.pixel;
    await until(() => loaded.length === 1, 'the first image');
    const createImage = vi.spyOn(platform, 'createImage');

    platform.holdDecodes();
    node.src = imageFixtures.wide;
    await until(() => platform.decodes > 0, 'the decode request');
    // Longer than the 2 s deadline the decode used to have.
    await sleep(3000);
    expect(createImage).not.toHaveBeenCalled();
    expect(loaded).toHaveLength(1);
    expect(failed).toHaveLength(0);
    platform.releaseDecodes();
    await until(() => loaded.length === 2, 'the held decode');
    expect(loaded[1]).toEqual({
      type: 'texture',
      dimensions: { w: 64, h: 32 },
    });
    expect(createImage).not.toHaveBeenCalled();

    // Bytes createImageBitmap rejects: the image fails, nothing else decodes it.
    node.src = imageFixtures.corrupt;
    await until(() => failed.length === 1, 'the corrupt image failing');
    expect(failed[0]!.error.reason).toBe('decode');
    expect(createImage).not.toHaveBeenCalled();
  } finally {
    renderer.destroy();
    target.remove();
  }
});
