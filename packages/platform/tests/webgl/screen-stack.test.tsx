// ScreenStack on the WebGL renderer (motion-core-12): what is painted, frame
// by frame, while screens change. A push and a pop end exactly at rest with
// one screen mounted, the window is covered in every frame of them, and no
// frame is drawn once they have settled.
import { onCleanup } from 'solid-js';
import { afterEach, expect, test, vi } from 'vitest';
import type { RendererMain } from '@solid-multiplatform/renderer';
import {
  createRenderer,
  type ElementNode,
} from '@solid-multiplatform/platform';
import {
  createScreenHistory,
  HostScope,
  ScreenStack,
  type ScreenHistory,
} from '@solid-multiplatform/platform/app';
import { createMemoryHistory } from '../../src/core/history';
import {
  motion,
  resetMotion,
  setMotion,
  type MotionSpec,
  type ScreenMotion,
} from '../../src/core/motion/tokens';
import {
  setCapabilities,
  type PlatformTarget,
} from '../../src/sdk/capabilities';

const W = 1920;
/** Each screen's colour: its red says which one a pixel shows. */
const COLORS: Record<string, number> = {
  '/a': 0xff4000ff,
  '/b': 0x20c040ff,
  '/c': 0x2040ffff,
};

// A renderer of its own, not setup.ts's: a strip of the window, its full width
// and 16 units high, drawn at a quarter size. Every frame here is read back,
// and a read costs the software GPU, which the tabs of all files share, in
// proportion to the canvas (28 s of CPU for this file at 1080 high, 1 s
// without the reads): it held up the timed tests of other files.
const container = document.createElement('div');
document.body.appendChild(container);
const created = createRenderer(
  { appWidth: W, appHeight: 16, devicePhysicalPixelRatio: 0.25 },
  container,
);
const render = created.render;
const renderer = created.renderer as RendererMain;
let frameCount = 0;
renderer.on('frameTick', () => void frameCount++);
/** Waits until no frame is requested for two display frames in a row. */
async function settle(): Promise<void> {
  for (let quiet = 0; quiet < 2; ) {
    await nextFrame();
    quiet = renderer.frameRequested ? 0 : quiet + 1;
  }
}

const canvas = renderer.canvas;
const gl = (canvas.getContext('webgl2') ??
  canvas.getContext('webgl')) as WebGLRenderingContext;
type Pixel = [number, number, number, number];
/** What the frame just drawn shows every 96 units across. */
function readRow(): Pixel[] {
  const { width, height } = canvas;
  const out = new Uint8Array(width * 4);
  gl.readPixels(0, height >> 1, width, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
  const row: Pixel[] = [];
  for (let x = 0; x <= W; x += 96) {
    const at = Math.min(width - 1, Math.round((x * width) / W)) * 4;
    row.push([out[at]!, out[at + 1]!, out[at + 2]!, out[at + 3]!]);
  }
  return row;
}
/** The clear colour: nothing covers the window there. */
const uncovered = ([r, g, b, a]: readonly number[]) => r + g + b + a === 0;

interface Frame {
  screens: { path: string; x: number; alpha: number; dim?: number }[];
  /** Every 96 units across the window, both edges included. */
  row: Pixel[];
}

function scene() {
  let screens!: ScreenHistory<undefined>;
  let holder!: ElementNode;
  function App() {
    screens = createScreenHistory<undefined>({
      capture: () => undefined,
      restore: () => undefined,
      fallbackPath: '/a',
    });
    onCleanup(screens.dispose);
    return (
      <view ref={holder}>
        <ScreenStack history={screens}>
          {(entry) => (
            <view
              id={entry.path}
              autofocus
              width={W}
              height={1080}
              color={COLORS[entry.path]}
            />
          )}
        </ScreenStack>
      </view>
    );
  }
  const dispose = render(() => (
    <HostScope.Provider value={{ history: createMemoryHistory('/a') }}>
      <App />
    </HostScope.Provider>
  ));
  const stack = holder.children[0] as ElementNode;
  const layers = () =>
    stack.children.map((layer) => {
      const lng = layer.lng as unknown as { translateX: number; alpha: number };
      const dim = layer.children[1] as ElementNode | undefined;
      return {
        path: (layer.children[0] as ElementNode).id as string,
        x: lng.translateX,
        alpha: lng.alpha,
        dim: dim?.rendered
          ? (dim.lng as unknown as { alpha: number }).alpha
          : undefined,
      };
    });
  const frames: Frame[] = [];
  // The tick opens the frame: its microtask runs once the frame is drawn, and
  // before it is presented, while the drawing buffer still has it.
  const record = () =>
    queueMicrotask(() => frames.push({ screens: layers(), row: readRow() }));
  return {
    screens,
    layers,
    /** Runs `go` and records every frame until one screen is left and idle. */
    async play(go: () => void | Promise<void>): Promise<Frame[]> {
      frames.length = 0;
      renderer.on('frameTick', record);
      try {
        await go();
        await vi.waitFor(() => expect(stack.children).toHaveLength(1), 8000);
        await settle();
      } finally {
        renderer.off('frameTick', record);
      }
      return frames.slice();
    },
    dispose,
  };
}

const nextFrame = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

let current: ReturnType<typeof scene> | undefined;
afterEach(() => {
  current?.dispose();
  current = undefined;
  setCapabilities('web');
  resetMotion();
});
/** The host's push and pop, slowed: a loaded host still draws frames of them. */
function slowed() {
  const time = (spec: MotionSpec): MotionSpec =>
    spec.spring !== undefined
      ? { ...spec, spring: { duration: 1500, bounce: 0 } }
      : {
          ...spec,
          duration: spec.duration * 6,
          delay: (spec.delay ?? 0) * 6,
        };
  const slow = (m: ScreenMotion): ScreenMotion => ({
    ...m,
    incoming: {
      from: m.incoming.from,
      spec: time(m.incoming.spec),
      fade: m.incoming.fade && time(m.incoming.fade),
    },
    outgoing: {
      to: m.outgoing.to,
      spec: time(m.outgoing.spec),
      fade: m.outgoing.fade && time(m.outgoing.fade),
    },
  });
  const { push, pop } = motion().screen;
  setMotion({ screen: { push: slow(push), pop: slow(pop) } });
}
/** Waits for the frame in which `done` holds of the two moving screens. */
const until = async (done: () => boolean) => {
  while (!done()) await nextFrame();
};
async function start(target: PlatformTarget) {
  setCapabilities(target);
  current = scene();
  await settle();
  return current;
}

test.each(['ios', 'android', 'roku', 'desktop'] as const)(
  '%s: push and pop cover the window, end at rest and draw no frame after',
  async (target) => {
    const s = await start(target);
    for (const [go, path] of [
      [() => s.screens.push('/b'), '/b'],
      [() => s.screens.back(), '/a'],
    ] as const) {
      const played = await s.play(go);
      expect(played.some((frame) => frame.screens.length === 2)).toBe(true);
      for (const frame of played) {
        expect(frame.screens.length).toBeLessThanOrEqual(2);
        expect(frame.row.some(uncovered)).toBe(false);
      }
      expect(s.layers()).toEqual([{ path, x: 0, alpha: 1, dim: undefined }]);
      // The last frame shows that screen alone, edge to edge.
      for (const [r, g, b, a] of played.at(-1)!.row)
        expect(((r << 24) | (g << 16) | (b << 8) | a) >>> 0).toBe(COLORS[path]);
      const frames = frameCount;
      await new Promise<void>((resolve) => setTimeout(resolve, 100));
      expect(frameCount).toBe(frames);
    }
  },
);

test('ios: the pushed screen is over the one it dims, the popped one stays over', async () => {
  const s = await start('ios');
  slowed();
  for (const go of [() => s.screens.push('/b'), () => s.screens.back()]) {
    let seen = 0;
    for (const { screens, row } of await s.play(go)) {
      const [a, b] = screens;
      if (b === undefined) continue;
      expect([a!.path, b.path]).toEqual(['/a', '/b']);
      // The edge between them, away from the columns it could land on.
      row.forEach(([r, g], i) => {
        const x = i * 96;
        if (x >= b.x + 8) expect([r, g]).toEqual([0x20, 0xc0]);
        else if (x < b.x - 8) {
          seen++;
          // '/a' behind it, darker by the dim.
          expect(g).toBeLessThanOrEqual(0x40);
          expect(r).toBeGreaterThan(0.89 * 0xff);
          expect(Math.abs(r - 0xff * (1 - a!.dim!))).toBeLessThan(2);
        }
      });
      // '/a' goes 30% of the way '/b' goes, and is darkest when covered.
      expect(a!.x).toBeCloseTo(-0.3 * (W - b.x), 0);
      expect(a!.dim).toBeCloseTo(0.1 * (1 - b.x / W), 2);
    }
    expect(seen).toBeGreaterThan(10);
  }
});

test('Back during a push turns it round without a jump', async () => {
  const s = await start('ios');
  slowed();
  let turned = -1;
  const played = await s.play(async () => {
    s.screens.push('/b');
    await until(() => (turned = s.layers()[1]!.x) < 0.7 * W);
    s.screens.back();
    expect(s.layers()).toHaveLength(2);
  });
  expect(turned).toBeGreaterThan(0);
  const xs = played
    .filter((frame) => frame.screens.length === 2)
    .map((frame) => frame.screens[1]!.x);
  const lowest = Math.min(...xs);
  // It goes on a little at the speed it had, then all the way back, and is
  // never past where a push ends.
  expect(lowest).toBeGreaterThanOrEqual(0);
  expect(lowest).toBeLessThanOrEqual(turned);
  const back = xs.slice(xs.indexOf(lowest));
  for (let i = 1; i < back.length; i++)
    expect(back[i]!).toBeGreaterThanOrEqual(back[i - 1]! - 0.01);
  expect(s.layers()).toEqual([{ path: '/a', x: 0, alpha: 1, dim: undefined }]);
});

test.each(['ios', 'android', 'roku'] as const)(
  '%s: a push during a push never shows a third screen or a hole',
  async (target) => {
    const s = await start(target);
    slowed();
    const played = await s.play(async () => {
      s.screens.push('/b');
      await nextFrame();
      await nextFrame();
      expect(s.layers()).toHaveLength(2);
      s.screens.push('/c');
    });
    for (const frame of played) {
      expect(frame.screens.length).toBeLessThanOrEqual(2);
      expect(frame.row.some(uncovered)).toBe(false);
    }
    expect(s.layers()).toEqual([
      { path: '/c', x: 0, alpha: 1, dim: undefined },
    ]);
    const frames = frameCount;
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
    expect(frameCount).toBe(frames);
  },
);
