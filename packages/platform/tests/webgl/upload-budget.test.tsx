/**
 * The WebGL upload budget while the scene moves without a renderer
 * animation (a finger drag writes positions): such a frame is busy, and
 * uploads at most `busyUploadPixels` (its first upload up to twice that)
 * however many decoded images wait; once nothing moves, the rest go up
 * within the idle time. Images decoded and not yet uploaded count in
 * `memoryInfo().decodedBytes`.
 *
 *   pnpm test:webgl:chromium -- tests/webgl/upload-budget.test.tsx
 */
import { expect, test } from 'vitest';
import { RendererMain, type INode } from '@solid-multiplatform/renderer';
import { GatedPlatform, imageFixtures, posterFixture } from './image-fixtures';

const BUSY_UPLOAD_PIXELS = 262144;
const POSTERS = 40;
/** A poster's decoded bytes (256 x 384 RGBA). */
const POSTER_BYTES = 256 * 384 * 4;

const frame = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => setTimeout(resolve, 0)),
  );

async function until(done: () => boolean, what: string): Promise<void> {
  const started = performance.now();
  while (!done()) {
    if (performance.now() - started > 10000)
      throw new Error(`${what} did not happen in 10 s`);
    await frame();
  }
}

/**
 * Pixels each texImage2D of an image source uploads, summed until `take()`
 * (the 9-argument form with no pixels allocates an atlas page: not counted).
 */
function spyUploads() {
  let pixels = 0;
  const restores: (() => void)[] = [];
  for (const proto of [
    WebGLRenderingContext.prototype,
    WebGL2RenderingContext.prototype,
  ]) {
    const original = proto.texImage2D;
    proto.texImage2D = function (this: WebGLRenderingContext, ...args: any[]) {
      if (args.length === 6) {
        const source = args[5] as { width: number; height: number };
        pixels += source.width * source.height;
      } else if (args[8] != null) {
        pixels += (args[3] as number) * (args[4] as number);
      }
      return (original as (...a: unknown[]) => void).apply(this, args);
    } as typeof original;
    restores.push(() => {
      proto.texImage2D = original;
    });
  }
  return {
    take() {
      const taken = pixels;
      pixels = 0;
      return taken;
    },
    restore() {
      for (const restore of restores) restore();
    },
  };
}

test('a frame that moves uploads within the pixel budget; the rest go up within 10 frames once it stops', async () => {
  const target = document.body.appendChild(document.createElement('div'));
  const spy = spyUploads();
  const renderer = new RendererMain(
    {
      appWidth: 800,
      appHeight: 600,
      deviceLogicalPixelRatio: 1,
      devicePhysicalPixelRatio: 1,
      platform: GatedPlatform,
      // Every poster requested at once, so that every decode can be held.
      imageDecodeConcurrency: 0,
    },
    target,
  );
  const platform = renderer.platform as GatedPlatform;
  let stopDriver = false;
  try {
    // The node a finger drags: its x is written in every frame.
    const dragged = renderer.createNode({
      x: 0,
      y: 0,
      w: 50,
      h: 50,
      color: 0xffffffff,
      parent: renderer.root,
    });
    await frame();
    const urls = Array.from({ length: POSTERS }, (_, i) => posterFixture(i));
    for (const url of urls) platform.hold(url);
    let loaded = 0;
    const posters: INode[] = urls.map((src, i) => {
      const node = renderer.createNode({
        x: 60 + (i % 10) * 70,
        y: 60 + Math.floor(i / 10) * 100,
        w: 64,
        h: 96,
        color: 0xffffffff,
        src,
        // Decoded whole (a box decode would be 67 x 101): the budget is
        // measured in posters of 256 x 384.
        textureOptions: { decodeSize: 'source' },
        parent: renderer.root,
      });
      node.on('loaded', () => loaded++);
      return node;
    });
    await until(
      () => urls.every((url) => platform.fetched(url) > 0),
      'the requests',
    );
    // The responses arrive, and their decodes wait (the startup probes
    // decoded before the first request).
    platform.holdDecodes();
    for (const url of urls) platform.release(url);
    await until(() => platform.decodes === POSTERS, 'the decode requests');

    // Each renderer frame: what it uploaded, whether it moved, and the
    // decoded backlog. A frame's uploads run after its frameTick, so the
    // sample taken at the next tick is that frame's.
    let dragging = true;
    let x = 0;
    const frames: { pixels: number; dragging: boolean }[] = [];
    const backlog: number[] = [];
    let current = { dragging: true };
    renderer.on('frameTick', () => {
      frames.push({ pixels: spy.take(), dragging: current.dragging });
      current = { dragging };
      backlog.push(renderer.memoryInfo().decodedBytes);
      // Written before the walk: this frame moves.
      if (dragging) dragged.x = ++x % 100;
    });
    // And frames keep coming while the finger is down.
    const drive = () => {
      if (stopDriver) return;
      if (dragging) dragged.x = ++x % 100;
      requestAnimationFrame(drive);
    };
    requestAnimationFrame(drive);
    spy.take();

    // Every decode goes on at once, while the scene moves.
    await frame();
    platform.releaseDecodes();
    // Drag until every poster has arrived (uploaded, or decoded and
    // waiting), and five frames more: forty land faster than busy frames
    // upload them, two a frame, so a backlog builds while the scene moves.
    const arrived = () =>
      loaded + renderer.memoryInfo().decodedBytes / POSTER_BYTES;
    await until(() => arrived() === POSTERS, 'every poster arriving');
    const allArrived = frames.length;
    await until(() => frames.length >= allArrived + 5, 'five more frames');
    dragging = false;
    const stoppedAt = frames.length;
    const waitingAtStop = POSTERS - loaded;
    await until(() => loaded === POSTERS, 'every poster uploading');
    const idleFrames = frames.length - stoppedAt;
    await frame();
    stopDriver = true;

    const dragFrames = frames.filter((f) => f.dragging);
    const pixels = dragFrames.map((f) => f.pixels);
    const worst = Math.max(...pixels);
    expect(
      worst,
      `pixels uploaded in one moving frame (${pixels.join(' ')})`,
    ).toBeLessThanOrEqual(2 * BUSY_UPLOAD_PIXELS);
    // The busy budget took two posters a frame while they waited.
    expect(
      pixels.filter((p) => p === 2 * 256 * 384).length,
      `frames uploading two posters (${pixels.join(' ')})`,
    ).toBeGreaterThan(2);
    expect(waitingAtStop, 'posters left for the idle frames').toBeGreaterThan(
      0,
    );
    expect(
      idleFrames,
      'frames after the drag until all uploaded',
    ).toBeLessThanOrEqual(10);
    expect(Math.max(...backlog), 'decoded bytes mid-stream').toBeGreaterThan(0);
    expect(renderer.memoryInfo().decodedBytes).toBe(0);
    expect(posters).toHaveLength(POSTERS);
  } finally {
    stopDriver = true;
    spy.restore();
    renderer.destroy();
    target.remove();
  }
});

test('loads the decoded backlog held back start once it drains without an upload (nobody wants the image any more)', async () => {
  const target = document.body.appendChild(document.createElement('div'));
  const renderer = new RendererMain(
    {
      appWidth: 100,
      appHeight: 100,
      deviceLogicalPixelRatio: 1,
      devicePhysicalPixelRatio: 1,
      platform: GatedPlatform,
      // Any decoded image waiting for upload holds new loads back.
      textureMemory: { decodedBacklogBytes: 1 },
    },
    target,
  );
  try {
    // The startup probes run first: the loader is ready once one image has
    // loaded.
    const first = renderer.createNode({
      w: 10,
      h: 10,
      color: 0xffffffff,
      src: imageFixtures.pixel,
      parent: renderer.root,
    });
    let firstLoaded = false;
    first.on('loaded', () => (firstLoaded = true));
    await until(() => firstLoaded, 'the first image');

    const poster = renderer.createNode({
      w: 64,
      h: 96,
      color: 0xffffffff,
      src: posterFixture(500),
      parent: renderer.root,
    });
    let next: INode | null = null;
    let nextLoaded = false;
    // The frame the poster's decode lands in, before its upload: the
    // poster goes (its image is dropped, not uploaded) and another image
    // is asked for, which the full backlog holds back.
    const onTick = () => {
      if (next !== null || renderer.memoryInfo().decodedBytes === 0) return;
      poster.destroy();
      next = renderer.createNode({
        x: 20,
        w: 64,
        h: 32,
        color: 0xffffffff,
        src: imageFixtures.wide,
        parent: renderer.root,
      });
      next.on('loaded', () => (nextLoaded = true));
    };
    renderer.on('frameTick', onTick);
    await until(() => next !== null, 'the poster decoded');
    renderer.off('frameTick', onTick);
    // Nothing else asks for a frame: the drop itself must let it load.
    await until(() => nextLoaded, 'the image after the dropped one');
    expect(renderer.memoryInfo().decodedBytes).toBe(0);
  } finally {
    renderer.destroy();
    target.remove();
  }
});
