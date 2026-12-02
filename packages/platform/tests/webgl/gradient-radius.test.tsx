/**
 * A gradient is masked to the node's corner radius, however the two are
 * written: as props in either order, in a `style`, in `effects`, with a
 * number or an array of radii, or as `radius` inside the gradient's own
 * props. A gradient is the node's shader, so before this the radius was
 * dropped and the gradient drew a square (or, written before
 * `borderRadius`, nothing at all).
 *
 * Read from the canvas of both browser backends, WebGL and Canvas 2D: a
 * rounded corner shows the cleared background, the centre shows the
 * gradient.
 *
 *   pnpm test:webgl
 */
import { describe, expect, test } from 'vitest';
import { createSignal } from 'solid-js';
import { startApp } from '@solid-multiplatform/platform/host';
import { webHost } from '@solid-multiplatform/platform/host/web';
import { canvasHost } from '../../src/hosts/canvas';

const BLUE = 0x0000ffff;
const GREEN = 0x00ff00ff;
/** A new object each time: a node never shares its gradient with another. */
const linear = () => ({ colors: [GREEN, BLUE], stops: [0, 1], angle: 0 });
const radial = () => ({
  colors: [GREEN, BLUE],
  stops: [0, 1],
  w: 60,
  h: 60,
});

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

const WIDTH = 900;
const HEIGHT = 340;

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
    scene as never,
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
  const settle = async () => {
    for (let i = 0; i < 12; i++) await frame();
  };
  await settle();
  return {
    pixel,
    settle,
    stop() {
      if (typeof stop === 'function') stop();
      root.remove();
    },
  };
}

/** The box at `x`, `y` is a 100 x 100 gradient with 40-unit corners. */
function expectRounded(
  pixel: (x: number, y: number) => number[],
  x: number,
  y: number,
  name: string,
) {
  // Inside the box but outside a 40-unit corner arc: the background.
  for (const [cx, cy] of [
    [3, 3],
    [96, 3],
    [3, 96],
    [96, 96],
  ] as const) {
    expect(
      pixel(x + cx, y + cy)[3],
      `${name}: corner ${cx},${cy}`,
    ).toBeLessThan(30);
  }
  // The centre and the middle of each edge are the gradient, fully opaque.
  for (const [cx, cy] of [
    [50, 50],
    [50, 2],
    [50, 97],
    [2, 50],
    [97, 50],
  ] as const) {
    const p = pixel(x + cx, y + cy);
    expect(p[3], `${name}: inside ${cx},${cy}`).toBeGreaterThan(240);
    expect(p[1]! + p[2]!, `${name}: gradient at ${cx},${cy}`).toBeGreaterThan(
      200,
    );
  }
}

describe.each(['webgl', 'canvas'] as const)('%s backend', (backend) => {
  test('a linear gradient is masked to the corner radius in every form it can be written', async () => {
    const scene = await draw(backend, () => (
      <view width={WIDTH} height={HEIGHT}>
        {/* borderRadius, then the gradient: how an app usually writes it. */}
        <view
          x={0}
          y={0}
          width={100}
          height={100}
          borderRadius={40}
          linearGradient={linear()}
        />
        {/* The gradient, then borderRadius: this drew nothing at all. */}
        <view
          x={110}
          y={0}
          width={100}
          height={100}
          linearGradient={linear()}
          borderRadius={40}
        />
        <view
          x={220}
          y={0}
          style={{
            width: 100,
            height: 100,
            borderRadius: 40,
            linearGradient: linear(),
          }}
        />
        <view
          x={330}
          y={0}
          style={{
            width: 100,
            height: 100,
            linearGradient: linear(),
            borderRadius: 40,
          }}
        />
        <view
          x={440}
          y={0}
          width={100}
          height={100}
          effects={{ linearGradient: linear(), borderRadius: 40 }}
        />
        <view
          x={550}
          y={0}
          width={100}
          height={100}
          effects={{ linearGradient: linear(), borderRadius: [40, 40, 40, 40] }}
        />
        <view
          x={660}
          y={0}
          width={100}
          height={100}
          effects={{ linearGradient: linear(), rounded: { radius: 40 } }}
        />
        <view
          x={770}
          y={0}
          width={100}
          height={100}
          linearGradient={{ ...linear(), radius: 40 } as never}
        />
        {/* An array of radii as a prop, and `rounded`, the prop's other name. */}
        <view
          x={0}
          y={120}
          width={100}
          height={100}
          borderRadius={[40, 40, 40, 40]}
          linearGradient={linear()}
        />
        <view
          x={110}
          y={120}
          width={100}
          height={100}
          rounded={40}
          linearGradient={linear()}
        />
      </view>
    ));
    try {
      const forms = [
        'borderRadius then linearGradient',
        'linearGradient then borderRadius',
        'style, radius first',
        'style, gradient first',
        'effects, number',
        'effects, array',
        'effects, rounded object',
        'radius in the gradient props',
      ];
      forms.forEach((name, i) => expectRounded(scene.pixel, i * 110, 0, name));
      expectRounded(
        scene.pixel,
        0,
        120,
        'borderRadius array then linearGradient',
      );
      expectRounded(scene.pixel, 110, 120, 'rounded then linearGradient');
    } finally {
      scene.stop();
    }
  });

  test('a radial gradient is masked to the corner radius in every form', async () => {
    const scene = await draw(backend, () => (
      <view width={WIDTH} height={HEIGHT}>
        <view
          x={0}
          y={0}
          width={100}
          height={100}
          borderRadius={40}
          radialGradient={radial()}
        />
        <view
          x={110}
          y={0}
          width={100}
          height={100}
          radialGradient={radial()}
          borderRadius={40}
        />
        <view
          x={220}
          y={0}
          style={{
            width: 100,
            height: 100,
            borderRadius: 40,
            radialGradient: radial(),
          }}
        />
        <view
          x={330}
          y={0}
          width={100}
          height={100}
          effects={{ radialGradient: radial(), borderRadius: 40 }}
        />
        <view
          x={440}
          y={0}
          width={100}
          height={100}
          effects={{ radialGradient: radial(), borderRadius: [40, 40, 40, 40] }}
        />
        <view
          x={550}
          y={0}
          width={100}
          height={100}
          radialGradient={{ ...radial(), radius: 40 } as never}
        />
      </view>
    ));
    try {
      [
        'borderRadius then radialGradient',
        'radialGradient then borderRadius',
        'style',
        'effects, number',
        'effects, array',
        'radius in the gradient props',
      ].forEach((name, i) => expectRounded(scene.pixel, i * 110, 0, name));
    } finally {
      scene.stop();
    }
  });

  test('each corner takes its own radius, and a square gradient stays square', async () => {
    const scene = await draw(backend, () => (
      <view width={WIDTH} height={HEIGHT}>
        {/* Top-left only, as a sheet rounds one side. */}
        <view
          x={0}
          y={0}
          width={100}
          height={100}
          borderRadius={[40, 0, 0, 0]}
          linearGradient={linear()}
        />
        {/* Bottom-right only. */}
        <view
          x={110}
          y={0}
          width={100}
          height={100}
          borderRadius={[0, 0, 40, 0]}
          radialGradient={radial()}
        />
        <view
          x={220}
          y={0}
          width={100}
          height={100}
          linearGradient={linear()}
        />
        <view
          x={330}
          y={0}
          width={100}
          height={100}
          radialGradient={radial()}
        />
      </view>
    ));
    try {
      const alpha = (x: number, y: number) => scene.pixel(x, y)[3]!;
      // Linear, top-left rounded: that corner is clear, the other three drawn.
      expect(alpha(3, 3)).toBeLessThan(30);
      expect(alpha(96, 3)).toBeGreaterThan(240);
      expect(alpha(96, 96)).toBeGreaterThan(240);
      expect(alpha(3, 96)).toBeGreaterThan(240);
      // Radial, bottom-right rounded.
      expect(alpha(110 + 96, 96)).toBeLessThan(30);
      expect(alpha(110 + 3, 3)).toBeGreaterThan(240);
      expect(alpha(110 + 96, 3)).toBeGreaterThan(240);
      expect(alpha(110 + 3, 96)).toBeGreaterThan(240);
      // No radius: every corner pixel is drawn, to the very edge.
      for (const x of [220, 330]) {
        for (const [cx, cy] of [
          [0, 0],
          [99, 0],
          [0, 99],
          [99, 99],
        ] as const) {
          expect(
            alpha(x + cx, cy),
            `square at ${x}: ${cx},${cy}`,
          ).toBeGreaterThan(240);
        }
      }
    } finally {
      scene.stop();
    }
  });

  test('a radius written after render rounds the gradient, and a gradient written again keeps it', async () => {
    const [radius, setRadius] = createSignal(0);
    const [colors, setColors] = createSignal([GREEN, BLUE]);
    const scene = await draw(backend, () => (
      <view width={WIDTH} height={HEIGHT}>
        <view
          x={0}
          y={0}
          width={100}
          height={100}
          borderRadius={radius()}
          linearGradient={{ colors: colors(), stops: [0, 1], angle: 0 }}
        />
      </view>
    ));
    try {
      const alpha = (x: number, y: number) => scene.pixel(x, y)[3]!;
      expect(alpha(3, 3)).toBeGreaterThan(240);

      setRadius(40);
      await scene.settle();
      expectRounded(scene.pixel, 0, 0, 'radius written after render');

      // New colours make a new gradient shader: it takes the node's radius.
      setColors([BLUE, GREEN]);
      await scene.settle();
      expectRounded(scene.pixel, 0, 0, 'gradient written after the radius');
      // The colours did change: the top is blue now.
      expect(scene.pixel(50, 4)[2]).toBeGreaterThan(200);

      setRadius(0);
      await scene.settle();
      expect(alpha(3, 3)).toBeGreaterThan(240);
    } finally {
      scene.stop();
    }
  });

  // The WebGL programs have room for 9 colours, 8 with the mask (the
  // renderer's tests/gradient-uniforms.test.mjs holds the count): one colour
  // too many still links and draws, without the last colour.
  test('a gradient with more colours than its program holds still draws', async () => {
    const colors = [
      GREEN,
      BLUE,
      GREEN,
      BLUE,
      GREEN,
      BLUE,
      GREEN,
      BLUE,
      GREEN,
      BLUE,
    ];
    const scene = await draw(backend, () => (
      <view width={WIDTH} height={HEIGHT}>
        <view
          x={0}
          y={0}
          width={100}
          height={100}
          borderRadius={40}
          linearGradient={{ colors: colors.slice(0, 9), angle: 0 } as never}
        />
        <view
          x={110}
          y={0}
          width={100}
          height={100}
          borderRadius={40}
          radialGradient={{ colors: colors.slice(0, 9), w: 60, h: 60 } as never}
        />
        <view
          x={220}
          y={0}
          width={100}
          height={100}
          linearGradient={{ colors, angle: 0 } as never}
        />
      </view>
    ));
    try {
      expectRounded(scene.pixel, 0, 0, 'nine colours, linear');
      expectRounded(scene.pixel, 110, 0, 'nine colours, radial');
      expect(scene.pixel(270, 50)[3]).toBeGreaterThan(240);
    } finally {
      scene.stop();
    }
  });

  // On Canvas 2D the values a gradient computes are shared by nodes with the
  // same props and size. The second such node used to adopt an empty set,
  // throw while drawing, and take the rest of the frame with it.
  test('two nodes with the same gradient both draw, and so does what follows them', async () => {
    const scene = await draw(backend, () => (
      <view width={WIDTH} height={HEIGHT}>
        <view x={0} y={0} width={100} height={100} linearGradient={linear()} />
        <view
          x={110}
          y={0}
          width={100}
          height={100}
          linearGradient={linear()}
        />
        <view
          x={220}
          y={0}
          width={100}
          height={100}
          radialGradient={radial()}
        />
        <view
          x={330}
          y={0}
          width={100}
          height={100}
          radialGradient={radial()}
        />
        <view x={440} y={0} width={100} height={100} color={0xff0000ff} />
      </view>
    ));
    try {
      for (const x of [0, 110, 220, 330]) {
        const p = scene.pixel(x + 50, 50);
        expect(p[3], `gradient at ${x}`).toBeGreaterThan(240);
        expect(p[1]! + p[2]!, `gradient at ${x}`).toBeGreaterThan(200);
      }
      expect(scene.pixel(490, 50)[0]).toBeGreaterThan(240);
    } finally {
      scene.stop();
    }
  });
});
