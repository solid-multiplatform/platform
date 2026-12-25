import { ElementNode, Show } from '@solid-multiplatform/platform';
import { SharedElementFlight } from '@solid-multiplatform/platform/app';
import { createSignal } from 'solid-js';
import { expect, test, vi } from 'vitest';
import { frameCount, render, settle } from './setup';

const from = { x: 200, y: 160, width: 100, height: 80 };
const to = { x: 460, y: 300, width: 300, height: 200 };

test('one renderer animation moves and scales a fixed-size clone', async () => {
  const animate = vi.spyOn(ElementNode.prototype, 'animate');
  const done = vi.fn();
  const dispose = render(() => (
    <SharedElementFlight from={from} to={to} duration={400} onDone={done}>
      <view width={100} height={80} color={0x48569fff} />
    </SharedElementFlight>
  ));
  try {
    expect(animate).toHaveBeenCalledTimes(1);
    const clone = animate.mock.contexts[0] as ElementNode;
    expect(animate.mock.calls[0]?.[0]).toEqual({
      x: 460,
      y: 300,
      scaleX: 3,
      scaleY: 2.5,
    });
    // core-engine-04 (flipped in layout-u01): the clone reads where it is
    // flying to at once; the backend starts at the origin.
    const live = clone.lng as unknown as Record<string, number>;
    expect([clone.x, clone.y, clone.width, clone.height]).toEqual([
      460, 300, 100, 80,
    ]);
    expect([live.x, live.y]).toEqual([200, 160]);
    await animate.mock.results[0]?.value.waitUntilStopped();
    expect([clone.x, clone.y, clone.scaleX, clone.scaleY]).toEqual([
      460, 300, 3, 2.5,
    ]);
    expect([clone.width, clone.height]).toEqual([100, 80]);
    expect(done).toHaveBeenCalledTimes(1);
    await settle();
    const frames = frameCount();
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
    expect(frameCount()).toBe(frames);
  } finally {
    dispose();
    animate.mockRestore();
  }
});

test('unmounting a clone stops its flight without a completion callback', async () => {
  const animate = vi.spyOn(ElementNode.prototype, 'animate');
  const [mounted, setMounted] = createSignal(true);
  const done = vi.fn();
  const dispose = render(() => (
    <Show when={mounted()}>
      <SharedElementFlight from={from} to={to} duration={400} onDone={done} />
    </Show>
  ));
  try {
    expect(animate).toHaveBeenCalledTimes(1);
    const run = animate.mock.results[0]?.value;
    setMounted(false);
    expect(run.state).toBe('stopped');
    await run.waitUntilStopped();
    expect(done).not.toHaveBeenCalled();
  } finally {
    dispose();
    animate.mockRestore();
  }
});
