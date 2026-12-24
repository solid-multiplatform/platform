/**
 * A framework icon on the real renderers: the PNG is loaded from the base
 * the app's settings name, drawn at the node's size and tinted by its
 * colour. Read from the canvas of both browser backends.
 *
 *   pnpm test:webgl
 */
import { describe, expect, test, vi } from 'vitest';
import { createComponent } from 'solid-js';
import { startApp } from '@solid-multiplatform/platform/host';
import { webHost } from '@solid-multiplatform/platform/host/web';
import {
  CloseIcon,
  IconImage,
  Svg,
} from '@solid-multiplatform/platform/primitives';
import { WebPlatform } from '@solid-multiplatform/renderer/platform';
import { AppScope } from '../../src/app/context';
import { canvasHost } from '../../src/hosts/canvas';

// The package's own files, served by the test server: what a build stages.
const base = new URL('../../assets/icons/png', import.meta.url).href;

const RED = 0xff0000ff;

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

/** A pixel reader for the canvas of the app in `root`, in scene units. */
function pixels(root: HTMLElement, backend: 'webgl' | 'canvas') {
  const canvas = root.querySelector('canvas')!;
  const scale = canvas.width / 400;
  if (backend === 'webgl') {
    const gl = (canvas.getContext('webgl2') ??
      canvas.getContext('webgl')) as WebGLRenderingContext;
    return (x: number, y: number) => {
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
  }
  const context = canvas.getContext('2d')!;
  return (x: number, y: number) => [
    ...context.getImageData(Math.round(x * scale), Math.round(y * scale), 1, 1)
      .data,
  ];
}

describe.each(['webgl', 'canvas'] as const)('%s backend', (backend) => {
  // An inline document reaches the renderer as a percent-encoded data: URL
  // (svgDataUrl), which WebGL used to decode with atob, and fail.
  test('an inline SVG document is drawn', async () => {
    const root = document.createElement('div');
    root.style.cssText = 'width:400px;height:200px';
    document.body.appendChild(root);
    const options = { root, semantics: false, pointer: false };
    const square =
      '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16">' +
      '<rect width="16" height="16" fill="#00ff00"/></svg>';
    // WebGL rasterizes an SVG itself (loadSvg): its document never goes to
    // createImageBitmap as a blob, which no browser decodes (a rejected
    // decode used to reach the <img> fallback, which hid the routing).
    const decodes = vi.spyOn(WebPlatform.prototype, 'createImageBitmap');
    const stop = startApp(
      backend === 'webgl'
        ? webHost(options)
        : canvasHost(options, { numImageWorkers: 0 }),
      () => (
        <view width={400} height={200}>
          <Svg source={square} x={100} y={50} width={64} height={64} />
        </view>
      ),
      {
        renderer: {
          appWidth: 400,
          appHeight: 200,
          devicePhysicalPixelRatio: 1,
        } as never,
      },
    );
    try {
      const pixel = pixels(root, backend);
      await vi.waitFor(
        () => {
          const centre = pixel(132, 82);
          expect(centre[3]).toBeGreaterThan(200);
          expect(centre[1]).toBeGreaterThan(200);
          expect(centre[0]).toBeLessThan(60);
        },
        { timeout: 10_000, interval: 50 },
      );
      const svgBlobs = decodes.mock.calls.filter(
        ([source]) =>
          source instanceof Blob && source.type.startsWith('image/svg'),
      );
      expect(svgBlobs, 'SVG blobs sent to createImageBitmap').toEqual([]);
    } finally {
      decodes.mockRestore();
      if (typeof stop === 'function') stop();
      root.remove();
    }
  });

  test('an icon is loaded from the settings base, sized and tinted', async () => {
    const root = document.createElement('div');
    root.style.cssText = 'width:400px;height:200px';
    document.body.appendChild(root);
    const options = { root, semantics: false, pointer: false };
    const stop = startApp(
      backend === 'webgl'
        ? webHost(options)
        : canvasHost(options, { numImageWorkers: 0 }),
      () =>
        createComponent(AppScope.Provider, {
          value: { plugins: {}, icons: base },
          get children() {
            return (
              <view width={400} height={200}>
                {/* 96 units: one scene unit per pixel of the file. */}
                <CloseIcon size={96} color={RED} />
                {/* The same file at a quarter of the size, untinted. */}
                <IconImage name="close" size={24} x={120} />
              </view>
            );
          },
        }),
      {
        renderer: {
          appWidth: 400,
          appHeight: 200,
          devicePhysicalPixelRatio: 1,
        } as never,
      },
    );
    try {
      const canvas = root.querySelector('canvas')!;
      const scale = canvas.width / 400;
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
      // The two strokes of the × cross at the centre: red there once the
      // file has loaded, since the white artwork takes the node's colour.
      await vi.waitFor(
        () => {
          const centre = pixel(48, 48);
          expect(centre[3]).toBeGreaterThan(200);
          expect(centre[0]).toBeGreaterThan(200);
          expect(centre[1]).toBeLessThan(60);
          expect(centre[2]).toBeLessThan(60);
        },
        { timeout: 10_000, interval: 50 },
      );
      // The artwork is the × alone: its corners and the middle of each edge
      // are empty.
      for (const [x, y] of [
        [4, 4],
        [92, 4],
        [4, 92],
        [92, 92],
        [48, 6],
        [6, 48],
      ] as const) {
        expect(pixel(x, y)[3], `empty at ${x},${y}`).toBeLessThan(30);
      }
      // A stroke runs along the diagonal: a point on it is drawn.
      expect(pixel(32, 32)[3]).toBeGreaterThan(200);
      // The small copy is the same artwork, white: its centre is drawn and
      // its corner is not.
      const small = pixel(132, 12);
      expect(small[3]).toBeGreaterThan(120);
      expect(small[1]).toBeGreaterThan(120);
      expect(pixel(121, 1)[3]).toBeLessThan(30);
    } finally {
      if (typeof stop === 'function') stop();
      root.remove();
    }
  });
});
