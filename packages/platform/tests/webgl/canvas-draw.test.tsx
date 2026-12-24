/**
 * The Canvas 2D backend's per-frame draw path (the legacy TV build) does no
 * allocation for the common animations and draws what WebGL draws:
 *
 * - a fade is `globalAlpha` only: a white image or a text inside a fading
 *   parent is never re-tinted into a new canvas;
 * - a tint keeps its full hue at any alpha (red at 0.5 is half red, not pink);
 * - a colour tween redraws into a few pooled tint canvases;
 * - a run of quads under one clip rect is clipped once, and a static
 *   gradient's CanvasGradient is built once;
 * - text is rasterized at device pixels into its own canvas, which is the
 *   texture's image (no ImageData round trip).
 *
 * The scene is built on the renderer directly, so each frame is one alpha or
 * colour step and the counts are exact.
 *
 *   pnpm test:webgl
 */
import { afterEach, expect, test, vi } from 'vitest';
import {
  CanvasRenderer,
  CanvasTextRenderer,
  RendererMain,
} from '@solid-multiplatform/renderer/canvas';
import * as shaders from '@solid-multiplatform/renderer/canvas/shaders';

const RED = 0xff0000ff;
const BLUE = 0x0000ffff;
const GREEN = 0x00ff00ff;

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
const frames = async (n: number) => {
  for (let i = 0; i < n; i++) await frame();
};

/** An opaque white square, as a data URL the image loader decodes. */
function whiteImage(size = 64): string {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, size, size);
  return canvas.toDataURL('image/png');
}

type Node = {
  x: number;
  alpha: number;
  color: number;
  w: number;
  texture: {
    state: string;
    ctxTexture?: { image?: unknown };
  } | null;
};

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.restoreAllMocks();
});

function start(settings: Record<string, unknown> = {}) {
  const target = document.body.appendChild(document.createElement('div'));
  const renderer = new RendererMain(
    {
      appWidth: 640,
      appHeight: 360,
      devicePhysicalPixelRatio: 1,
      numImageWorkers: 0,
      renderEngine: CanvasRenderer,
      fontEngines: [CanvasTextRenderer],
      ...settings,
    } as never,
    target,
  );
  cleanups.push(() => {
    renderer.destroy();
    target.remove();
  });
  const context = renderer.canvas.getContext('2d')!;
  const { appWidth, appHeight } = renderer.stage.options;
  const scale = renderer.canvas.width / appWidth;
  const pixel = (x: number, y: number) => [
    ...context.getImageData(Math.round(x * scale), Math.round(y * scale), 1, 1)
      .data,
  ];
  // A renderer node is white unless told otherwise: a container passes
  // `color: 0`, as the platform's views do.
  const node = (props: Record<string, unknown>) =>
    renderer.createNode({
      parent: renderer.root,
      ...props,
    } as never) as unknown as Node;
  // An opaque black backdrop, so that a pixel read is the colour drawn over
  // black (getImageData un-premultiplies a translucent pixel).
  node({ w: appWidth, h: appHeight, color: 0x000000ff });
  const text = (props: Record<string, unknown>) =>
    renderer.createTextNode({
      parent: renderer.root,
      fontFamily: 'sans-serif',
      fontSize: 40,
      ...props,
    } as never) as unknown as Node;
  return { renderer, context, pixel, node, text };
}

const loaded = (...nodes: Node[]) =>
  vi.waitFor(
    () => {
      for (const node of nodes) expect(node.texture?.state).toBe('loaded');
    },
    { timeout: 5000 },
  );

/** Counts the canvases created from here on. */
function countCanvases() {
  const create = document.createElement.bind(document);
  let count = 0;
  vi.spyOn(document, 'createElement').mockImplementation(((
    tag: string,
    options?: ElementCreationOptions,
  ) => {
    if (tag.toLowerCase() === 'canvas') count++;
    return create(tag, options);
  }) as typeof document.createElement);
  return () => count;
}

test('a fading white image and a text in a fading parent draw with no new canvas', async () => {
  const { node, text, pixel, context } = start();
  const image = node({ x: 40, y: 40, w: 64, h: 64, src: whiteImage() });
  const parent = node({ x: 200, y: 40, w: 300, h: 60, color: 0 });
  const label = text({ text: 'Fading label', parent });
  await loaded(image, label);
  await frames(2);
  const canvases = countCanvases();
  /** The brightest channel anywhere in the label's box. */
  const brightestGlyph = () =>
    Math.max(
      ...context
        .getImageData(200, 40, label.w, 50)
        .data.filter((_, i) => i % 4 !== 3),
    );

  const reds: number[] = [];
  const glyphs: number[] = [];
  for (let i = 0; i <= 10; i++) {
    image.alpha = parent.alpha = 1 - i / 10;
    await frame();
    reds.push(pixel(72, 72)[0]!);
    glyphs.push(brightestGlyph());
  }
  expect(canvases()).toBe(0);
  for (const values of [reds, glyphs]) {
    expect(values[0]).toBeGreaterThan(240);
    expect(values[10]).toBeLessThan(10);
    for (let i = 1; i < values.length; i++) {
      expect(values[i]).toBeLessThan(values[i - 1]!);
    }
  }
});

test('a red tint at alpha 0.5 is half red, not pink', async () => {
  const { node, pixel } = start();
  const image = node({
    x: 40,
    y: 40,
    w: 64,
    h: 64,
    src: whiteImage(),
    color: RED,
    alpha: 0.5,
  });
  await loaded(image);
  await frames(2);
  const [r, g, b] = pixel(72, 72);
  expect(r).toBeGreaterThanOrEqual(120);
  expect(r).toBeLessThanOrEqual(135);
  expect(g).toBeLessThanOrEqual(5);
  expect(b).toBeLessThanOrEqual(5);
});

test('a 20-frame colour tween redraws into at most 4 tint canvases', async () => {
  const { node, pixel } = start();
  const image = node({ x: 40, y: 40, w: 64, h: 64, src: whiteImage() });
  await loaded(image);
  await frames(2);
  const canvases = countCanvases();

  for (let i = 0; i <= 20; i++) {
    const t = i / 20;
    const r = Math.round(255 * (1 - t));
    const b = Math.round(255 * t);
    image.color = ((r << 24) | (b << 8) | 0xff) >>> 0;
    await frame();
  }
  expect(canvases()).toBeLessThanOrEqual(4);
  // The tween ended on blue.
  const [r, , b] = pixel(72, 72);
  expect(r).toBeLessThan(10);
  expect(b).toBeGreaterThan(240);
});

test('a clipped run is clipped once and a static gradient is built once', async () => {
  const { renderer, context, node, pixel } = start();
  const gradients = vi.spyOn(context, 'createLinearGradient');
  const rail = node({
    x: 0,
    y: 20,
    w: 600,
    h: 100,
    color: 0,
    clipping: true,
  });
  for (let i = 0; i < 30; i++) {
    node({ parent: rail, x: i * 30, y: 10, w: 25, h: 80, color: GREEN });
  }
  node({ x: 20, y: 160, w: 100, h: 100, colorTop: RED, colorBottom: BLUE });
  const stage = renderer.stage as unknown as {
    shManager: { registerShaderType(name: string, type: unknown): void };
  };
  stage.shManager.registerShaderType('linearGradient', shaders.LinearGradient);
  node({
    x: 160,
    y: 160,
    w: 100,
    h: 100,
    shader: renderer.createShader(
      'linearGradient' as never,
      {
        colors: [GREEN, BLUE],
        stops: [0, 1],
        angle: 0,
      } as never,
    ),
  });
  // Something moves every frame, so every frame is drawn in full.
  const mover = node({ x: 300, y: 200, w: 20, h: 20, color: RED });
  await frames(3);

  const clip = vi.spyOn(context, 'clip');
  for (let i = 1; i <= 10; i++) {
    clip.mockClear();
    mover.x = 300 + i;
    await frame();
    // The rail and its 30 children share one clip rect.
    expect(clip.mock.calls.length).toBeGreaterThan(0);
    expect(clip.mock.calls.length).toBeLessThanOrEqual(2);
  }
  // Each gradient was built once over 13 frames, and is still drawn: the
  // corner gradient's top is red, its bottom blue; the shader's ends differ
  // in green.
  expect(gradients).toHaveBeenCalledTimes(2);
  expect(pixel(70, 165)[0]).toBeGreaterThan(200);
  expect(pixel(70, 255)[2]).toBeGreaterThan(200);
  expect(Math.abs(pixel(210, 164)[1]! - pixel(210, 256)[1]!)).toBeGreaterThan(
    120,
  );
  // The clipped children are drawn, and nothing of them past the rail.
  expect(pixel(15, 60)[1]).toBeGreaterThan(200);
  expect(pixel(615, 60)[1]).toBeLessThan(10);
});

test('text is rasterized at device pixels into the canvas the texture draws', async () => {
  const getImageData = vi.spyOn(
    CanvasRenderingContext2D.prototype,
    'getImageData',
  );
  const { renderer, text } = start({
    appWidth: 1920,
    appHeight: 1080,
    devicePhysicalPixelRatio: 0.6667,
  });
  const label = text({ text: 'Device pixel text', x: 100, y: 100 });
  await loaded(label);
  await frames(2);
  expect(getImageData).not.toHaveBeenCalled();
  const image = label.texture!.ctxTexture!.image as HTMLCanvasElement;
  expect(image).toBeInstanceOf(HTMLCanvasElement);
  const ratio = (renderer.stage as unknown as { pixelRatio: number })
    .pixelRatio;
  expect(ratio).toBeCloseTo(0.6667, 4);
  expect(image.width).toBe(Math.ceil(label.w * ratio));
  expect(image.width).toBeLessThan(label.w);

  // A new colour (a focus change) is drawn in the frame that set it: the
  // canvas is uploaded as it is, with nothing to fetch or decode.
  label.color = RED;
  await frame();
  const next = label.texture!;
  expect(next.ctxTexture!.image).not.toBe(image);
  expect(next.state).toBe('loaded');
});
