// The Android host's demand-driven presentation (hosts/android-tv/
// presentation.mjs) against the real WebGL renderer and its frame loop. The
// canvas plugin's native vsync chain is modelled on animation frames: while
// started it re-posts itself every vsync and swaps when something was drawn
// since the last one (WebGLRenderingContextBase::Flush); a stopped chain's
// queued callback drops itself without swapping (canvas-c raf/android.rs).
// Checked: whatever way the loop stops drawing (idle, a pause, a frame that
// throws), the chain ends stopped and the last frame drawn was swapped first.
import { afterEach, expect, test } from 'vitest';
import { createRenderer } from '@solid-multiplatform/platform';
import { RendererMain } from '@solid-multiplatform/renderer';
import { WebPlatform } from '@solid-multiplatform/renderer/platform';
import {
  createPresentation,
  presentationSettings,
} from '../../hosts/android-tv/presentation.mjs';

const frame = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
const frames = async (count: number) => {
  for (let i = 0; i < count; i++) await frame();
};

interface Chain {
  started: boolean;
  /** Drawn since the last swap. */
  pending: boolean;
  swaps: number;
  /** Chain callbacks run (each one a main-thread wake on a device). */
  wakes: number;
  draws: number;
}

let chain: Chain;
let presentation: ReturnType<typeof createPresentation> | undefined;

/** Starts the modelled chain as the plugin does when it creates a context. */
function nativeChain(): Chain {
  const state: Chain = {
    started: false,
    pending: false,
    swaps: 0,
    wakes: 0,
    draws: 0,
  };
  let generation = 0;
  const post = (own: number) => {
    requestAnimationFrame(() => {
      if (!state.started || own !== generation) return;
      state.wakes++;
      if (state.pending) {
        state.pending = false;
        state.swaps++;
      }
      post(own);
    });
  };
  const start = () => {
    if (state.started) return;
    state.started = true;
    post(++generation);
  };
  const stop = () => {
    state.started = false;
  };
  start();
  return Object.assign(state, { start, stop });
}

/** AndroidPlatform's presentation half (hosts/android-tv/platform.android.ts). */
class PresentingPlatform extends WebPlatform {
  override requestAnimationFrame(callback: (time: number) => void): number {
    presentation?.frameRequested();
    return super.requestAnimationFrame(callback);
  }
  override present(): void {
    presentation?.idle();
  }
  override resolveSettings(settings: Record<string, unknown>) {
    return {
      ...super.resolveSettings(settings),
      ...presentationSettings(settings, () => presentation?.idle()),
    };
  }
}

/** Marks the context pending on every draw, as the plugin's GL calls do. */
function trackDraws(canvas: HTMLCanvasElement) {
  const gl = (canvas.getContext('webgl2') ?? canvas.getContext('webgl')) as
    | (WebGLRenderingContext & Record<string, unknown>)
    | null;
  if (gl === null) throw new Error('Expected a WebGL context');
  for (const name of ['clear', 'drawArrays', 'drawElements'] as const) {
    const original = (gl[name] as (...args: unknown[]) => unknown).bind(gl);
    gl[name] = (...args: unknown[]) => {
      chain.pending = true;
      chain.draws++;
      return original(...args);
    };
  }
  return gl;
}

let cleanup: (() => void) | undefined;
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
});

function mount(settings: Record<string, unknown> = {}) {
  const container = document.body.appendChild(document.createElement('div'));
  chain = nativeChain();
  const controls = chain as Chain & { start(): void; stop(): void };
  presentation = createPresentation({
    setContinuous: (on: boolean) => (on ? controls.start() : controls.stop()),
    postVsync: (tick: () => void) => requestAnimationFrame(() => tick()),
  });
  const { renderer, render } = createRenderer(
    {
      appWidth: 160,
      appHeight: 90,
      devicePhysicalPixelRatio: 1,
      platform: PresentingPlatform,
      ...settings,
    } as never,
    container,
  );
  if (!(renderer instanceof RendererMain)) throw Error('Expected WebGL');
  const gl = trackDraws(renderer.canvas);
  let box!: { color: number; x: number; animate: (...args: unknown[]) => any };
  const dispose = render(() => (
    <view
      ref={box as never}
      x={10}
      y={10}
      width={40}
      height={30}
      color={0xff0000ff}
    />
  ));
  cleanup = () => {
    dispose();
    renderer.destroy();
    presentation?.dispose();
    presentation = undefined;
    container.remove();
  };
  return { renderer, box: () => box, gl };
}

/** Until the loop has slept and the stop countdown is over. */
async function settled() {
  await frames(8);
  await new Promise((resolve) => setTimeout(resolve, 0));
  await frames(4);
}

/** The chain is stopped for good: no wake in the next frames, nothing unswapped. */
async function expectStopped(what: string) {
  expect(chain.started, `${what}: chain stopped`).toBe(false);
  expect(chain.pending, `${what}: the last frame drawn was swapped`).toBe(
    false,
  );
  const wakes = chain.wakes;
  await frames(10);
  expect(chain.wakes - wakes, `${what}: no wake while idle`).toBe(0);
}

test('the chain runs while the scene draws and stops once it is idle', async () => {
  const { box } = mount();
  await settled();
  expect(chain.draws).toBeGreaterThan(0);
  expect(chain.swaps).toBeGreaterThan(0);
  await expectStopped('first frame');

  const swaps = chain.swaps;
  box().color = 0x00ff00ff;
  await frame();
  expect(chain.started, 'a change starts the chain').toBe(true);
  await settled();
  expect(chain.swaps).toBeGreaterThan(swaps);
  await expectStopped('a change');
});

test('changes made during the stop countdown are presented, then it stops', async () => {
  const { renderer, box } = mount({ resizable: true });
  await settled();
  for (let gap = 0; gap <= 4; gap++) {
    box().color = 0x00ff00ff + gap * 0x100;
    await frames(gap);
    box().x = 10 + gap;
    await settled();
    await expectStopped(`a second change ${gap} frames after the first`);
  }
  renderer.resize(200, 100, 1);
  await settled();
  await expectStopped('a resize');
});

for (const targetFPS of [0, 20])
  test(`an animation presents its frames and its last one (targetFPS ${targetFPS})`, async () => {
    const { box } = mount({ targetFPS });
    await settled();
    const swaps = chain.swaps;
    box().animate({ x: 100 }, { duration: 200 }).start();
    await frames(6);
    expect(chain.started).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await settled();
    expect(chain.swaps - swaps).toBeGreaterThan(3);
    await expectStopped('an animation');
  });

test('a pause stops the chain, from idle and after an animation', async () => {
  const { renderer, box } = mount();
  await settled();
  // From idle: the pause wakes the loop once to notice it.
  renderer.pause();
  await settled();
  expect(renderer.isPaused).toBe(true);
  await expectStopped('a pause from idle');

  renderer.resume();
  await settled();
  await expectStopped('a resume');

  // During an animation: the frame it ends on is drawn, then the loop pauses.
  box().animate({ x: 100 }, { duration: 120 }).start();
  await frames(2);
  renderer.pause();
  await new Promise((resolve) => setTimeout(resolve, 250));
  await settled();
  expect(renderer.isPaused).toBe(true);
  await expectStopped('a pause after an animation');

  renderer.pause({ immediate: true });
  renderer.resume();
  box().color = 0x0000ffff;
  await frame();
  renderer.pause({ immediate: true });
  await settled();
  expect(renderer.isPaused).toBe(true);
  await expectStopped('an immediate pause');
});

test('a frame that throws and leaves nothing to draw stops the chain', async () => {
  const errors: unknown[] = [];
  const { box, gl } = mount({
    handleLoopError: (error: unknown) => errors.push(error),
  });
  await settled();
  const draw = gl.drawElements;
  let thrown = false;
  (gl as unknown as Record<string, unknown>).drawElements = (
    ...args: unknown[]
  ) => {
    if (!thrown) {
      thrown = true;
      chain.pending = true;
      throw new Error('a frame that throws');
    }
    return (draw as (...args: unknown[]) => unknown)(...args);
  };
  box().color = 0x00ffffff;
  await settled();
  expect(thrown).toBe(true);
  expect(errors.length, "the app's handler still runs").toBe(1);
  await expectStopped('a frame that threw');
});
