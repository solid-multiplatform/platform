import { ElementNode, Show } from '@solid-multiplatform/platform';
import { createRenderEffect, createSignal } from 'solid-js';
import { expect, test, vi } from 'vitest';
import { useTransition } from '../../src/sdk/transition';
import { frameCount, render, settle } from './setup';

test('a slide uses one renderer animation in each direction and rests', async ({
  annotate,
}) => {
  const [when, setWhen] = createSignal(true);
  const animate = vi.spyOn(ElementNode.prototype, 'animate');
  const request = vi.spyOn(window, 'requestAnimationFrame');
  let exited = 0;
  let mountedChanges = 0;
  const dispose = render(() => {
    const t = useTransition({
      when,
      motion: {
        from: { alpha: 0, translateY: 24 },
        enter: { duration: 500, easing: 'ease-out' },
        exit: { duration: 500, easing: 'ease-in' },
      },
      onExited: () => exited++,
    });
    createRenderEffect(() => {
      t.mounted();
      mountedChanges++;
    });
    return (
      <Show when={t.mounted()}>
        <view ref={t.ref} x={20} width={200} height={120} color={0xffa345ff} />
      </Show>
    );
  });
  try {
    await settle();
    expect(animate).not.toHaveBeenCalled();
    const counts: Record<string, number>[] = [];
    for (const visible of [false, true, false, true, false, true]) {
      const baseFrames = frameCount();
      mountedChanges = 0;
      request.mockClear();
      animate.mockClear();
      const previousExitCount = exited;
      setWhen(visible);
      // An exit starts at once; an entrance after the layout pass the mount
      // queued, in the same microtask.
      if (visible) {
        expect(animate).not.toHaveBeenCalled();
        await Promise.resolve();
      }
      expect(animate).toHaveBeenCalledTimes(1);
      expect(animate.mock.calls[0]?.[0]).toEqual(
        visible ? { alpha: 1, translateY: 0 } : { alpha: 0, translateY: 24 },
      );
      await animate.mock.results[0]?.value.waitUntilStopped();
      expect(exited).toBe(previousExitCount + (visible ? 0 : 1));
      const node = animate.mock.contexts[0] as ElementNode;
      if (visible) {
        // Layout's y is never touched: only the render offset moved.
        expect([node.alpha, node.y, node.translateY]).toEqual([1, 0, 0]);
      }
      expect(mountedChanges).toBe(1);
      counts.push({
        scheduledFrames: request.mock.calls.length,
        rendererFrames: frameCount() - baseFrames,
        mountedChanges,
      });
      await settle();
    }
    await annotate(
      `Slide counts (exit then enter, three repetitions) ${JSON.stringify(counts)}`,
    );
    request.mockClear();
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
    expect(request).not.toHaveBeenCalled();
  } finally {
    dispose();
    animate.mockRestore();
    request.mockRestore();
  }
});
