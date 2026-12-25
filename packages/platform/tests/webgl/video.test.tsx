/**
 * `<Video>` on the web, with nothing faked: the host's surface under the
 * canvas, the `cutout` shader, and the browser engine playing a clip that is
 * six seconds of plain green (packages/video/tests/media).
 *
 * The scene has an opaque red background. Where the video is, the canvas
 * must be empty and the page must show the clip's green; the player's
 * position must advance. Then the player conformance suite runs against the
 * browser engine.
 *
 * Playback is checked in Chromium and Firefox, which both decode the clip
 * (VP9, Opus). Playwright's WebKit is left out: it could not be run where
 * these cases were written, so nothing is known about what it decodes. The
 * surface and the cut are checked in every engine.
 *
 *   pnpm test:webgl
 */
import { createSignal } from 'solid-js';
import { describe, expect, test } from 'vitest';
import { page, server, userEvent } from 'vitest/browser';
import { startApp } from '@solid-multiplatform/platform/host';
import { webHost } from '@solid-multiplatform/platform/host/web';
import { installServices } from '@solid-multiplatform/platform/services';
import { bindTVViewport } from '../../hosts/web-tv/viewport.mjs';
import { canvasHost } from '../../src/hosts/canvas';
import { playerConformance } from '../../../video/conformance.mjs';
import type { Player } from '../../../video/contract.mjs';
import { Video } from '../../../video/scene.mjs';
import { webVideo } from '../../../video/web.mjs';

const CLIP = new URL('../../../video/tests/media/green.webm', import.meta.url)
  .href;
const RED = 0xff0000ff;
const WIDTH = 480;
const HEIGHT = 270;
/** Where the video is, in scene coordinates. */
const BOX = { x: 120, y: 60, width: 240, height: 135 };

const plays = server.browser === 'chromium' || server.browser === 'firefox';
const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check: () => boolean, what: string, ms = 10000) {
  const end = performance.now() + ms;
  while (!check()) {
    if (performance.now() > end) throw new Error('never: ' + what);
    await wait(50);
  }
}

// The drawing buffer is cleared once a frame is shown: keep it, so that a
// pixel can be read at any time after the scene has drawn.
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

type Backend = 'webgl' | 'canvas';

/** Start a red scene with one `<Video>` on the backend's host. */
async function show(backend: Backend, src?: string) {
  const root = document.createElement('div');
  root.style.cssText = `position:relative;width:${WIDTH}px;height:${HEIGHT}px;background:#00f`;
  document.body.appendChild(root);
  const options = { root, semantics: false, pointer: false };
  let player: Player | undefined;
  const errors: unknown[] = [];
  let removeServices = () => {};
  const stop = startApp(
    backend === 'webgl'
      ? webHost(options)
      : canvasHost(options, { numImageWorkers: 0 }),
    (() => {
      // What an app's web entry does, once.
      removeServices = installServices({ videoPlayer: webVideo });
      return (
        <view w={WIDTH} h={HEIGHT} color={RED}>
          <Video
            {...BOX}
            borderRadius={24}
            src={src}
            autoplay
            mediaSession={{ title: 'Six seconds of green' }}
            onPlayer={(created) => {
              player = created;
              // A page may start a video with sound only from a gesture.
              void created.setMuted(true);
            }}
            onError={(error) => errors.push(error)}
          />
        </view>
      );
    }) as never,
    {
      renderer: {
        appWidth: WIDTH,
        appHeight: HEIGHT,
        devicePhysicalPixelRatio: 1,
      } as never,
    },
  );
  const canvas = root.querySelector('canvas')!;
  let pixel: (x: number, y: number) => number[];
  if (backend === 'webgl') {
    const gl = (canvas.getContext('webgl2') ??
      canvas.getContext('webgl')) as WebGLRenderingContext;
    pixel = (x, y) => {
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
      return [...out];
    };
  } else {
    const context = canvas.getContext('2d')!;
    pixel = (x, y) => [...context.getImageData(x, y, 1, 1).data];
  }
  await until(() => player !== undefined || errors.length > 0, 'a player');
  for (let i = 0; i < 12; i++) await frame();
  return {
    root,
    canvas,
    pixel,
    errors,
    player: player!,
    stop() {
      if (typeof stop === 'function') stop();
      removeServices();
      root.remove();
    },
  };
}

/** One pixel of what the page shows, at a point of the scene. */
async function shown(root: HTMLElement, x: number, y: number) {
  // Read from memory: no file is written beside the tests.
  const base64 = await page.screenshot({ element: root, save: false });
  const image = new Image();
  image.src = 'data:image/png;base64,' + base64;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext('2d')!;
  context.drawImage(image, 0, 0);
  const scale = image.width / WIDTH;
  return [
    ...context.getImageData(Math.round(x * scale), Math.round(y * scale), 1, 1)
      .data,
  ];
}

describe.each(['webgl', 'canvas'] as const)('<Video> on %s', (backend) => {
  test('the surface is under the canvas, at the node, and the scene is cut over it', async () => {
    const scene = await show(backend);
    try {
      expect(scene.errors).toEqual([]);
      // The engine's container, in the layer of the part that is seen: here
      // all of it.
      const surface = scene.root.querySelector('video')!.parentElement!;
      const layer = surface.parentElement!;
      // Before the canvas in the tree and below it in the stack.
      expect(
        layer.compareDocumentPosition(scene.canvas) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(getComputedStyle(layer).zIndex).toBe('-1');
      expect(layer.getBoundingClientRect().toJSON()).toEqual(
        surface.getBoundingClientRect().toJSON(),
      );
      const at = surface.getBoundingClientRect();
      const origin = scene.canvas.getBoundingClientRect();
      expect({
        x: at.left - origin.left,
        y: at.top - origin.top,
        width: at.width,
        height: at.height,
      }).toEqual(BOX);
      // The canvas: empty inside the node, the background around it.
      expect(scene.pixel(240, 127), 'inside').toEqual([0, 0, 0, 0]);
      expect(scene.pixel(121, 61), 'rounded corner').toEqual([255, 0, 0, 255]);
      expect(scene.pixel(60, 127), 'left of it').toEqual([255, 0, 0, 255]);
      expect(scene.pixel(240, 230), 'below it').toEqual([255, 0, 0, 255]);
    } finally {
      scene.stop();
    }
    expect(document.querySelector('video'), 'after unmount').toBeNull();
  });

  test.runIf(plays)(
    'plays: the position advances and the page shows the clip',
    async () => {
      const scene = await show(backend, CLIP);
      try {
        const { player } = scene;
        await until(() => player.snapshot.state === 'playing', 'playing');
        const start = player.snapshot.position;
        await until(() => player.snapshot.position > start + 0.5, 'position');
        expect(scene.errors).toEqual([]);
        expect(player.snapshot.duration).toBeCloseTo(6, 0);
        const video = scene.root.querySelector('video')!;
        expect(video.videoWidth).toBe(160);
        expect(video.currentTime).toBeGreaterThan(0.5);
        // The opt-in media session, through the web host's own service.
        expect(navigator.mediaSession.metadata?.title).toBe(
          'Six seconds of green',
        );
        expect(navigator.mediaSession.playbackState).toBe('playing');
        // What the page shows: the clip's green through the cut, the scene's
        // red around it. Never the root's own blue: the scene covers it.
        const inside = await shown(scene.root, 240, 127);
        expect(inside[1], 'green inside').toBeGreaterThan(200);
        expect(inside[0], 'no red inside').toBeLessThan(60);
        expect(inside[2], 'no blue inside').toBeLessThan(60);
        const outside = await shown(scene.root, 60, 127);
        expect(outside[0], 'red outside').toBeGreaterThan(200);
        expect(outside[1], 'no green outside').toBeLessThan(60);
      } finally {
        scene.stop();
      }
    },
  );
});

describe.runIf(plays)('<Video> in a clipping parent', () => {
  test('the page shows the video only where the parent leaves it, and none while the parent is at alpha 0', async () => {
    const root = document.createElement('div');
    root.style.cssText = `position:relative;width:${WIDTH}px;height:${HEIGHT}px;background:#00f`;
    document.body.appendChild(root);
    const [alpha, setAlpha] = createSignal(1);
    let player: Player | undefined;
    const errors: unknown[] = [];
    let removeServices = () => {};
    const stop = startApp(
      webHost({ root, semantics: false, pointer: false }),
      (() => {
        removeServices = installServices({ videoPlayer: webVideo });
        // No colour anywhere: where the scene draws nothing, the page under
        // the canvas shows, so a video outside the parent would be seen.
        return (
          <view w={WIDTH} h={HEIGHT}>
            <view {...BOX} clipping alpha={alpha()}>
              {/* Scrolled up by half its height: the top half is cut off. */}
              <Video
                y={-BOX.height / 2}
                width={BOX.width}
                height={BOX.height}
                src={CLIP}
                autoplay
                onPlayer={(created) => {
                  player = created;
                  void created.setMuted(true);
                }}
                onError={(error) => errors.push(error)}
              />
            </view>
          </view>
        );
      }) as never,
      {
        renderer: {
          appWidth: WIDTH,
          appHeight: HEIGHT,
          devicePhysicalPixelRatio: 1,
        } as never,
      },
    );
    try {
      await until(() => player !== undefined || errors.length > 0, 'a player');
      expect(errors).toEqual([]);
      await until(() => player!.snapshot.state === 'playing', 'playing');
      const start = player!.snapshot.position;
      await until(() => player!.snapshot.position > start + 0.3, 'position');
      for (let i = 0; i < 6; i++) await frame();
      // In the parent: the clip's green.
      const inside = await shown(root, 240, BOX.y + 30);
      expect(inside[1], 'green in the parent').toBeGreaterThan(200);
      expect(inside[2], 'no blue in the parent').toBeLessThan(60);
      // Above the parent, where the node is but the parent cuts it off: the
      // page's own blue.
      const cut = await shown(root, 240, BOX.y - 20);
      expect(cut[2], 'blue above the parent').toBeGreaterThan(200);
      expect(cut[1], 'no green above the parent').toBeLessThan(60);

      // The parent faded out: the surface is hidden, and still plays.
      const layer = root.querySelector('video')!.parentElement!.parentElement!;
      setAlpha(0);
      await until(() => getComputedStyle(layer).display === 'none', 'hidden');
      expect(player!.snapshot.state).toBe('playing');
      setAlpha(1);
      await until(() => getComputedStyle(layer).display === 'block', 'shown');
    } finally {
      if (typeof stop === 'function') stop();
      removeServices();
      root.remove();
    }
  });

  test("nothing of the video is past the scene's edge", async () => {
    const root = document.createElement('div');
    root.style.cssText = `position:relative;width:${WIDTH}px;height:${HEIGHT}px;background:#00f`;
    document.body.appendChild(root);
    let player: Player | undefined;
    const errors: unknown[] = [];
    let removeServices = () => {};
    const stop = startApp(
      webHost({ root, semantics: false, pointer: false }),
      (() => {
        removeServices = installServices({ videoPlayer: webVideo });
        // Half of it past the scene's right edge, with no clipping parent:
        // a page sliding in from the right.
        return (
          <view w={WIDTH} h={HEIGHT}>
            <Video
              x={WIDTH - BOX.width / 2}
              y={BOX.y}
              width={BOX.width}
              height={BOX.height}
              src={CLIP}
              autoplay
              onPlayer={(created) => {
                player = created;
                void created.setMuted(true);
              }}
              onError={(error) => errors.push(error)}
            />
          </view>
        );
      }) as never,
      {
        renderer: {
          appWidth: WIDTH,
          appHeight: HEIGHT,
          devicePhysicalPixelRatio: 1,
        } as never,
      },
    );
    try {
      await until(() => player !== undefined || errors.length > 0, 'a player');
      expect(errors).toEqual([]);
      await until(() => player!.snapshot.state === 'playing', 'playing');
      const start = player!.snapshot.position;
      await until(() => player!.snapshot.position > start + 0.3, 'position');
      for (let i = 0; i < 6; i++) await frame();
      // The layer ends where the canvas does: the video neither shows
      // beside the scene nor widens the page.
      const canvas = root.querySelector('canvas')!.getBoundingClientRect();
      const layer = root
        .querySelector('video')!
        .parentElement!.parentElement!.getBoundingClientRect();
      expect(layer.left).toBe(canvas.right - BOX.width / 2);
      expect(layer.right, 'the layer ends at the canvas').toBe(canvas.right);
      expect(root.scrollWidth, 'nothing overflows the root').toBe(WIDTH);
      const inside = await shown(root, WIDTH - 30, BOX.y + BOX.height / 2);
      expect(inside[1], 'green in the scene').toBeGreaterThan(200);
    } finally {
      if (typeof stop === 'function') stop();
      removeServices();
      root.remove();
    }
  });
});

describe('the surface of a <Video>', () => {
  /** A scene with one `<Video>` at BOX and no source, in a root of its own. */
  async function still(options: { alpha?: () => number; tv?: boolean } = {}) {
    const root = document.createElement('div');
    root.style.cssText = `position:relative;width:${WIDTH}px;height:${HEIGHT}px`;
    document.body.appendChild(root);
    let ready = false;
    let removeServices = () => {};
    const stop = startApp(
      webHost({
        root,
        semantics: false,
        pointer: false,
        ...(options.tv && {
          viewport: (surface: HTMLElement) =>
            bindTVViewport(surface, WIDTH, HEIGHT),
        }),
      }),
      (() => {
        removeServices = installServices({ videoPlayer: webVideo });
        return (
          <view
            w={WIDTH}
            h={HEIGHT}
            alpha={options.alpha?.() ?? 1}
            transition={{ alpha: { duration: 400 } }}
          >
            <Video {...BOX} onPlayer={() => (ready = true)} />
          </view>
        );
      }) as never,
      {
        renderer: {
          appWidth: WIDTH,
          appHeight: HEIGHT,
          devicePhysicalPixelRatio: 1,
          resizable: options.tv === true,
        } as never,
      },
    );
    await until(() => ready, 'a player');
    const layer = root.querySelector('video')!.parentElement!.parentElement!;
    await until(() => layer.style.display === 'block', 'placed');
    return {
      root,
      layer,
      canvas: root.querySelector('canvas')!,
      stop() {
        if (typeof stop === 'function') stop();
        removeServices();
        root.remove();
      },
    };
  }

  test("stays on the node when a TV's stage is fitted again", async () => {
    const scene = await still({ tv: true });
    try {
      const place = () => {
        const stage = scene.canvas.getBoundingClientRect();
        const layer = scene.layer.getBoundingClientRect();
        const scale = stage.width / WIDTH;
        return {
          stage: [stage.left, stage.top, stage.width],
          x: (layer.left - stage.left) / scale,
          y: (layer.top - stage.top) / scale,
          width: layer.width / scale,
          height: layer.height / scale,
        };
      };
      const [left, top] = place().stage as [number, number];
      expect(place()).toEqual({ stage: [left, top, WIDTH], ...BOX });
      // Twice the size, letterboxed above and below.
      scene.root.style.width = WIDTH * 2 + 'px';
      scene.root.style.height = HEIGHT * 2 + 100 + 'px';
      for (let i = 0; i < 4; i++) await frame();
      expect(place()).toEqual({ stage: [left, top + 50, WIDTH * 2], ...BOX });
      // Letterboxed at the sides instead: the same size, moved.
      scene.root.style.width = WIDTH * 2 + 200 + 'px';
      scene.root.style.height = HEIGHT * 2 + 'px';
      for (let i = 0; i < 4; i++) await frame();
      expect(place()).toEqual({ stage: [left + 100, top, WIDTH * 2], ...BOX });
    } finally {
      scene.stop();
    }
  });

  test('shows while a parent fades out, and hides when it has', async () => {
    const [alpha, setAlpha] = createSignal(1);
    const scene = await still({ alpha });
    const shows = () => scene.layer.style.display === 'block';
    try {
      let begun = performance.now();
      setAlpha(0);
      await until(() => !shows(), 'hidden');
      expect(performance.now() - begun, 'not before it ends').toBeGreaterThan(
        300,
      );
      begun = performance.now();
      setAlpha(1);
      for (let i = 0; i < 4; i++) await frame();
      // A machine too slow for four frames in the fade proves nothing here.
      if (performance.now() - begun < 300)
        expect(shows(), 'shown as it fades in').toBe(true);
    } finally {
      scene.stop();
    }
  });
});

// Timers and intervals pending in the page, for the suite's idle case.
const pending = new Set<number>();
for (const kind of ['Timeout', 'Interval'] as const) {
  const set = window[`set${kind}`].bind(window) as typeof setTimeout;
  const clear = window[`clear${kind}`].bind(window) as typeof clearTimeout;
  (window as never as Record<string, unknown>)[`set${kind}`] = (
    callback: (...args: unknown[]) => void,
    ...rest: unknown[]
  ) => {
    const handle = set(
      (...args: unknown[]) => {
        if (kind === 'Timeout') pending.delete(handle);
        callback(...args);
      },
      ...(rest as [number]),
    ) as unknown as number;
    pending.add(handle);
    return handle;
  };
  (window as never as Record<string, unknown>)[`clear${kind}`] = (
    handle: number,
  ) => {
    pending.delete(handle);
    clear(handle);
  };
}

describe.runIf(plays)(
  'the browser engine passes the player conformance suite',
  () => {
    const containers: HTMLElement[] = [];
    const harness = {
      async create() {
        const container = document.createElement('div');
        container.style.cssText = 'width:160px;height:90px';
        document.body.append(container);
        containers.push(container);
        const player = webVideo.create({
          container,
          place() {},
          release() {},
        });
        await player.setMuted(true);
        return player;
      },
      source: { src: CLIP },
      missing: { src: new URL('./no-such-clip.webm', CLIP).href },
      missingCode: 'not-found' as const,
      elapse: (seconds: number) => wait(seconds * 1000),
      scheduled: () => pending.size,
      // A browser enters picture-in-picture only from a user's gesture: a
      // real click, sent by the browser driver, on a button that runs the
      // step.
      async gesture(action: () => Promise<void>) {
        const button = document.createElement('button');
        button.textContent = 'gesture';
        document.body.append(button);
        const done = new Promise<void>((resolve, reject) => {
          button.onclick = () => void action().then(resolve, reject);
        });
        try {
          await userEvent.click(button);
          await done;
        } finally {
          button.remove();
        }
      },
    };

    test('it has rate, and picture-in-picture where the browser has it', async () => {
      // Firefox has no picture-in-picture a page can ask for.
      const pip = server.browser === 'chromium';
      const player = await harness.create();
      try {
        expect(player.capabilities).toMatchObject({
          rate: true,
          pip,
          autoPip: false,
          backgroundAudio: false,
          volume: true,
          mute: true,
        });
        await player.setRate(2);
        await player.load(harness.source);
        const video = containers[0]!.querySelector('video')!;
        expect(video.playbackRate).toBe(2);
        if (pip) {
          // A click earlier in this page counts as a gesture for a few
          // seconds: wait it out.
          await until(
            () => !navigator.userActivation.isActive,
            'no gesture being handled',
          );
          // Not from a gesture: the browser refuses, and the player says so.
          await expect(player.enterPip()).rejects.toMatchObject({
            name: 'PlayerError',
            code: 'not-allowed',
          });
          expect(player.snapshot.pip).toBe(false);
          await harness.gesture(() => player.enterPip());
          await until(() => player.snapshot.pip, 'in picture-in-picture');
          expect(document.pictureInPictureElement).toBe(video);
          // The browser's own way out, not the player's.
          await document.exitPictureInPicture();
          await until(() => !player.snapshot.pip, 'out of picture-in-picture');
        } else {
          await expect(player.enterPip()).rejects.toMatchObject({
            name: 'CapabilityError',
            capability: 'pip',
          });
        }
        // Twice as fast: two seconds of the clip in about one.
        await player.play();
        await until(() => player.snapshot.state === 'playing', 'playing');
        const from = player.snapshot.position;
        const started = performance.now();
        await until(() => player.snapshot.position >= from + 2, 'two seconds');
        expect(performance.now() - started).toBeLessThan(1700);
      } finally {
        await player.dispose();
        for (const container of containers.splice(0)) container.remove();
      }
    });
    for (const c of playerConformance(harness))
      test(c.name, { timeout: 60000 }, async () => {
        try {
          await c.run();
        } finally {
          for (const container of containers.splice(0)) container.remove();
        }
      });
  },
);
