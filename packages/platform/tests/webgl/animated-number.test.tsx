import { ElementNode } from '@solid-multiplatform/platform';
import { AnimatedNumber } from '@solid-multiplatform/platform/app';
import { createSignal } from 'solid-js';
import { expect, test, vi } from 'vitest';
import { frameCount, render, settle } from './setup';

test('numeric text uses two renderer runs per change and keeps its layout box', async () => {
  const [value, setValue] = createSignal(0);
  const animate = vi.spyOn(ElementNode.prototype, 'animate');
  let root!: ElementNode;
  const dispose = render(() => (
    <view ref={root}>
      <AnimatedNumber
        value={value()}
        format={(n) => `${n} tracks`}
        width={160}
        height={36}
        fontSize={24}
      />
    </view>
  ));

  try {
    await settle();
    const box = root.children[0]!;
    const first = box.children[0] as ElementNode;
    expect(first.text).toBe('0 tracks');
    expect(animate).not.toHaveBeenCalled();

    for (const next of [7, 2]) {
      const direction = next > value() ? 1 : -1;
      animate.mockClear();
      setValue(next);
      await vi.waitFor(() => expect(animate).toHaveBeenCalledTimes(2));
      expect(animate.mock.calls.map(([props]) => props)).toContainEqual({
        alpha: 0,
        y: -36 * direction,
      });
      expect(animate.mock.calls.map(([props]) => props)).toContainEqual({
        alpha: 1,
        y: 0,
      });
      await Promise.all(
        animate.mock.results.map((result) => result.value.waitUntilStopped()),
      );
      expect([box.width, box.height]).toEqual([160, 36]);
      const shown = box.children[0] as ElementNode;
      expect([shown.text, shown.y, shown.alpha]).toEqual([
        `${next} tracks`,
        0,
        1,
      ]);
    }
    expect(first.destroyed).toBe(true);
    await settle();
    const frames = frameCount();
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
    expect(frameCount()).toBe(frames);
  } finally {
    dispose();
    animate.mockRestore();
  }
});
