import {
  ElementNode,
  isElementNode,
  registerDefaultShaders,
  rootNode,
} from '@solid-multiplatform/platform';
import { Sheet } from '@solid-multiplatform/platform/app';
import { createSignal } from 'solid-js';
import { expect, test, vi } from 'vitest';
import { createScenePointer } from '../../src/sdk/input';
import { viewport } from '../../src/sdk/viewport';
import { frameCount, render, renderer, settle } from './setup';

function findGrip(node: ElementNode): ElementNode | undefined {
  if (node.onPointerDrag !== undefined) return node;
  for (const child of node.children) {
    if (isElementNode(child)) {
      const grip = findGrip(child);
      if (grip) return grip;
    }
  }
}

test('a sheet drag hands its speed to the renderer and can interrupt a settle', async () => {
  const [visible, setVisible] = createSignal(true);
  const animate = vi.spyOn(ElementNode.prototype, 'animate');
  const requestClose = vi.fn(() => setVisible(false));
  registerDefaultShaders(renderer);
  const dispose = render(() => (
    <Sheet
      label="Motion"
      height={300}
      visible={visible}
      onRequestClose={requestClose}
      swipeToDismiss
    />
  ));
  const pointer = createScenePointer(rootNode);

  try {
    await settle();
    const grip = findGrip(rootNode)!;
    const panel = grip.parent!;
    const top = panel.y;
    const start = (id: number) => {
      const point = { x: 400, y: (grip.absY ?? 0) + 16 };
      expect(pointer.down(id, point)).toBe(true);
      pointer.move(id, { ...point, y: point.y + 12 });
      return point;
    };

    const first = start(1);
    pointer.move(1, { ...first, y: first.y + 52 });
    expect(panel.y).toBe(top + 40);
    expect(animate).not.toHaveBeenCalled();
    pointer.cancel(1);
    expect(animate).toHaveBeenCalledTimes(1);
    const rebound = animate.mock.results[0]?.value;
    expect(animate.mock.calls[0]?.[0]).toEqual({ y: top });
    expect(animate.mock.calls[0]?.[1]?.spring?.velocity).toBeGreaterThan(0);

    const second = start(2);
    expect(rebound.state).toBe('stopped');
    expect(panel.y).toBe(top + 40);
    const released = { ...second, y: second.y + 130 };
    pointer.move(2, released);
    pointer.up(2, released);
    expect(animate).toHaveBeenCalledTimes(2);
    expect(animate.mock.calls[1]?.[0]).toEqual({ y: viewport().height });
    expect(requestClose).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(requestClose).toHaveBeenCalledTimes(1));
    expect(visible()).toBe(false);
    await settle();
    const frames = frameCount();
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
    expect(frameCount()).toBe(frames);
  } finally {
    pointer.dispose();
    dispose();
    animate.mockRestore();
  }
});
