/**
 * A `cutout` node erases the scene inside its box, so that what is behind
 * the canvas (a video surface) shows through a screen with an opaque
 * background. `holePunch` cannot do that: it only empties its own node.
 *
 * Read from the canvas of both browser backends, WebGL and Canvas 2D: alpha
 * 0 inside the cut, the background around it, and a node painted after the
 * cut drawn over it as usual.
 *
 *   pnpm test:webgl
 */
import { describe, expect, test } from 'vitest';
import { startApp } from '@solid-multiplatform/platform/host';
import { webHost } from '@solid-multiplatform/platform/host/web';
import { Cutout as WebGlCutout } from '@solid-multiplatform/renderer/shaders';
import { Cutout as CanvasCutout } from '@solid-multiplatform/renderer/canvas/shaders';
import { canvasHost } from '../../src/hosts/canvas';
import { renderer } from '../../src/core/lightningInit';

const RED = 0xff0000ff;
const BLUE = 0x0000ffff;
const WHITE = 0xffffffff;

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

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));

const WIDTH = 300;
const HEIGHT = 200;

type Backend = 'webgl' | 'canvas';

/** Start `scene` on the backend's host and hand back a pixel reader. */
async function draw(backend: Backend, scene: () => unknown) {
  const root = document.createElement('div');
  root.style.cssText = `width:${WIDTH}px;height:${HEIGHT}px`;
  document.body.appendChild(root);
  const options = { root, semantics: false, pointer: false };
  const stop = startApp(
    backend === 'webgl'
      ? webHost(options)
      : canvasHost(options, { numImageWorkers: 0 }),
    (() => {
      // The type is not one of the host's defaults: an app that never shows
      // a video compiles nothing for it. Registered before the first node.
      type Types = { registerShaderType(name: string, type: unknown): void };
      if (backend === 'webgl')
        (renderer as unknown as Types).registerShaderType(
          'cutout',
          WebGlCutout,
        );
      else
        (
          renderer as unknown as { stage: { shManager: Types } }
        ).stage.shManager.registerShaderType('cutout', CanvasCutout);
      expect(renderer.capabilities.effects).toContain('cutout');
      return scene();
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
  const scale = canvas.width / WIDTH;
  let pixel: (x: number, y: number) => number[];
  if (backend === 'webgl') {
    const gl = (canvas.getContext('webgl2') ??
      canvas.getContext('webgl')) as WebGLRenderingContext;
    pixel = (x, y) => {
      const out = new Uint8Array(4);
      gl.readPixels(
        Math.round(x * scale),
        canvas.height - 1 - Math.round(y * scale),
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
    pixel = (x, y) => [
      ...context.getImageData(
        Math.round(x * scale),
        Math.round(y * scale),
        1,
        1,
      ).data,
    ];
  }
  for (let i = 0; i < 12; i++) await frame();
  return {
    pixel,
    stop() {
      if (typeof stop === 'function') stop();
      root.remove();
    },
  };
}

describe.each(['webgl', 'canvas'] as const)('cutout on %s', (backend) => {
  test('erases what was painted before it, and nothing else', async () => {
    const scene = await draw(backend, () => (
      <view w={WIDTH} h={HEIGHT} color={RED}>
        <view w={WIDTH} h={HEIGHT} color={RED}>
          <view
            x={40}
            y={30}
            w={120}
            h={80}
            color={WHITE}
            shader={['cutout', {}]}
          />
        </view>
        <view x={140} y={90} w={40} h={40} color={BLUE} />
      </view>
    ));
    try {
      // Inside the cut: both backgrounds are gone, colour and alpha.
      expect(scene.pixel(100, 70), 'inside').toEqual([0, 0, 0, 0]);
      expect(scene.pixel(41, 31), 'inside, by the corner').toEqual([
        0, 0, 0, 0,
      ]);
      // Around it: untouched.
      for (const [x, y] of [
        [20, 70],
        [100, 15],
        [100, 125],
        [180, 50],
        [38, 28],
      ] as const)
        expect(scene.pixel(x, y), `outside ${x},${y}`).toEqual([
          255, 0, 0, 255,
        ]);
      // Painted after the cut: over it, as any node.
      expect(scene.pixel(150, 100), 'a later node').toEqual([0, 0, 255, 255]);
    } finally {
      scene.stop();
    }
  });

  test('follows a corner radius', async () => {
    const scene = await draw(backend, () => (
      <view w={WIDTH} h={HEIGHT} color={RED}>
        <view
          x={40}
          y={30}
          w={120}
          h={80}
          color={WHITE}
          shader={['cutout', { radius: 30 }]}
        />
      </view>
    ));
    try {
      expect(scene.pixel(100, 70)[3], 'centre').toBe(0);
      // Inside the box, outside the 30-unit corner arcs: the background.
      for (const [x, y] of [
        [43, 33],
        [156, 33],
        [43, 106],
        [156, 106],
      ] as const)
        expect(scene.pixel(x, y), `corner ${x},${y}`).toEqual([255, 0, 0, 255]);
    } finally {
      scene.stop();
    }
  });

  test('is as strong as the node is opaque', async () => {
    const scene = await draw(backend, () => (
      <view w={WIDTH} h={HEIGHT} color={RED}>
        <view
          x={40}
          y={30}
          w={120}
          h={80}
          alpha={0.5}
          color={WHITE}
          shader={['cutout', {}]}
        />
      </view>
    ));
    try {
      const alpha = scene.pixel(100, 70)[3]!;
      expect(alpha, 'half erased').toBeGreaterThan(120);
      expect(alpha, 'half erased').toBeLessThan(136);
    } finally {
      scene.stop();
    }
  });
});
