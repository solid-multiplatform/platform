import { ElementNode } from '@solid-multiplatform/platform';
import { LayoutTransition } from '@solid-multiplatform/platform/app';
import { createSignal } from 'solid-js';
import { expect, test, vi } from 'vitest';
import { frameCount, render, settle } from './setup';

test('layout is immediate and interrupted motion continues from the displayed box', async () => {
  const [bounds, setBounds] = createSignal({
    x: 80,
    y: 60,
    width: 120,
    height: 80,
  });
  const animate = vi.spyOn(ElementNode.prototype, 'animate');
  let parent!: ElementNode;
  const dispose = render(() => (
    <view ref={parent}>
      <LayoutTransition
        bounds={bounds()}
        motion={{ duration: 500, easing: 'ease-out' }}
      >
        <view color={0x3969adff} />
      </LayoutTransition>
    </view>
  ));
  try {
    await settle();
    expect(animate).not.toHaveBeenCalled();
    const box = parent.children[0] as ElementNode;
    const content = box.children[0] as ElementNode;
    // core-engine-04 (flipped in layout-u01): the element reads where the
    // motion is heading; what is painted now is the backend's value. Painted
    // by the render offset: layout's x and y of the content stay 0.
    const live = (node: ElementNode) =>
      node.lng as unknown as Record<string, number>;
    const painted = () => ({
      x: box.x + live(content).x! + live(content).translateX!,
      y: box.y + live(content).y! + live(content).translateY!,
      width: content.width * live(content).scaleX!,
      height: content.height * live(content).scaleY!,
    });
    const first = bounds();
    setBounds({ x: 420, y: 160, width: 300, height: 200 });
    expect([box.x, box.y, box.width, box.height]).toEqual([420, 160, 300, 200]);
    expect(painted()).toEqual(first);
    expect(animate).toHaveBeenCalledTimes(1);
    const before = animate.mock.results[0]?.value;

    await vi.waitFor(() => {
      expect(painted().x).toBeGreaterThan(100);
      expect(painted().x).toBeLessThan(420);
    });
    const during = painted();
    const last = { x: 160, y: 420, width: 160, height: 360 };
    setBounds(last);
    expect(before.state).toBe('stopped');
    expect(animate).toHaveBeenCalledTimes(2);
    expect(painted().x).toBeCloseTo(during.x, 5);
    expect(painted().y).toBeCloseTo(during.y, 5);
    expect(painted().width).toBeCloseTo(during.width, 5);
    expect(painted().height).toBeCloseTo(during.height, 5);
    expect([content.x, content.y]).toEqual([0, 0]);
    await animate.mock.results[1]?.value.waitUntilStopped();
    expect(painted()).toEqual(last);
    expect([content.translateX, content.translateY]).toEqual([0, 0]);
    await settle();
    const frames = frameCount();
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
    expect(frameCount()).toBe(frames);
  } finally {
    dispose();
    animate.mockRestore();
  }
});
