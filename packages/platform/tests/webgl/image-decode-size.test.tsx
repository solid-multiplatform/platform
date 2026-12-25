/**
 * Decode at display size on WebGL (scene contract R9 to R11): an image is
 * decoded at the 1.25 bucket that covers its node's box in device pixels,
 * reports its source size all the same, upgrades in place when a node
 * grows, never exceeds MAX_TEXTURE_SIZE, gets mipmaps on WebGL2 only when
 * decoded at its source for a smaller box, and an SVG rasterizes at the
 * live pixel ratio and its own aspect ratio.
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
    expect(size(rec)).toEqual({ w: 96, h: 96, srcW: 48, srcH: 48 });
    // A poster in 40 x 60 at ratio 2: cover 80 x 120, 0.08 up to 1.25^-11.
    const poster = node({ x: 150, w: 40, h: 60, src: POSTER });
    const posterLoaded = count(poster, 'loaded');
    await until(() => posterLoaded.n === 1, 'the poster');
    const posterRec = record(POSTER);
    expect(size(posterRec)).toEqual({ w: 86, h: 129, srcW: 1000, srcH: 1500 });
    icon.w = 96;
    icon.h = 96;
    await until(() => size(rec).w === 192, 'the SVG rasterizing again');
    expect(size(rec)).toEqual({ w: 192, h: 192, srcW: 48, srcH: 48 });
    expect(loaded.n, 'no second loaded').toBe(1);

    renderer.resize(200, 200, 3);
    // The icon drawn already rasterizes again at the new ratio: 96 x 3.
    await until(() => size(rec).w === 288, 'the SVG at the new ratio');
    expect(size(rec)).toEqual({ w: 288, h: 288, srcW: 48, srcH: 48 });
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

test('(j) an SVG keeps its aspect ratio and reports its own size, whatever its boxes and the ratio (R7, R9)', async () => {
  const { pixel, record, size, node, done } = scene({
    appWidth: 300,
    appHeight: 200,
    devicePhysicalPixelRatio: 2,
  });
  try {
    const green = svg('lime');
    const logo = node({
      w: 200,
      h: 100,
      src: green,
      textureOptions: { resizeMode: { type: 'contain' } },
    });
    const loaded = count(logo, 'loaded');
    await until(() => loaded.n === 1, 'the SVG');
    expect(loaded.payloads[0]).toEqual({
      type: 'texture',
      dimensions: { w: 48, h: 48 },
    });
    const rec = record(green);
    // The 100 x 100 it fits in the box, at ratio 2.
    expect(size(rec)).toEqual({ w: 200, h: 200, srcW: 48, srcH: 48 });
    await frame();
    await frame();
    // Centred, with nothing in the bars beside it.
    expect(pixel(200, 100)).toEqual([0, 255, 0, 255]);
    expect([pixel(90, 100)[3], pixel(310, 100)[3]]).toEqual([0, 0]);

    // An owner of another shape does not bend it.
    node({ x: 0, y: 120, w: 280, h: 60, src: green });
    await until(() => size(rec).w === 560, 'the larger raster');
    await frame();
    await frame();
    expect(size(rec)).toEqual({ w: 560, h: 560, srcW: 48, srcH: 48 });
    expect(pixel(200, 100)).toEqual([0, 255, 0, 255]);
    expect([pixel(90, 100)[3], pixel(310, 100)[3]]).toEqual([0, 0]);

    const auto = node({ x: 250, autosize: true, src: green });
    await until(() => auto.w > 0, 'the autosize node');
    expect([auto.w, auto.h]).toEqual([48, 48]);
  } finally {
    done();
  }
});

/** `blob`, a PNG, with an eXIf chunk of orientation 6 after its IHDR. */
async function tagged(blob: Blob): Promise<string> {
  const png = new Uint8Array(await blob.arrayBuffer());
  // 'eXIf', then a big-endian TIFF of one entry: 0x0112, SHORT, 1, 6.
  // prettier-ignore
  const chunk = [
    0x65, 0x58, 0x49, 0x66, 0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1,
    1, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0,
  ];
  let crc = ~0;
  for (const byte of chunk) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  crc = ~crc;
  // prettier-ignore
  const bytes = new Uint8Array([
    ...png.slice(0, 33),
    0, 0, 0, chunk.length - 4, ...chunk,
    crc >>> 24, (crc >>> 16) & 255, (crc >>> 8) & 255, crc & 255,
    ...png.slice(33),
  ]);
  return URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
}

test('(k) a PNG the platform turns by its eXIf chunk is not distorted either (R11)', async () => {
  const canvas = document.createElement('canvas');
  canvas.width = 300;
  canvas.height = 200;
  canvas.getContext('2d')!.fillRect(0, 0, 300, 200);
  const url = await tagged(
    await new Promise<Blob>((resolve) =>
      canvas.toBlob((blob) => resolve(blob!), 'image/png'),
    ),
  );
  // How this browser shows it with the options the renderer uses.
  const shown = await createImageBitmap(await (await fetch(url)).blob(), {
    imageOrientation: 'none',
  } as unknown as ImageBitmapOptions);
  const { record, size, node, done } = scene();
  try {
    const photo = node({ w: 20, h: 30, src: url });
    const loaded = count(photo, 'loaded');
    await until(() => loaded.n === 1, 'the photo');
    expect(loaded.payloads[0]).toEqual({
      type: 'texture',
      dimensions: { w: shown.width, h: shown.height },
    });
    const { w, h, srcW, srcH } = size(record(url));
    expect(w).toBeLessThan(srcW);
    expect(
      Math.abs((w * srcH) / srcW - h),
      `${w}x${h} of ${srcW}x${srcH}`,
    ).toBeLessThanOrEqual(1);
  } finally {
    done();
    URL.revokeObjectURL(url);
  }
});

test('(l) an image box-decoded onto an atlas page leaves it when it grows; it and its neighbours draw every frame', async () => {
  const { store, pixel, record, size, node, done } = scene({
    imageAtlas: true,
  });
  const { drawId } = store as unknown as { drawId: Int32Array };
  const RED = [255, 0, 0];
  const LIME = [0, 255, 0];
  const BLUE = [0, 0, 255];
  const YELLOW = [255, 255, 0];
  try {
    const sheet = node({ y: 100, w: 60, h: 60, src: SHEET });
    // Cover, its right half: green over yellow.
    const half = node({
      x: 100,
      w: 30,
      h: 60,
      src: `${SHEET}?half`,
      textureOptions: { resizeMode: { type: 'cover', clipX: 1 } },
    });
    const heard = [count(sheet, 'loaded'), count(half, 'loaded')];
    await until(() => heard.every((h) => h.n === 1), 'both images');
    const rec = record(SHEET);
    const other = record(`${SHEET}?half`);
    expect(size(rec)).toEqual({ w: 66, h: 66, srcW: 200, srcH: 200 });
    expect(drawId[rec], 'on a page').not.toBe(rec);
    expect(drawId[other], 'the same one').toBe(drawId[rec]);

    sheet.w = 180;
    sheet.h = 180;
    const wrong: unknown[] = [];
    let after = 0;
    for (let frames = 0; after < 3; frames++) {
      await frame();
      if (size(rec).w === 200) after++;
      const seen = [
        [pixel(20, 120), RED],
        [pixel(160, 120), LIME],
        [pixel(20, 260), BLUE],
        [pixel(160, 260), YELLOW],
        [pixel(115, 10), LIME],
        [pixel(115, 50), YELLOW],
      ] as const;
      if (!seen.every(([px, rgb]) => near(px, rgb, 40)))
        wrong.push([frames, seen]);
      if (frames > 600) throw new Error('no upgrade in 600 frames');
    }
    expect(wrong).toEqual([]);
    expect(drawId[rec], 'a texture of its own').toBe(rec);
    expect(drawId[other]).not.toBe(other);
  } finally {
    done();
  }
});

test('(m) a box that grows over 30 frames decodes one step at a time, never the same size twice, then nothing runs', async () => {
  const widths: number[] = [];
  let running = 0;
  let most = 0;
  /** Decodes on the main thread, through this platform, and counts them. */
  class CountingPlatform extends WebPlatform {
    override resolveSettings(
      settings: Partial<ConstructorParameters<typeof RendererMain>[0]>,
    ) {
      return { ...settings, numImageWorkers: 0 };
    }
    override async createImageBitmap(
      ...args: Parameters<WebPlatform['createImageBitmap']>
    ): Promise<ImageBitmap> {
      most = Math.max(most, ++running);
      try {
        const bitmap = await super.createImageBitmap(...args);
        widths.push(bitmap.width);
        return bitmap;
      } finally {
        running--;
      }
    }
  }
  const { renderer, record, size, node, done } = scene({
    platform: CountingPlatform,
  });
  try {
    const poster = node({ w: 100, h: 150, src: POSTER });
    const loaded = count(poster, 'loaded');
    await until(() => loaded.n === 1, 'the poster');
    widths.length = most = 0;
    for (let i = 1; i <= 30; i++) {
      poster.w = 100 + 10 * i;
      poster.h = 150 + 15 * i;
      await frame();
    }
    await until(() => size(record(POSTER)).w === 410, 'the last step');
    // Buckets 1.25^-9 to 1.25^-4: at most each one once, in order.
    expect(widths.length).toBeLessThanOrEqual(6);
    expect(widths).toEqual([...new Set(widths)].sort((a, b) => a - b));
    expect(most, 'one load at a time').toBe(1);
    expect(loaded.n).toBe(1);
    await frame();
    await frame();
    let frames = 0;
    renderer.on('frameTick', () => frames++);
    const decodes = widths.length;
    for (let i = 0; i < 30; i++) await frame();
    expect({ frames, decodes: widths.length }).toEqual({ frames: 0, decodes });
    expect(renderer.memoryInfo().pending).toBe(0);
  } finally {
    done();
  }
});
