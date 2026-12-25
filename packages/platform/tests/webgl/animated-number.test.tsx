import { ElementNode } from '@solid-multiplatform/platform';
import { AnimatedNumber } from '@solid-multiplatform/platform/app';
import { createSignal } from 'solid-js';
import { expect, test, vi } from 'vitest';
import { motion, setMotion } from '@solid-multiplatform/platform/motion';
import { resetMotion } from '../../src/core/motion/tokens';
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
      // The render offset moves, by the box's height; layout's y stays.
      expect(animate.mock.calls.map(([props]) => props)).toContainEqual({
        alpha: 0,
        translateY: -36 * direction,
      });
      expect(animate.mock.calls.map(([props]) => props)).toContainEqual({
        alpha: 1,
        translateY: 0,
      });
      await Promise.all(
        animate.mock.results.map((result) => result.value.waitUntilStopped()),
      );
      expect([box.width, box.height]).toEqual([160, 36]);
      const shown = box.children[0] as ElementNode;
      expect([shown.text, shown.y, shown.translateY, shown.alpha]).toEqual([
        `${next} tracks`,
        0,
        0,
        1,
      ]);
    }
    expect(first.destroyed).toBe(true);

    // Two changes in a row: the text leaving from the first keeps leaving
    // while the second replaces the one that was entering. A long exit, so
    // the first is still leaving when the second comes, however slow the
    // machine.
    const slide = motion().presence['slide-up'];
    setMotion({
      presence: {
        'slide-up': { ...slide, exit: { duration: 1500, easing: 'linear' } },
      },
    });
    animate.mockClear();
    setValue(5);
    await vi.waitFor(() => expect(animate).toHaveBeenCalledTimes(2));
    const leaving = animate.mock.contexts.find(
      (node) => (node as ElementNode).text === '2 tracks',
    ) as ElementNode;
    const exit =
      animate.mock.results[animate.mock.contexts.indexOf(leaving)]!.value;
    setValue(9);
    await vi.waitFor(() => expect(animate).toHaveBeenCalledTimes(4));
    expect(exit.state).not.toBe('stopped');
    await Promise.all(
      animate.mock.results.map((result) => result.value.waitUntilStopped()),
    );
    await vi.waitFor(() => {
      expect(box.children.length).toBe(1);
      expect(leaving.destroyed).toBe(true);
    });
    const shown = box.children[0] as ElementNode;
    expect([shown.text, shown.translateY, shown.alpha]).toEqual([
      '9 tracks',
      0,
      1,
    ]);
    await settle();
    const frames = frameCount();
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
    expect(frameCount()).toBe(frames);
  } finally {
    dispose();
    animate.mockRestore();
    resetMotion();
  }
});
