import { rootNode, type ElementNode } from '@solid-multiplatform/platform';
import { Column } from '@solid-multiplatform/platform/primitives';
import { expect, test, vi } from 'vitest';
import { createScenePointer } from '../../src/sdk/input';
import { frameCount, render, settle } from './setup';

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

test('touch Columns refresh only when a leading-edge pull is released past the threshold', async () => {
  const refresh = vi.fn();
  let column!: ElementNode;
  const dispose = render(() => (
    <view width={600} height={400} clipping>
      <Column
        ref={column}
        scroll="touch"
        onPullToRefresh={refresh}
        width={600}
        gap={0}
      >
        {Array.from({ length: 10 }, () => (
          <view width={600} height={100} color={0x314071ff} />
        ))}
      </Column>
    </view>
  ));
  const pointer = createScenePointer(rootNode);
  // core-engine-04 (flipped in layout-u01): column.y reads where the rebound
  // is heading at once; the backend's y says when it is back.
  const shown = () => (column.lng as unknown as { y: number }).y;

  async function pull(distance: number, cancel = false) {
    const start = { x: 100, y: 100 };
    expect(pointer.down(1, start)).toBe(true);
    pointer.move(1, { ...start, y: start.y + 16 }, false);
    const end = { ...start, y: start.y + distance };
    await sleep(16);
    pointer.move(1, end, false);
    expect(column.y).toBeGreaterThan(0);
    if (cancel) pointer.cancel(1);
    else pointer.up(1, end);
  }

  try {
    await settle();
    await pull(56);
    expect(refresh).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(shown()).toBe(0), { timeout: 5_000 });

    await pull(220, true);
    expect(refresh).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(shown()).toBe(0), { timeout: 5_000 });

    await pull(220);
    expect(refresh).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(shown()).toBe(0), { timeout: 5_000 });
    expect(refresh).toHaveBeenCalledTimes(1);
    await settle();
    const before = frameCount();
    await sleep(100);
    expect(frameCount()).toBe(before);
  } finally {
    pointer.dispose();
    dispose();
  }
});
