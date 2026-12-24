/**
 * What a WebGL node draws and reports while its image changes (the image
 * rules of the scene contract: R3 reset on a src change, keepPrevious, R4
 * loaded once per assignment, R5 failed once, R7 fit), and what the web
 * platform's fetch rejects with: pixels read from the canvas, with image
 * requests held by the test (GatedPlatform).
 *
 *   pnpm test:webgl:chromium -- tests/webgl/image-semantics.test.tsx
 */
import { expect, test } from 'vitest';
import { RendererMain, type INode } from '@solid-multiplatform/renderer';
import { WebPlatform } from '@solid-multiplatform/renderer/platform';
import { GatedPlatform, halvesFixture, imageFixtures } from './image-fixtures';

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
  /** The pixel at (x, y) from the top left, in scene units (ratio 1). */
  const pixel = (x: number, y: number) => {
    const out = new Uint8Array(4);
    gl.readPixels(
      x,
      canvas.height - 1 - y,
      1,
      1,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      out,
    );
    return Array.from(out);
  };
  const centre = () => pixel(50, 50);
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
  return { renderer, platform, centre, pixel, node, done };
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

// Races, failures and fits the rules must survive.

test('a src replaced while it loads never reports, and its late arrival draws nothing', async () => {
  const { platform, centre, node, done } = scene();
  try {
    const view = node();
    const loaded = count(view, 'loaded');
    platform.hold(A);
    view.src = A;
    await until(() => platform.fetched(A) === 1, 'A requested');
    view.src = B;
    await until(() => loaded.n === 1, 'B loading');
    platform.release(A);
    for (let i = 0; i < 10; i++) {
      await frame();
      expect(centre(), `frame ${i + 1} after A arrived`).toEqual(BLUE);
    }
    expect(loaded.n).toBe(1);
    expect(loaded.payloads[0]).toEqual({
      type: 'texture',
      dimensions: { w: 1, h: 1 },
    });
  } finally {
    done();
  }
});

test('back to a src still in flight: one request, one loaded', async () => {
  const { platform, node, done } = scene();
  try {
    const view = node();
    const loaded = count(view, 'loaded');
    platform.hold(A);
    platform.hold(B);
    view.src = A;
    await until(() => platform.fetched(A) === 1, 'A requested');
    view.src = B;
    await until(() => platform.fetched(B) === 1, 'B requested');
    view.src = A;
    await frame();
    platform.release(A);
    await until(() => loaded.n === 1, 'A loading');
    platform.release(B);
    for (let i = 0; i < 10; i++) await frame();
    expect(loaded.n).toBe(1);
    expect(loaded.payloads[0]).toEqual({
      type: 'texture',
      dimensions: { w: 64, h: 32 },
    });
    expect(platform.fetched(A)).toBe(1);
  } finally {
    done();
  }
});

test('keepPrevious and a failing new src: the old image goes at the failure', async () => {
  const { platform, centre, node, done } = scene();
  try {
    const view = node({
      placeholderColor: 0x00ff00ff,
      textureOptions: { keepPrevious: true },
    });
    const loaded = count(view, 'loaded');
    const failed = count(view, 'failed');
    view.src = A;
    await until(() => loaded.n === 1, 'A loading');
    await frame();
    platform.hold(imageFixtures.missing);
    view.src = imageFixtures.missing;
    for (let i = 0; i < 3; i++) {
      await frame();
      expect(centre()).toEqual(RED);
    }
    platform.release(imageFixtures.missing);
    await until(() => failed.n === 1, 'the failure');
    await frame();
    expect(centre()).toEqual(GREEN);
    for (let i = 0; i < 10; i++) await frame();
    expect(failed.n).toBe(1);
    expect(loaded.n).toBe(1);
  } finally {
    done();
  }
});

test('main-thread path: corrupt bytes fail once with reason decode', async () => {
  const { node, done } = scene();
  try {
    const view = node();
    const failed = count(view, 'failed');
    view.src = imageFixtures.corrupt;
    await until(() => failed.n === 1, 'the failure');
    for (let i = 0; i < 20; i++) await frame();
    expect(failed.n).toBe(1);
    const error = (failed.payloads[0] as { error: { reason: string } }).error;
    expect(error.reason).toBe('decode');
  } finally {
    done();
  }
});

test('main-thread path: a refused connection fails with reason network', async () => {
  const { node, done } = scene();
  try {
    const view = node();
    const failed = count(view, 'failed');
    view.src = 'http://127.0.0.1:1/nothing.png';
    await until(() => failed.n === 1, 'the failure');
    const error = (failed.payloads[0] as { error: { reason: string } }).error;
    expect(error.reason).toBe('network');
  } finally {
    done();
  }
});

test('src null on a node far away drops what it holds, then a new src loads', async () => {
  const { renderer, node, done } = scene();
  try {
    const view = node();
    const loaded = count(view, 'loaded');
    view.src = A;
    await until(() => loaded.n === 1, 'A loading');
    view.x = 100000;
    await frame();
    view.src = null;
    view.src = B;
    view.x = 0;
    await until(() => loaded.n === 2, 'B loading');
    expect(loaded.payloads[1]).toEqual({
      type: 'texture',
      dimensions: { w: 1, h: 1 },
    });
    expect(renderer.memoryInfo?.().pending ?? 0).toBe(0);
  } finally {
    done();
  }
});

test('two nodes share an image: each hears loaded once', async () => {
  const { node, done } = scene();
  try {
    const a = node();
    const b = node();
    const la = count(a, 'loaded');
    const lb = count(b, 'loaded');
    a.src = A;
    b.src = A;
    await until(() => la.n === 1 && lb.n === 1, 'both loading');
    for (let i = 0; i < 5; i++) await frame();
    b.src = B;
    // Back in the same task: no assignment the node ever resolved.
    b.src = A;
    for (let i = 0; i < 5; i++) await frame();
    expect(la.n).toBe(1);
    expect(lb.n).toBe(1);
  } finally {
    done();
  }
});

test('fit: none stretches, cover crops around clipX, contain fits centred (R7)', async () => {
  const { pixel, node, done } = scene();
  try {
    const check = async (
      textureOptions: Record<string, unknown> | null,
      expected: [number, number, number[]][],
    ) => {
      const view = node(textureOptions === null ? {} : { textureOptions });
      const loaded = count(view, 'loaded');
      view.src = halvesFixture;
      await until(() => loaded.n === 1, 'the halves loading');
      await frame();
      for (const [x, y, colour] of expected)
        expect(
          pixel(x, y),
          `${JSON.stringify(textureOptions)} at ${x},${y}`,
        ).toEqual(colour);
      view.destroy();
    };
    // Stretched over the box: the left half red, the right half blue.
    await check(null, [
      [10, 5, RED],
      [40, 50, RED],
      [60, 50, BLUE],
      [90, 95, BLUE],
    ]);
    // Cover: a 32 px wide slice of the 64 x 32 source fills the box.
    await check({ resizeMode: { type: 'cover', clipX: 0 } }, [
      [5, 50, RED],
      [95, 50, RED],
    ]);
    await check({ resizeMode: { type: 'cover', clipX: 1 } }, [
      [5, 50, BLUE],
      [95, 50, BLUE],
    ]);
    await check({ resizeMode: { type: 'cover' } }, [
      [5, 50, RED],
      [45, 50, RED],
      [55, 50, BLUE],
      [95, 50, BLUE],
    ]);
    // Contain: 100 x 50, centred: clear above and below.
    await check({ resizeMode: { type: 'contain' } }, [
      [50, 10, CLEAR],
      [25, 50, RED],
      [75, 50, BLUE],
      [50, 90, CLEAR],
    ]);
  } finally {
    done();
  }
});

test('an unparseable URL fails with the same reason on the worker and main-thread paths', async () => {
  const reasons: string[] = [];
  for (const platform of [undefined, GatedPlatform]) {
    const target = document.body.appendChild(document.createElement('div'));
    const renderer = new RendererMain(
      { appWidth: 100, appHeight: 100, ...(platform ? { platform } : {}) },
      target,
    );
    try {
      const view = renderer.createNode({
        w: 100,
        h: 100,
        color: 0xffffffff,
        parent: renderer.root,
      });
      const failed = count(view, 'failed');
      view.src = 'http://[bad/x.png';
      await until(() => failed.n === 1, 'the failure');
      reasons.push(
        (failed.payloads[0] as { error: { reason: string } }).error.reason,
      );
    } finally {
      renderer.destroy();
      target.remove();
    }
  }
  expect(reasons).toEqual(['unsupported', 'unsupported']);
});

test('WebPlatform.fetch: classified rejections and the LoadSignal', async () => {
  const platform = new WebPlatform();
  const reason = (p: Promise<unknown>) =>
    p.then(
      () => 'resolved',
      (e: { reason?: string; status?: number; name?: string }) =>
        `${e.name}:${e.reason}:${e.status ?? ''}`,
    );
  expect(await platform.fetch(A, 'blob')).toBeInstanceOf(Blob);
  expect(await reason(platform.fetch(imageFixtures.missing, 'blob'))).toBe(
    'Error:http:404',
  );
  expect(await reason(platform.fetch('http://127.0.0.1:1/x.png', 'blob'))).toBe(
    'Error:network:',
  );
  // Aborted before the request: nothing is requested.
  const before = { aborted: true, onabort: null as (() => void) | null };
  expect(await reason(platform.fetch(A, 'blob', { signal: before }))).toBe(
    'AbortError:network:',
  );
  // Aborted in flight: the platform set onabort, the renderer calls it.
  const during = { aborted: false, onabort: null as (() => void) | null };
  const pending = platform.fetch(A, 'blob', { signal: during });
  expect(typeof during.onabort).toBe('function');
  during.onabort!();
  expect(await reason(pending)).toBe('AbortError:network:');
});
