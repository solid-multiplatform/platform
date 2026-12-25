/**
 * Culling is by the window a node's content can paint in, not by the node's
 * own box. A node that clips takes its subtree with it when its box leaves
 * the window; a node that does not clip may carry children painting past
 * its own box (a touch scroller's translated box is the everyday case), and
 * those children stay visible inside the clipping ancestor's window.
 *
 * Regression test for a rail flung to its end that vanished at rest: its
 * own (viewport-wide) box had moved fully outside the window while its
 * visible children sat past the box's end. Ported from origin/motion-lab-
 * night cca8027b (WebGL), with the same scene on the Canvas backend.
 *
 * Runs in Vitest browser mode against the real renderers and reads the
 * frame's pixels (`preserveDrawingBuffer` keeps WebGL's readable).
 */
import * as v from 'vitest';
import {
  CanvasRenderer,
  CanvasTextRenderer,
  RendererMain as CanvasRendererMain,
} from '@solid-multiplatform/renderer/canvas';

// Before the renderer exists: keep the drawing buffer so pixels can be read.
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

const { render, renderer, settle } = await import('./setup.js');
type ElementNode = import('@solid-multiplatform/platform').ElementNode;

const WINDOW = { x: 100, y: 100, w: 300, h: 200 };
const RED = 0xcc0000ff;
const BLUE = 0x0000ccff;
const GREEN = 0x00aa00ff;

type Pixel = (x: number, y: number) => ArrayLike<number>;

/** The WebGL canvas, as a scene-unit pixel probe. */
function webglPixels(): Pixel {
  const canvas = renderer.canvas as HTMLCanvasElement;
  const gl = (canvas.getContext('webgl2') ??
    canvas.getContext('webgl')) as WebGLRenderingContext;
  const scale = canvas.width / renderer.settings.appWidth;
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
    return out;
  };
}

/** Whether any pixel in a scene-unit box matches `color`'s RGB. */
function boxHasColor(
  pixel: Pixel,
  box: { x: number; y: number; w: number; h: number },
  color: number,
): boolean {
  const r = (color >>> 24) & 0xff;
  const g = (color >>> 16) & 0xff;
  const b = (color >>> 8) & 0xff;
  for (let y = box.y + 4; y < box.y + box.h - 4; y += 8) {
    for (let x = box.x + 4; x < box.x + box.w - 4; x += 8) {
      const p = pixel(x, y);
      if (
        Math.abs(p[0]! - r) < 12 &&
        Math.abs(p[1]! - g) < 12 &&
        Math.abs(p[2]! - b) < 12
      )
        return true;
    }
  }
  return false;
}

// The scroller's own box is dragged fully past the window's left edge,
// beyond any bounds margin, as the touch engine leaves a rail flung to its
// end; two of its absolutely placed children land inside the window.
const SCROLLER_X = -WINDOW.w - 3000;
const RED_AT = { x: WINDOW.x + 40, y: WINDOW.y + 40, w: 80, h: 60 };
const BLUE_AT = { x: WINDOW.x + 200, y: WINDOW.y + 110, w: 80, h: 60 };

v.describe('WebGL', () => {
  v.test(
    'a translated non-clipping container keeps its in-window children visible',
    { timeout: 60000 },
    async () => {
      let container!: ElementNode;
      const dispose = render(() => (
        <view>
          <view
            x={WINDOW.x}
            y={WINDOW.y}
            width={WINDOW.w}
            height={WINDOW.h}
            clipping
            color={0x101014ff}
          >
            <view
              ref={(node: ElementNode) => {
                container = node;
              }}
              x={SCROLLER_X}
              y={0}
              width={WINDOW.w}
              height={WINDOW.h}
            >
              <view
                x={-SCROLLER_X + 40}
                y={40}
                width={80}
                height={60}
                color={RED}
              />
              <view
                x={-SCROLLER_X + 200}
                y={110}
                width={80}
                height={60}
                color={BLUE}
              />
              <view x={20} y={40} width={80} height={60} color={GREEN} />
            </view>
          </view>
        </view>
      )) as unknown as () => void;
      try {
        // Written again as the engine writes it, then a clean pass.
        container.x = SCROLLER_X;
        await settle();
        await settle();

        const pixel = webglPixels();
        v.expect(
          boxHasColor(pixel, RED_AT, RED),
          'the child inside the window stays drawn after its non-clipping parent left it',
        ).toBe(true);
        v.expect(boxHasColor(pixel, BLUE_AT, BLUE)).toBe(true);
        // The child left in the parent's box is outside the window.
        v.expect(
          boxHasColor(
            pixel,
            { x: WINDOW.x + 4, y: WINDOW.y + 40, w: 60, h: 60 },
            GREEN,
          ),
        ).toBe(false);
      } finally {
        dispose();
      }
    },
  );

  v.test(
    'a translated clipping container still culls its subtree',
    { timeout: 60000 },
    async () => {
      let container!: ElementNode;
      const dispose = render(() => (
        <view>
          <view
            x={WINDOW.x}
            y={WINDOW.y}
            width={WINDOW.w}
            height={WINDOW.h}
            clipping
            color={0x101014ff}
          >
            {/* This one clips: its box leaving the window closes the window
                for everything below it. */}
            <view
              ref={(node: ElementNode) => {
                container = node;
              }}
              x={SCROLLER_X}
              y={0}
              width={WINDOW.w}
              height={WINDOW.h}
              clipping
            >
              <view
                x={-SCROLLER_X + 40}
                y={40}
                width={80}
                height={60}
                color={RED}
              />
            </view>
          </view>
        </view>
      )) as unknown as () => void;
      try {
        container.x = SCROLLER_X;
        await settle();
        await settle();
        v.expect(
          boxHasColor(webglPixels(), RED_AT, RED),
          'a clipping node out of bounds keeps its subtree culled',
        ).toBe(false);
      } finally {
        dispose();
      }
    },
  );
});

v.describe('Canvas', () => {
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));

  /** The same scene on the Canvas backend, built on the renderer directly. */
  async function scene(scrollerClips: boolean) {
    const target = document.body.appendChild(document.createElement('div'));
    const canvasRenderer = new CanvasRendererMain(
      {
        appWidth: 640,
        appHeight: 360,
        devicePhysicalPixelRatio: 1,
        numImageWorkers: 0,
        renderEngine: CanvasRenderer,
        fontEngines: [CanvasTextRenderer],
      } as never,
      target,
    );
    const create = (props: Record<string, unknown>) =>
      canvasRenderer.createNode(props as never);
    create({ w: 640, h: 360, color: 0x000000ff, parent: canvasRenderer.root });
    const clipNode = create({
      ...WINDOW,
      clipping: true,
      color: 0x101014ff,
      parent: canvasRenderer.root,
    });
    const scroller = create({
      x: 0,
      y: 0,
      w: WINDOW.w,
      h: WINDOW.h,
      color: 0,
      clipping: scrollerClips,
      parent: clipNode,
    });
    create({ x: 40, y: 40, w: 80, h: 60, color: RED, parent: scroller });
    create({ x: 200, y: 110, w: 80, h: 60, color: BLUE, parent: scroller });
    // Drawn in place first, then the scroller moves out and its children
    // move back in, as a scroll writes them.
    for (let i = 0; i < 3; i++) await frame();
    scroller.x = SCROLLER_X;
    for (const child of [
      ...(scroller as never as { children: { x: number }[] }).children,
    ])
      child.x -= SCROLLER_X;
    for (let i = 0; i < 4; i++) await frame();
    const context = canvasRenderer.canvas.getContext('2d')!;
    const pixel: Pixel = (x, y) => context.getImageData(x, y, 1, 1).data;
    return {
      pixel,
      dispose() {
        canvasRenderer.destroy();
        target.remove();
      },
    };
  }

  v.test(
    'a translated non-clipping container keeps its in-window children visible',
    async () => {
      const { pixel, dispose } = await scene(false);
      try {
        v.expect(boxHasColor(pixel, RED_AT, RED)).toBe(true);
        v.expect(boxHasColor(pixel, BLUE_AT, BLUE)).toBe(true);
      } finally {
        dispose();
      }
    },
  );

  v.test(
    'a translated clipping container still culls its subtree',
    async () => {
      const { pixel, dispose } = await scene(true);
      try {
        v.expect(boxHasColor(pixel, RED_AT, RED)).toBe(false);
        v.expect(boxHasColor(pixel, BLUE_AT, BLUE)).toBe(false);
      } finally {
        dispose();
      }
    },
  );
});
