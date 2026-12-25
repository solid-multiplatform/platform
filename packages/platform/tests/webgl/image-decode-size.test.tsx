/**
 * Decode at display size on WebGL (scene contract R9 to R11): an image is
 * decoded at the 1.25 bucket that covers its node's box in device pixels,
 * reports its source size all the same, upgrades in place when a node
 * grows, never exceeds MAX_TEXTURE_SIZE, gets mipmaps on WebGL2 only when
 * decoded at its source for a smaller box, and an SVG rasterizes at the
 * live pixel ratio.
 *
 *   pnpm test:webgl:chromium -- tests/webgl/image-decode-size.test.tsx
 */
import { expect, test } from 'vitest';
import { RendererMain, type INode } from '@solid-multiplatform/renderer';
import { WebPlatform } from '@solid-multiplatform/renderer/platform';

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

const fixture = (name: string) =>
  new URL(`./fixtures/images/${name}`, import.meta.url).href;
/** 1000 x 1500 JPEG, solid teal (0, 160, 160). */
const POSTER = fixture('poster-1000x1500.jpg');
/** 9000 x 100 PNG, solid green (0, 200, 0). */
const WIDE = fixture('wide-9000x100.png');
/** 300 x 200 stored, EXIF orientation 6 (shown 200 x 300). */
const ROTATED = fixture('orientation6-300x200.jpg');
/** 200 x 200 PNG: red, green / blue, yellow quarters. */
const SHEET = fixture('sheet-2x2.png');

const svg = (fill: string) =>
  'data:image/svg+xml,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><rect width="48" height="48" fill="${fill}"/></svg>`,
  );

const MB = 1e6;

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

function count(node: INode, name: 'loaded' | 'failed') {
  const heard = { n: 0, payloads: [] as unknown[] };
  node.on(name, (_target: unknown, payload: unknown) => {
    heard.n++;
    heard.payloads.push(payload);
  });
  return heard;
}

interface Store {
  cache: Map<string, number>;
  w: Float64Array | Uint32Array;
  h: Float64Array | Uint32Array;
  srcW: Float64Array;
  srcH: Float64Array;
  upgrade: Uint8Array;
  decodeToSize: boolean;
  maxTextureSize: number;
}

function scene(
  settings: Partial<ConstructorParameters<typeof RendererMain>[0]> = {},
) {
  const target = document.body.appendChild(document.createElement('div'));
  const renderer = new RendererMain(
    {
      appWidth: 500,
      appHeight: 700,
      deviceLogicalPixelRatio: 1,
      devicePhysicalPixelRatio: 1,
      clearColor: 0x00000000,
      ...settings,
    },
    target,
  );
  const canvas = target.querySelector('canvas')!;
  const gl = (canvas.getContext('webgl2') ??
    canvas.getContext('webgl')) as WebGLRenderingContext;
  const store = (renderer as unknown as { textures: Store }).textures;
  /** The pixel at (x, y), device pixels from the top left. */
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
  /** The record an image `src` loads into. */
  const record = (src: string) => {
    const rec = store.cache.get(`ImageTexture,${src},true`);
    if (rec === undefined) throw new Error(`no record for ${src}`);
    return rec;
  };
  const size = (rec: number) => ({
    w: store.w[rec]!,
    h: store.h[rec]!,
    srcW: store.srcW[rec]!,
    srcH: store.srcH[rec]!,
  });
  const node = (props: Record<string, unknown>) =>
    renderer.createNode({
      x: 0,
      y: 0,
      color: 0xffffffff,
      parent: renderer.root,
      ...props,
    });
  const done = () => {
    renderer.destroy();
    target.remove();
  };
  return { renderer, gl, store, pixel, record, size, node, done };
}

/** Within `d` of `rgb` on each channel, and opaque. */
const near = (px: number[], rgb: number[], d = 24) =>
  px[3] === 255 && rgb.every((c, i) => Math.abs(px[i]! - c) <= d);
const TEAL = [0, 160, 160];

test('(a, b) a poster decodes at its box, reports its source size, and grows in place without a blank frame', async () => {
  const { renderer, pixel, record, size, node, done } = scene();
  try {
    await frame();
    const empty = renderer.memoryInfo().memUsed;
    const poster = node({ w: 200, h: 300, src: POSTER });
    const loaded = count(poster, 'loaded');
    await until(() => loaded.n === 1, 'the poster loading');
    await frame();
    expect(renderer.capabilities.images?.decodeToSize).toBe(true);
    expect(loaded.payloads[0]).toEqual({
      type: 'texture',
      dimensions: { w: 1000, h: 1500 },
    });
    const rec = record(POSTER);
    // Cover 200 x 300 of 1000 x 1500: 0.2, up to 1.25^-7.
    expect(size(rec)).toEqual({ w: 210, h: 315, srcW: 1000, srcH: 1500 });
    const used = renderer.memoryInfo().memUsed - empty;
    // At its source it would take 6 MB.
    expect(used, `memUsed over the empty scene: ${used} bytes`).toBeLessThan(
      0.5 * MB,
    );
    expect(near(pixel(100, 150), TEAL), `${pixel(100, 150)}`).toBe(true);

    // (b) Twice the size: the record upgrades to 410 x 614 (1.25^-4) and
    // the node draws its old texture every frame meanwhile.
    poster.w = 400;
    poster.h = 600;
    const seen: number[][] = [];
    let after = 0;
    while (after < 3) {
      await frame();
      seen.push(pixel(100, 150));
      if (size(rec).w !== 210) after++;
      if (seen.length > 600) throw new Error('no upgrade in 600 frames');
    }
    expect(
      seen.filter((px) => !near(px, TEAL)),
      `frames across the upgrade: ${seen.length}`,
    ).toEqual([]);
    expect(size(rec)).toEqual({ w: 410, h: 614, srcW: 1000, srcH: 1500 });
    const grown = renderer.memoryInfo().memUsed - empty;
    expect(grown, `memUsed ${used} -> ${grown}`).toBeGreaterThan(used);
    expect(grown).toBeLessThan(1.5 * MB);
    expect(loaded.n, 'no second loaded').toBe(1);

    // Smaller again: never a downgrade.
    poster.w = 100;
    poster.h = 150;
    for (let i = 0; i < 5; i++) await frame();
    expect(size(rec).w).toBe(410);
  } finally {
    done();
  }
});

test('(c) an autosize co-owner gets the source size, and the record its source decode (R9)', async () => {
  const { record, size, node, done } = scene();
  try {
    const box = node({ w: 200, h: 300, src: POSTER });
    const boxLoaded = count(box, 'loaded');
    await until(() => boxLoaded.n === 1, 'the box node loading');
    const rec = record(POSTER);
    expect(size(rec).w).toBe(210);
    const auto = node({ x: 250, autosize: true, src: POSTER });
    const loaded = count(auto, 'loaded');
    await until(() => loaded.n === 1, 'the autosize node loading');
    await frame();
    expect([auto.w, auto.h]).toEqual([1000, 1500]);
    await until(() => size(rec).w === 1000, 'the source decode');
    expect(size(rec)).toEqual({ w: 1000, h: 1500, srcW: 1000, srcH: 1500 });
    expect([auto.w, auto.h]).toEqual([1000, 1500]);
  } finally {
    done();
  }
});

test('(d) a 9000 x 100 image is decoded within MAX_TEXTURE_SIZE 4096, and draws', async () => {
  const restores: (() => void)[] = [];
  for (const proto of [
    WebGLRenderingContext.prototype,
    WebGL2RenderingContext.prototype,
  ]) {
    const original = proto.getParameter;
    proto.getParameter = function (this: WebGLRenderingContext, p: number) {
      return p === 0x0d33 ? 4096 : original.call(this, p);
    } as typeof original;
    restores.push(() => (proto.getParameter = original));
  }
  let ctx: ReturnType<typeof scene> | null = null;
  try {
    ctx = scene();
    const { store, pixel, record, size, node } = ctx;
    expect(store.maxTextureSize).toBe(4096);
    const wide = node({
      w: 450,
      h: 5,
      src: WIDE,
      textureOptions: { decodeSize: 'source' },
    });
    const loaded = count(wide, 'loaded');
    const failed = count(wide, 'failed');
    await until(() => loaded.n + failed.n > 0, 'the wide image');
    expect(failed.payloads).toEqual([]);
    expect(loaded.payloads[0]).toEqual({
      type: 'texture',
      dimensions: { w: 9000, h: 100 },
    });
    expect(size(record(WIDE))).toEqual({
      w: 4096,
      h: 46,
      srcW: 9000,
      srcH: 100,
    });
    await frame();
    expect(near(pixel(225, 2), [0, 200, 0]), `${pixel(225, 2)}`).toBe(true);
  } finally {
    ctx?.done();
    for (const restore of restores) restore();
  }
});

test('(e) on WebGL2 a source decode drawn at under half its size gets mipmaps; a box decode does not', async () => {
  const { renderer, gl, record, size, node, done } = scene();
  try {
    const backend = (
      renderer as unknown as {
        backend: { canMipmap: boolean; textures: WebGLTexture[] };
      }
    ).backend;
    if (!(gl instanceof WebGL2RenderingContext)) {
      // WebGL1: no mipmaps for images of any size.
      expect(backend.canMipmap).toBe(false);
      return;
    }
    expect(backend.canMipmap).toBe(true);
    const source = `${POSTER}?decode=source`;
    const box = `${POSTER}?decode=box`;
    const a = node({
      w: 100,
      h: 150,
      src: source,
      textureOptions: { decodeSize: 'source' },
    });
    const b = node({ x: 150, w: 100, h: 150, src: box });
    const loadedA = count(a, 'loaded');
    const loadedB = count(b, 'loaded');
    await until(() => loadedA.n === 1 && loadedB.n === 1, 'both posters');
    await frame();
    expect(size(record(source)).w).toBe(1000);
    expect(size(record(box)).w).toBe(107);
    const textures = backend.textures;
    const minFilter = (rec: number) => {
      gl.bindTexture(gl.TEXTURE_2D, textures[rec]!);
      return gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER);
    };
    // Read last: binding a texture here leaves the renderer's cache stale.
    expect(minFilter(record(source))).toBe(gl.LINEAR_MIPMAP_LINEAR);
    expect(minFilter(record(box))).toBe(gl.LINEAR);
  } finally {
    done();
  }
});

test('(f) an SVG rasterizes at its box times the live pixel ratio, again when it grows, and at a new ratio after resize; a bitmap follows the ratio too', async () => {
  const { renderer, record, size, node, done } = scene({
    appWidth: 200,
    appHeight: 200,
    devicePhysicalPixelRatio: 2,
    resizable: true,
  });
  try {
    const red = svg('red');
    const icon = node({ w: 48, h: 48, src: red });
    const loaded = count(icon, 'loaded');
    await until(() => loaded.n === 1, 'the SVG');
    const rec = record(red);
    expect(size(rec)).toEqual({ w: 96, h: 96, srcW: 96, srcH: 96 });
    // A poster in 40 x 60 at ratio 2: cover 80 x 120, 0.08 up to 1.25^-11.
    const poster = node({ x: 150, w: 40, h: 60, src: POSTER });
    const posterLoaded = count(poster, 'loaded');
    await until(() => posterLoaded.n === 1, 'the poster');
    const posterRec = record(POSTER);
    expect(size(posterRec)).toEqual({ w: 86, h: 129, srcW: 1000, srcH: 1500 });
    icon.w = 96;
    icon.h = 96;
    await until(() => size(rec).w === 192, 'the SVG rasterizing again');
    expect(size(rec)).toEqual({ w: 192, h: 192, srcW: 192, srcH: 192 });
    expect(loaded.n, 'no second loaded').toBe(1);

    renderer.resize(200, 200, 3);
    // The icon drawn already rasterizes again at the new ratio: 96 x 3.
    await until(() => size(rec).w === 288, 'the SVG at the new ratio');
    expect(size(rec)).toEqual({ w: 288, h: 288, srcW: 288, srcH: 288 });
    expect(loaded.n, 'no second loaded').toBe(1);
    // So does the poster, whose layout size did not change: 120 x 180 at
    // ratio 3, 0.12 up to 1.25^-9.
    await until(() => size(posterRec).w === 134, 'the poster at the new ratio');
    expect(size(posterRec)).toEqual({ w: 134, h: 201, srcW: 1000, srcH: 1500 });
    expect(posterLoaded.n, 'no second loaded').toBe(1);
    const blue = svg('blue');
    const next = node({ x: 100, w: 48, h: 48, src: blue });
    const nextLoaded = count(next, 'loaded');
    await until(() => nextLoaded.n === 1, 'the next SVG');
    expect(size(record(blue)).w).toBe(144);
    // With no node's box (a texture loaded on its own) the SVG's own size
    // times the ratio the renderer has now (renderers-web-18).
    const green = svg('green');
    const texture = renderer.createTexture('ImageTexture', { src: green });
    let ready = false;
    texture.on('loaded', () => (ready = true));
    texture.load();
    await until(() => ready, 'the loaded texture');
    expect(size(record(green)).w).toBe(144);
  } finally {
    done();
  }
});

/** WebPlatform whose createImageBitmap cannot resize: it throws when asked to. */
class NoResizePlatform extends WebPlatform {
  override resolveSettings(
    settings: Partial<ConstructorParameters<typeof RendererMain>[0]>,
  ) {
    // Every decode on the main thread, through this platform.
    return { ...settings, numImageWorkers: 0 };
  }
  override createImageBitmap(
    ...args: Parameters<WebPlatform['createImageBitmap']>
  ): Promise<ImageBitmap> {
    for (const arg of args) {
      if (typeof arg === 'object' && arg !== null && 'resizeWidth' in arg) {
        throw new TypeError('resizeWidth is not supported');
      }
    }
    return super.createImageBitmap(...args);
  }
}

test('(g) a platform that cannot resize reports decodeToSize false and loads at the source size', async () => {
  const { renderer, pixel, record, size, node, done } = scene({
    platform: NoResizePlatform,
  });
  try {
    const poster = node({ w: 200, h: 300, src: POSTER });
    const loaded = count(poster, 'loaded');
    const failed = count(poster, 'failed');
    await until(() => loaded.n + failed.n > 0, 'the poster');
    expect(failed.payloads).toEqual([]);
    expect(renderer.capabilities.images?.decodeToSize).toBe(false);
    expect(size(record(POSTER))).toEqual({
      w: 1000,
      h: 1500,
      srcW: 1000,
      srcH: 1500,
    });
    await frame();
    expect(near(pixel(100, 150), TEAL)).toBe(true);
  } finally {
    done();
  }
});

test('(h) an EXIF orientation 6 JPEG decoded at a box keeps the aspect of the source it reports (R11)', async () => {
  const { record, size, node, done } = scene();
  try {
    const photo = node({ w: 60, h: 40, src: ROTATED });
    const loaded = count(photo, 'loaded');
    await until(() => loaded.n === 1, 'the photo');
    const { w, h, srcW, srcH } = size(record(ROTATED));
    expect(loaded.payloads[0]).toEqual({
      type: 'texture',
      dimensions: { w: srcW, h: srcH },
    });
    // Decoded at its source and resized after: smaller than it.
    expect(w * h).toBeLessThan(srcW * srcH);
    expect(
      Math.abs((w * srcH) / srcW - h),
      `${w}x${h} of ${srcW}x${srcH}`,
    ).toBeLessThanOrEqual(1);
  } finally {
    done();
  }
});

test('(i) a SubTexture made after its sheet was box-decoded for another node draws its own cell', async () => {
  const { renderer, pixel, record, size, node, done } = scene();
  try {
    const thumb = node({ w: 20, h: 20, src: SHEET });
    const loaded = count(thumb, 'loaded');
    await until(() => loaded.n === 1, 'the sheet');
    const rec = record(SHEET);
    expect(size(rec)).toEqual({ w: 21, h: 21, srcW: 200, srcH: 200 });
    const sheet = renderer.createTexture('ImageTexture', { src: SHEET });
    const cell = renderer.createTexture('SubTexture', {
      texture: sheet,
      x: 100,
      y: 100,
      w: 100,
      h: 100,
    });
    const sprite = node({ x: 100, y: 100, w: 100, h: 100 });
    sprite.texture = cell;
    await until(() => pixel(150, 150)[3] === 255, 'the sprite drawing');
    const seen: number[][] = [];
    let after = 0;
    while (after < 3) {
      await frame();
      seen.push(pixel(150, 150));
      if (size(rec).w === 200) after++;
      if (seen.length > 600) throw new Error('no source decode in 600 frames');
    }
    // The sheet decodes at its source for the region; until then its box
    // decode draws the cell, a little blurred.
    expect(seen.filter((px) => !near(px, [255, 255, 0], 40))).toEqual([]);
    expect(size(rec)).toEqual({ w: 200, h: 200, srcW: 200, srcH: 200 });
  } finally {
    done();
  }
});
