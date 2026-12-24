/**
 * What a WebGL node draws and reports while its image changes (the image
 * rules of the scene contract: R3 reset on a src change, keepPrevious, R4
 * loaded once per assignment, R5 failed once): pixels read from the canvas,
 * with image requests held by the test (GatedPlatform).
 *
 *   pnpm test:webgl:chromium -- tests/webgl/image-semantics.test.tsx
 */
import { expect, test } from 'vitest';
import { RendererMain, type INode } from '@solid-multiplatform/renderer';
import { GatedPlatform, imageFixtures } from './image-fixtures';

// The drawing buffer is cleared once a frame is shown: keep it, so that a
// pixel can be read after the scene has drawn.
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

/** Image A: 64 x 32 red. Image B: 1 x 1 blue. */
const A = imageFixtures.wide;
const B = imageFixtures.pixel;
const RED = [255, 0, 0, 255];
const BLUE = [0, 0, 255, 255];
const GREEN = [0, 255, 0, 255];
/** The clear colour (opaque black). */
const CLEAR = [0, 0, 0, 255];

/**
 * One animation frame, then a macrotask. The renderer's frame for a write
 * made before this call was requested first, so it has drawn by then.
 */
const frame = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => setTimeout(resolve, 0)),
  );
const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

async function until(done: () => boolean, what: string): Promise<void> {
  const started = performance.now();
  while (!done()) {
    if (performance.now() - started > 5000)
      throw new Error(`${what} did not happen in 5 s`);
    await frame();
  }
}

/** A 100 x 100 scene on a GatedPlatform, and a pixel reader. */
function scene() {
  const target = document.body.appendChild(document.createElement('div'));
  const renderer = new RendererMain(
    {
      appWidth: 100,
      appHeight: 100,
      deviceLogicalPixelRatio: 1,
      devicePhysicalPixelRatio: 1,
      clearColor: 0x000000ff,
      platform: GatedPlatform,
    },
    target,
  );
  const platform = renderer.platform as GatedPlatform;
  const canvas = target.querySelector('canvas')!;
  const gl = (canvas.getContext('webgl2') ??
    canvas.getContext('webgl')) as WebGLRenderingContext;
  const centre = () => {
    const out = new Uint8Array(4);
    gl.readPixels(50, canvas.height - 51, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
    return Array.from(out);
  };
  const node = (props: Record<string, unknown> = {}): INode =>
    renderer.createNode({
      x: 0,
      y: 0,
      w: 100,
      h: 100,
      color: 0xffffffff,
      parent: renderer.root,
      ...props,
    });
  const done = () => {
    renderer.destroy();
    target.remove();
  };
  return { renderer, platform, centre, node, done };
}

/** Counts a node's events of `name`. */
function count(node: INode, name: 'loaded' | 'failed' | 'freed') {
  const heard = { n: 0, payloads: [] as unknown[] };
  node.on(name, (_target: unknown, payload: unknown) => {
    heard.n++;
    heard.payloads.push(payload);
  });
  return heard;
}

test('a src change draws the placeholder colour from the frame of the write', async () => {
  const { platform, centre, node, done } = scene();
  try {
    const view = node({ placeholderColor: 0x00ff00ff });
    const loaded = count(view, 'loaded');
    view.src = A;
    await until(() => loaded.n === 1, 'A loading');
    await frame();
    expect(centre()).toEqual(RED);
    platform.hold(B);
    view.src = B;
    await frame();
    expect(centre(), 'the first frame after the write').toEqual(GREEN);
    await frame();
    expect(centre(), 'while B loads').toEqual(GREEN);
    platform.release(B);
    await until(() => loaded.n === 2, 'B loading');
    await frame();
    expect(centre()).toEqual(BLUE);
  } finally {
    done();
  }
});

test('a src change without a placeholder draws nothing, never the old image', async () => {
  const { platform, centre, node, done } = scene();
  try {
    const view = node();
    const loaded = count(view, 'loaded');
    view.src = A;
    await until(() => loaded.n === 1, 'A loading');
    await frame();
    expect(centre()).toEqual(RED);
    platform.hold(B);
    view.src = B;
    for (let i = 0; i < 3; i++) {
      await frame();
      expect(centre(), `frame ${i + 1} after the write`).toEqual(CLEAR);
    }
    platform.release(B);
    await until(() => loaded.n === 2, 'B loading');
    await frame();
    expect(centre()).toEqual(BLUE);
  } finally {
    done();
  }
});

test('keepPrevious draws the old image until the new one is ready', async () => {
  const { platform, centre, node, done } = scene();
  try {
    const view = node({
      placeholderColor: 0x00ff00ff,
      textureOptions: { keepPrevious: true },
    });
    const loaded = count(view, 'loaded');
    view.src = A;
    await until(() => loaded.n === 1, 'A loading');
    platform.hold(B);
    view.src = B;
    for (let i = 0; i < 3; i++) {
      await frame();
      expect(centre(), `frame ${i + 1} after the write`).toEqual(RED);
    }
    platform.release(B);
    await until(() => loaded.n === 2, 'B loading');
    await frame();
    expect(centre()).toEqual(BLUE);
  } finally {
    done();
  }
});

test('back to a resident image: drawn in the frame of the write, loaded once more', async () => {
  const { platform, centre, node, done } = scene();
  try {
    const view = node({ placeholderColor: 0x00ff00ff });
    const loaded = count(view, 'loaded');
    view.src = A;
    await until(() => loaded.n === 1, 'A loading');
    platform.hold(B);
    view.src = B;
    await frame();
    expect(centre()).toEqual(GREEN);
    view.src = A;
    await frame();
    expect(centre(), 'the first frame after the write').toEqual(RED);
    for (let i = 0; i < 5; i++) await frame();
    expect(loaded.n, 'loaded events: A, then A again').toBe(2);
    expect(platform.fetched(A), 'requests for A').toBe(1);
  } finally {
    done();
  }
});

test('an image evicted while away and loaded again does not report again', async () => {
  const { renderer, platform, centre, node, done } = scene();
  try {
    const view = node();
    const loaded = count(view, 'loaded');
    const freed = count(view, 'freed');
    view.src = A;
    await until(() => loaded.n === 1, 'A loading');
    view.x = 100000;
    await frame();
    // Past the grace period, a full cleanup frees what nobody wants.
    await sleep(2100);
    renderer.cleanup(true);
    expect(freed.n, 'freed events').toBe(1);
    view.x = 0;
    await until(() => platform.fetched(A) === 2, 'A requested again');
    await until(() => {
      return centre().join() === RED.join();
    }, 'A drawn again');
    for (let i = 0; i < 5; i++) await frame();
    expect(loaded.n, 'loaded events').toBe(1);
  } finally {
    done();
  }
});

test('a colour texture reports no loaded', async () => {
  const { renderer, centre, node, done } = scene();
  try {
    const view = node();
    const loaded = count(view, 'loaded');
    view.texture = renderer.createTexture('ColorTexture', {
      color: 0xff00ff00,
    });
    await until(() => centre().join() === GREEN.join(), 'the colour drawn');
    for (let i = 0; i < 3; i++) await frame();
    expect(loaded.n).toBe(0);
  } finally {
    done();
  }
});

test('a texture handle hears failed once, when final', async () => {
  const { renderer, node, done } = scene();
  try {
    const texture = renderer.createTexture('ImageTexture', {
      src: imageFixtures.missing,
    });
    const failures: unknown[] = [];
    texture.on('failed', (_target: unknown, error: unknown) => {
      failures.push(error);
    });
    const view = node();
    const failed = count(view, 'failed');
    view.texture = texture;
    await until(() => failed.n === 1, 'the node failing');
    for (let i = 0; i < 10; i++) await frame();
    expect(failures.length, 'failed events on the handle').toBe(1);
    expect(failed.n, 'failed events on the node').toBe(1);
    const error = failures[0] as { reason?: string; status?: number };
    expect(error).toBeInstanceOf(Error);
    expect(error.reason).toBe('http');
    expect(error.status).toBe(404);
  } finally {
    done();
  }
});
