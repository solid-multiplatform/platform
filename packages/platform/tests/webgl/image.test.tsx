/**
 * The Image primitive on WebGL: its placeholder, fallback, fit and tint are
 * node props the backend draws (placeholderSrc, fallbackSrc, resizeMode),
 * read back as pixels from the canvas, with image requests held by the test
 * (GatedPlatform). Every test names its images with a query of its own, so
 * no test finds another's image in the renderer's memory.
 *
 *   pnpm test:webgl:chromium -- tests/webgl/image.test.tsx
 */
import { expect, test } from 'vitest';
import { createSignal, Show, type JSX } from 'solid-js';
import {
  Config,
  createRenderer,
  type ElementNode,
} from '@solid-multiplatform/platform';
import { Image } from '@solid-multiplatform/platform/primitives';
import type { RendererMain } from '@solid-multiplatform/renderer';
import {
  GatedPlatform,
  halvesFixture,
  imageFixtures,
  squareFixture,
} from './image-fixtures';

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

Config.overflowAudit = false;
const root = document.body.appendChild(document.createElement('div'));
const created = createRenderer(
  {
    appWidth: 100,
    appHeight: 100,
    deviceLogicalPixelRatio: 1,
    devicePhysicalPixelRatio: 1,
    clearColor: 0x000000ff,
    platform: GatedPlatform,
  } as never,
  root,
);
const renderer = created.renderer as RendererMain;

/**
 * Render `code`; the returned call takes its nodes out of the scene again
 * (disposing a Solid root alone leaves them there).
 */
function render(code: () => JSX.Element): () => void {
  const [shown, setShown] = createSignal(true);
  const dispose = created.render(() => <Show when={shown()}>{code()}</Show>);
  return () => {
    setShown(false);
    dispose();
  };
}
const platform = renderer.platform as GatedPlatform;
const canvas = root.querySelector('canvas')!;
const gl = (canvas.getContext('webgl2') ??
  canvas.getContext('webgl')) as WebGLRenderingContext;

const RED = [255, 0, 0, 255];
const BLUE = [0, 0, 255, 255];
const GREEN = [0, 255, 0, 255];
/** The clear colour (opaque black). */
const CLEAR = [0, 0, 0, 255];

let fresh = 0;
/** `url` under a name no other test uses (a query of its own). */
const named = (url: string) => `${url}?test=${++fresh}`;

/** The pixel at (x, y) from the top left, in scene units (ratio 1). */
function pixel(x: number, y: number): number[] {
  const out = new Uint8Array(4);
  gl.readPixels(x, canvas.height - 1 - y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
  return Array.from(out);
}
const centre = () => pixel(50, 50);

/**
 * One animation frame, then a macrotask. The renderer's frame for a write
 * made before this call was requested first, so it has drawn by then.
 */
const frame = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => setTimeout(resolve, 0)),
  );

async function until(done: () => boolean, what: string): Promise<void> {
  const started = performance.now();
  while (!done()) {
    if (performance.now() - started > 5000)
      throw new Error(`${what} did not happen in 5 s`);
    await frame();
  }
}

/** What an Image's onLoad and onError heard. */
function events() {
  const heard = {
    loaded: [] as unknown[],
    failed: [] as unknown[],
    onLoad: (_node: ElementNode, payload: unknown) => {
      heard.loaded.push(payload);
    },
    onError: (_node: ElementNode, payload: unknown) => {
      heard.failed.push(payload);
    },
  };
  return heard;
}

test('(a) the placeholder is drawn while src loads, requested first, then src', async () => {
  const placeholder = named(imageFixtures.wide);
  const src = named(imageFixtures.pixel);
  platform.hold(src);
  const heard = events();
  const dispose = render(() => (
    <Image
      width={100}
      height={100}
      src={src}
      placeholder={placeholder}
      onLoad={heard.onLoad}
    />
  ));
  try {
    await until(() => centre().join() === RED.join(), 'the placeholder drawn');
    for (let i = 0; i < 3; i++) {
      await frame();
      expect(centre(), `frame ${i + 1} while src is held`).toEqual(RED);
    }
    const order = [...platform.fetches.keys()];
    expect(order.indexOf(placeholder), 'placeholder requested').not.toBe(-1);
    expect(order.indexOf(src), 'src requested').not.toBe(-1);
    expect(
      order.indexOf(placeholder),
      'the placeholder is requested before src',
    ).toBeLessThan(order.indexOf(src));
    expect(heard.loaded, 'the placeholder reports nothing').toEqual([]);
    platform.release(src);
    await until(() => heard.loaded.length === 1, 'src loading');
    await frame();
    expect(centre()).toEqual(BLUE);
    expect(heard.loaded[0]).toEqual({
      type: 'texture',
      dimensions: { w: 1, h: 1 },
    });
  } finally {
    dispose();
  }
});

test('(b, c) a missing src: placeholderColor, then the fallback after the one failure; a new src then draws', async () => {
  const missing = named(imageFixtures.missing);
  const fallback = named(imageFixtures.wide);
  platform.hold(missing);
  const heard = events();
  const [src, setSrc] = createSignal(missing);
  const dispose = render(() => (
    <Image
      width={100}
      height={100}
      src={src()}
      fallback={fallback}
      placeholderColor={0x00ff00ff}
      onLoad={heard.onLoad}
      onError={heard.onError}
    />
  ));
  try {
    for (let i = 0; i < 3; i++) {
      await frame();
      expect(centre(), `frame ${i + 1} before the failure`).toEqual(GREEN);
    }
    expect(platform.fetched(fallback), 'the fallback before a failure').toBe(0);
    platform.release(missing);
    await until(() => heard.failed.length === 1, 'the final failure');
    await until(() => centre().join() === RED.join(), 'the fallback drawn');
    for (let i = 0; i < 10; i++) await frame();
    expect(heard.failed.length, 'failed events').toBe(1);
    expect(heard.loaded, 'the fallback reports nothing').toEqual([]);
    const error = (heard.failed[0] as { error: { reason: string } }).error;
    expect(error.reason).toBe('http');

    // (c) Not sticky: the next src is drawn, and reports.
    const next = named(imageFixtures.pixel);
    setSrc(next);
    await until(() => heard.loaded.length === 1, 'the next src loading');
    await frame();
    expect(centre()).toEqual(BLUE);
    expect(heard.failed.length).toBe(1);
  } finally {
    dispose();
  }
});

test('(d) a src replaced before it fails: the new one draws, no failure and no fallback from the old', async () => {
  const missing = named(imageFixtures.missing);
  const fallback = named(imageFixtures.wide);
  const next = named(imageFixtures.pixel);
  platform.hold(missing);
  const heard = events();
  const [src, setSrc] = createSignal(missing);
  const dispose = render(() => (
    <Image
      width={100}
      height={100}
      src={src()}
      fallback={fallback}
      onLoad={heard.onLoad}
      onError={heard.onError}
    />
  ));
  try {
    await until(
      () => platform.fetched(missing) === 1,
      'the first src requested',
    );
    setSrc(next);
    await until(() => heard.loaded.length === 1, 'the second src loading');
    platform.release(missing);
    for (let i = 0; i < 40; i++) {
      await frame();
      expect(centre(), `frame ${i + 1} after the old src was let go`).toEqual(
        BLUE,
      );
    }
    expect(heard.failed, 'failed events').toEqual([]);
    expect(platform.fetched(fallback), 'requests for the fallback').toBe(0);
  } finally {
    dispose();
  }
});

test('(e) src set to null: nothing drawn, the texture let go, and the tint back with the next src', async () => {
  const red = named(imageFixtures.wide);
  const heard = events();
  const [src, setSrc] = createSignal<string | null>(red);
  let node!: ElementNode;
  const dispose = render(() => (
    <Image
      ref={node}
      width={100}
      height={100}
      src={src()}
      color={0xff0000ff}
      onLoad={heard.onLoad}
    />
  ));
  try {
    await until(() => heard.loaded.length === 1, 'the image loading');
    await frame();
    expect(centre()).toEqual(RED);
    const wanted = renderer.memoryInfo().renderableTexturesLoaded;
    setSrc(null);
    await frame();
    expect(centre(), 'nothing drawn').toEqual(CLEAR);
    expect(renderer.memoryInfo().renderableTexturesLoaded).toBe(wanted - 1);
    setSrc(red);
    await until(() => centre().join() === RED.join(), 'drawn again');
    expect(node.color, 'the tint is back').toBe(0xff0000ff);
  } finally {
    dispose();
  }
});

test('(e) a view whose app set its colour keeps it when its src is cleared', async () => {
  const red = named(imageFixtures.wide);
  const [src, setSrc] = createSignal<string | null>(red);
  let loaded = 0;
  let node!: ElementNode;
  const dispose = render(() => (
    <view
      ref={node}
      width={100}
      height={100}
      color={0x0000ffff}
      src={src()}
      onEvent={{ loaded: () => loaded++ }}
    />
  ));
  try {
    // The blue tint on the red image draws black, the clear colour: wait
    // for the load instead.
    await until(() => loaded === 1, 'the image loading');
    await frame();
    const wanted = renderer.memoryInfo().renderableTexturesLoaded;
    setSrc(null);
    await frame();
    expect(node.color, "the app's colour").toBe(0x0000ffff);
    expect(node.lng.src, 'the backend src').toBe(null);
    expect(renderer.memoryInfo().renderableTexturesLoaded).toBe(wanted - 1);
    // A view with no image draws its colour.
    expect(centre()).toEqual(BLUE);
  } finally {
    dispose();
  }
});

test('(f) fit: cover around a focal point, contain and fill, on a 64 x 32 image', async () => {
  const halves = named(halvesFixture);
  const [fit, setFit] = createSignal<'cover' | 'contain' | 'fill'>('cover');
  const [focal, setFocal] = createSignal({ x: 0, y: 0.5 });
  const heard = events();
  const dispose = render(() => (
    <Image
      width={100}
      height={100}
      src={halves}
      fit={fit()}
      focalPoint={focal()}
      onLoad={heard.onLoad}
    />
  ));
  try {
    await until(() => heard.loaded.length === 1, 'the image loading');
    await frame();
    // Cover from the left edge: the left (red) half fills the node.
    expect(pixel(5, 50), 'cover x 0: left').toEqual(RED);
    expect(pixel(95, 50), 'cover x 0: right').toEqual(RED);
    setFocal({ x: 1, y: 0.5 });
    await frame();
    expect(pixel(5, 50), 'cover x 1: left').toEqual(BLUE);
    expect(pixel(95, 50), 'cover x 1: right').toEqual(BLUE);
    setFit('contain');
    await frame();
    await frame();
    // 100 x 50, centred: empty above and below.
    expect(pixel(50, 10), 'contain: above').toEqual(CLEAR);
    expect(pixel(50, 90), 'contain: below').toEqual(CLEAR);
    expect(pixel(10, 50), 'contain: left').toEqual(RED);
    expect(pixel(90, 50), 'contain: right').toEqual(BLUE);
    setFit('fill');
    await frame();
    await frame();
    expect(pixel(10, 5), 'fill: top left').toEqual(RED);
    expect(pixel(90, 95), 'fill: bottom right').toEqual(BLUE);
  } finally {
    dispose();
  }
});

test('(g) contain fits a 32 x 32 placeholder, then the 64 x 32 image, each by its own size', async () => {
  const placeholder = named(squareFixture);
  const src = named(imageFixtures.wide);
  platform.hold(src);
  const heard = events();
  const dispose = render(() => (
    <Image
      width={100}
      height={100}
      src={src}
      placeholder={placeholder}
      fit="contain"
      onLoad={heard.onLoad}
    />
  ));
  try {
    await until(
      () => pixel(50, 10).join() === GREEN.join(),
      'the square placeholder filling the node',
    );
    expect(pixel(50, 90)).toEqual(GREEN);
    platform.release(src);
    await until(() => heard.loaded.length === 1, 'the image loading');
    await frame();
    expect(pixel(50, 10), 'above the contained image').toEqual(CLEAR);
    expect(centre()).toEqual(RED);
    expect(heard.loaded[0]).toEqual({
      type: 'texture',
      dimensions: { w: 64, h: 32 },
    });
  } finally {
    dispose();
  }
});

test('a src equal to its placeholder loads once and reports once', async () => {
  const src = named(imageFixtures.wide);
  const heard = events();
  const dispose = render(() => (
    <Image
      width={100}
      height={100}
      src={src}
      placeholder={src}
      onLoad={heard.onLoad}
    />
  ));
  try {
    await until(() => heard.loaded.length === 1, 'the image loading');
    for (let i = 0; i < 5; i++) await frame();
    expect(centre()).toEqual(RED);
    expect(heard.loaded.length).toBe(1);
    expect(platform.fetched(src)).toBe(1);
  } finally {
    dispose();
  }
});

test('a placeholder shared by many tiles stays loaded while one tile gets its image', async () => {
  const placeholder = named(squareFixture);
  const first = named(imageFixtures.wide);
  const second = named(imageFixtures.pixel);
  platform.hold(first);
  platform.hold(second);
  const heard = events();
  const dispose = render(() => (
    <view width={100} height={100}>
      <Image
        x={0}
        width={50}
        height={100}
        src={first}
        placeholder={placeholder}
        onLoad={heard.onLoad}
      />
      <Image
        x={50}
        width={50}
        height={100}
        src={second}
        placeholder={placeholder}
        onLoad={heard.onLoad}
      />
    </view>
  ));
  try {
    await until(
      () => pixel(25, 50)[1] === 255 && pixel(75, 50)[1] === 255,
      'both tiles on the placeholder',
    );
    platform.release(first);
    await until(() => heard.loaded.length === 1, 'the first tile loading');
    await frame();
    expect(pixel(25, 50), 'the first tile').toEqual(RED);
    expect(pixel(75, 50), 'the second tile, still on its placeholder').toEqual(
      GREEN,
    );
    expect(platform.fetched(placeholder)).toBe(1);
    platform.release(second);
    await until(() => heard.loaded.length === 2, 'the second tile loading');
    await frame();
    expect(pixel(75, 50)).toEqual(BLUE);
  } finally {
    dispose();
  }
});

test('a tile created after its placeholder loaded draws it in its first frames', async () => {
  const placeholder = named(squareFixture);
  const first = named(imageFixtures.wide);
  const second = named(imageFixtures.pixel);
  platform.hold(first);
  platform.hold(second);
  const [late, setLate] = createSignal(false);
  const dispose = render(() => (
    <view width={100} height={100}>
      <Image
        x={0}
        width={50}
        height={100}
        src={first}
        placeholder={placeholder}
      />
      <Show when={late()}>
        <Image
          x={50}
          width={50}
          height={100}
          src={second}
          placeholder={placeholder}
        />
      </Show>
    </view>
  ));
  try {
    await until(
      () => pixel(25, 50).join() === GREEN.join(),
      'the first tile on its placeholder',
    );
    setLate(true);
    await frame();
    await frame();
    expect(pixel(75, 50), 'the late tile, on the loaded placeholder').toEqual(
      GREEN,
    );
    expect(platform.fetched(placeholder)).toBe(1);
  } finally {
    platform.release(first);
    platform.release(second);
    dispose();
  }
});

test('imageStats() reads the renderer memory, pending included', async () => {
  const { imageStats } = await import('@solid-multiplatform/platform');
  const stats = imageStats();
  expect(stats.available).toBe(true);
  if (!stats.available) return;
  expect(typeof stats.memUsed).toBe('number');
  expect(typeof stats.pending).toBe('number');
  expect(renderer.capabilities.images?.placeholderSrc).toBe(true);
  expect(renderer.capabilities.images?.fallbackSrc).toBe(true);
});

// Review cases. Each starts from a cleared canvas: the drawing buffer is
// kept, so a pixel the previous test left could pass for this one's.
async function cleared(): Promise<void> {
  await until(() => centre().join() === CLEAR.join(), 'a cleared canvas');
}

/** Records still referenced whose image URL is one of `urls`. */
function referenced(...urls: string[]): string[] {
  const store = (
    renderer as unknown as {
      textures: { props: unknown[]; refCount: Int32Array };
    }
  ).textures;
  const out: string[] = [];
  store.props.forEach((p, rec) => {
    const src = (p as { src?: unknown } | null)?.src;
    if (
      typeof src === 'string' &&
      urls.includes(src) &&
      store.refCount[rec]! > 0
    )
      out.push(src);
  });
  return out;
}

test('a recycled tile shows its loaded placeholder from the frame of the write, never the previous image', async () => {
  await cleared();
  const placeholder = named(squareFixture);
  const first = named(imageFixtures.wide);
  const second = named(imageFixtures.pixel);
  platform.hold(first);
  platform.hold(second);
  const heard = events();
  const [src, setSrc] = createSignal(first);
  const dispose = render(() => (
    <Image
      width={100}
      height={100}
      src={src()}
      placeholder={placeholder}
      onLoad={heard.onLoad}
    />
  ));
  try {
    await until(() => centre().join() === GREEN.join(), 'the placeholder');
    platform.release(first);
    await until(() => heard.loaded.length === 1, 'the first image');
    await frame();
    expect(centre()).toEqual(RED);
    setSrc(second);
    for (let i = 0; i < 5; i++) {
      await frame();
      expect(centre(), `frame ${i + 1} after the src write`).toEqual(GREEN);
    }
    expect(platform.fetched(placeholder), 'the placeholder from memory').toBe(
      1,
    );
    platform.release(second);
    await until(() => heard.loaded.length === 2, 'the second image');
    await frame();
    expect(centre()).toEqual(BLUE);
  } finally {
    platform.release(first);
    platform.release(second);
    dispose();
  }
});

test('a src already in memory is drawn in its first frame and never requests its placeholder', async () => {
  await cleared();
  const src = named(imageFixtures.wide);
  const placeholder = named(squareFixture);
  const heard = events();
  const [second, setSecond] = createSignal(false);
  const dispose = render(() => (
    <view width={100} height={100}>
      <Image x={0} width={50} height={100} src={src} onLoad={heard.onLoad} />
      <Show when={second()}>
        <Image
          x={50}
          width={50}
          height={100}
          src={src}
          placeholder={placeholder}
          onLoad={heard.onLoad}
        />
      </Show>
    </view>
  ));
  try {
    await until(() => heard.loaded.length === 1, 'the image');
    await frame();
    expect(pixel(75, 50), 'no second tile yet').toEqual(CLEAR);
    setSecond(true);
    await frame();
    expect(pixel(75, 50), 'the memory hit, in its first frame').toEqual(RED);
    for (let i = 0; i < 5; i++) await frame();
    expect(heard.loaded.length, 'one loaded per node').toBe(2);
    expect(platform.fetched(placeholder), 'placeholder requests').toBe(0);
  } finally {
    dispose();
  }
});

test('a second failure starts from placeholderColor again, then draws the fallback from memory', async () => {
  await cleared();
  const first = named(imageFixtures.missing);
  const second = named(imageFixtures.missing);
  const fallback = named(imageFixtures.wide);
  platform.hold(second);
  const heard = events();
  const [src, setSrc] = createSignal(first);
  const dispose = render(() => (
    <Image
      width={100}
      height={100}
      src={src()}
      fallback={fallback}
      placeholderColor={0x00ff00ff}
      onLoad={heard.onLoad}
      onError={heard.onError}
    />
  ));
  try {
    await until(() => heard.failed.length === 1, 'the first failure');
    await until(() => centre().join() === RED.join(), 'the first fallback');
    setSrc(second);
    for (let i = 0; i < 3; i++) {
      await frame();
      expect(
        centre(),
        `frame ${i + 1}: the fallback was the old src's`,
      ).toEqual(GREEN);
    }
    platform.release(second);
    await until(() => heard.failed.length === 2, 'the second failure');
    await frame();
    await frame();
    expect(centre(), 'the fallback, already in memory').toEqual(RED);
    expect(platform.fetched(fallback), 'one request for the fallback').toBe(1);
    expect(heard.loaded, 'the fallback reports nothing').toEqual([]);
  } finally {
    platform.release(second);
    dispose();
  }
});

test('a hidden Image (alpha 0) requests neither its src nor its placeholder', async () => {
  await cleared();
  const src = named(imageFixtures.wide);
  const placeholder = named(squareFixture);
  const [alpha, setAlpha] = createSignal(0);
  const dispose = render(() => (
    <Image
      width={100}
      height={100}
      alpha={alpha()}
      src={src}
      placeholder={placeholder}
    />
  ));
  try {
    for (let i = 0; i < 5; i++) await frame();
    expect(platform.fetched(src)).toBe(0);
    expect(platform.fetched(placeholder)).toBe(0);
    setAlpha(1);
    await until(() => centre().join() === RED.join(), 'shown and loaded');
    expect(platform.fetched(placeholder), 'requested once shown').toBe(1);
  } finally {
    dispose();
  }
});

test('a tile removed while its fallback loads lets go of every record, and the fallback is never uploaded', async () => {
  await cleared();
  const missing = named(imageFixtures.missing);
  const fallback = named(imageFixtures.wide);
  const placeholder = named(squareFixture);
  platform.hold(fallback);
  const heard = events();
  const [shown, setShown] = createSignal(true);
  const dispose = render(() => (
    <Show when={shown()}>
      <Image
        width={100}
        height={100}
        src={missing}
        placeholder={placeholder}
        fallback={fallback}
        onError={heard.onError}
      />
    </Show>
  ));
  try {
    await until(() => heard.failed.length === 1, 'the final failure');
    await until(() => platform.fetched(fallback) === 1, 'the fallback asked');
    expect(referenced(missing, placeholder, fallback).sort()).toEqual(
      [missing, fallback].sort(),
    );
    const loaded = renderer.memoryInfo().loadedTextures;
    setShown(false);
    await frame();
    expect(referenced(missing, placeholder, fallback)).toEqual([]);
    platform.release(fallback);
    for (let i = 0; i < 5; i++) await frame();
    expect(centre(), 'nothing left on screen').toEqual(CLEAR);
    expect(
      renderer.memoryInfo().loadedTextures,
      'the fallback nobody wants is not uploaded',
    ).toBe(loaded);
  } finally {
    platform.release(fallback);
    dispose();
  }
});

test('without a src the placeholder is drawn and onLoad stays silent; with neither, placeholderColor', async () => {
  await cleared();
  const placeholder = named(squareFixture);
  const heard = events();
  const [ph, setPh] = createSignal<string | undefined>(placeholder);
  const dispose = render(() => (
    <Image
      width={100}
      height={100}
      src={null}
      placeholder={ph()}
      placeholderColor={0x0000ffff}
      onLoad={heard.onLoad}
      onError={heard.onError}
    />
  ));
  try {
    await until(() => centre().join() === GREEN.join(), 'the placeholder');
    for (let i = 0; i < 3; i++) await frame();
    expect(heard.loaded, 'onLoad reports src only').toEqual([]);
    setPh(undefined);
    await frame();
    await frame();
    expect(centre(), 'no image at all: the placeholder colour').toEqual(BLUE);
  } finally {
    dispose();
  }
});

test('a data: URL whose body is percent-encoded, not base64, is drawn', async () => {
  await cleared();
  const bytes = new Uint8Array(
    await (await fetch(imageFixtures.wide)).arrayBuffer(),
  );
  let body = '';
  for (const byte of bytes) body += '%' + byte.toString(16).padStart(2, '0');
  const heard = events();
  const dispose = render(() => (
    <Image
      width={100}
      height={100}
      fit="fill"
      src={`data:image/png;name=t${++fresh},${body}`}
      onLoad={heard.onLoad}
      onError={heard.onError}
    />
  ));
  try {
    await until(
      () => heard.loaded.length + heard.failed.length > 0,
      'the data: URL settling',
    );
    expect(heard.failed, 'atob on a percent-encoded body').toEqual([]);
    await frame();
    expect(centre()).toEqual(RED);
  } finally {
    dispose();
  }
});
