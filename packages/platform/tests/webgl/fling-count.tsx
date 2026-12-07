// A fling counted two ways on whatever backend is active: stepped by the
// scroll engine a frame at a time (the engine without a driver, writing the
// node as the touch binding used to), and as one animation in the renderer
// (the engine with the driver the touch binding gives it now).
import { expect } from 'vitest';
import type { ElementNode } from '@solid-multiplatform/platform';
import { createScrollEngine } from '../../src/sdk/scroll';

export interface FlingCount {
  /** Offset writes by the engine: a Solid signal write and a node write each. */
  offsetWrites: number;
  /** Frames the engine itself asked for. */
  engineFrames: number;
  /** Every frame and timer callback anyone on the page asked for. */
  callbacks: number;
  /** ms from release to rest. */
  ms: number;
  /** Where the content came to rest. */
  rest: number;
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

async function fling(
  content: ElementNode,
  contentWidth: number,
  driven: boolean,
  distance: number,
): Promise<FlingCount> {
  const count: FlingCount = {
    offsetWrites: 0,
    engineFrames: 0,
    callbacks: 0,
    ms: 0,
    rest: 0,
  };
  let counting = false;
  const raf = window.requestAnimationFrame;
  const timeout = window.setTimeout;
  window.requestAnimationFrame = (callback) => {
    if (counting) count.callbacks++;
    return raf.call(window, callback);
  };
  window.setTimeout = ((
    handler: TimerHandler,
    ms?: number,
    ...args: unknown[]
  ) => {
    if (counting) count.callbacks++;
    return timeout.call(window, handler, ms, ...args);
  }) as typeof window.setTimeout;

  // The drag runs on a clock of its own, so both flings leave the finger at
  // the same speed; from the release on, time is real.
  let dragTime: number | undefined = 0;
  let settled!: () => void;
  const rest = new Promise<void>((resolve) => (settled = resolve));
  content.x = 0;
  const engine = createScrollEngine({
    axis: 'x',
    now: () => dragTime ?? performance.now(),
    raf: (callback) => {
      if (counting) count.engineFrames++;
      return window.requestAnimationFrame(callback);
    },
    cancelRaf: (handle) => window.cancelAnimationFrame(handle),
    onOffset(value) {
      if (counting) count.offsetWrites++;
      content.x = -value;
    },
    onSettle: () => settled(),
    driver: driven
      ? {
          animate: (offset, duration, easing) =>
            content.animate({ x: -offset }, { duration, easing }).start(),
          read: () => -(content.x || 0),
        }
      : undefined,
  });
  try {
    engine.layout(contentWidth, 1_000);
    engine.dragAxis('start', 0);
    for (let i = 1; i <= 3; i++) {
      dragTime = i * 16;
      engine.dragAxis('move', (-distance * i) / 3);
    }
    dragTime = undefined;
    counting = true;
    const released = performance.now();
    engine.dragAxis('end', -distance);
    await rest;
    count.ms = performance.now() - released;
    counting = false;
    count.rest = engine.offset();
    expect(-(content.x || 0)).toBe(count.rest);
    // Let the renderer finish its last frame before the next measurement.
    await sleep(100);
  } finally {
    window.requestAnimationFrame = raf;
    window.setTimeout = timeout;
    engine.stop();
  }
  return count;
}

/**
 * Mounts a strip of content with `render` and flings it both ways; returns
 * the counts.
 */
export async function countFling(
  render: (code: () => unknown) => () => void,
  contentWidth = 20_000,
): Promise<{
  stepped: FlingCount;
  driven: FlingCount;
}> {
  let content!: ElementNode;
  const dispose = render(() => (
    <view width={1000} height={200} clipping>
      <view ref={content} width={contentWidth} height={200}>
        {Array.from({ length: Math.min(12, contentWidth / 200) }, (_, i) => (
          <view x={i * 200} width={180} height={200} color={0x385f92ff} />
        ))}
      </view>
    </view>
  ));
  try {
    await sleep(200);
    const stepped = await fling(content, contentWidth, false, 120);
    const driven = await fling(content, contentWidth, true, 120);
    return { stepped, driven };
  } finally {
    dispose();
  }
}

/**
 * What a fling in the middle of a list must cost once the renderer runs it.
 * Returns the counts as one line, for the test to annotate itself with.
 */
export function expectOneAnimation(
  backend: string,
  { stepped, driven }: { stepped: FlingCount; driven: FlingCount },
): string {
  // The same fling: the same resting place, within the rounding of the end.
  expect(Math.abs(driven.rest - stepped.rest)).toBeLessThanOrEqual(1);
  // Stepped: a write and a frame of its own for every frame of the flight.
  expect(stepped.offsetWrites).toBeGreaterThan(30);
  expect(stepped.engineFrames).toBeGreaterThan(30);
  // Driven: the engine asks for no frame, and writes its offset once, at rest.
  expect(driven.engineFrames).toBe(0);
  expect(driven.offsetWrites).toBeLessThanOrEqual(1);
  return (
    `${backend} fling: ` +
    JSON.stringify({
      stepped: { ...stepped, ms: Math.round(stepped.ms) },
      driven: { ...driven, ms: Math.round(driven.ms) },
    })
  );
}
