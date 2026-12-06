import type { ElementNode } from '@solid-multiplatform/platform';
import { Presence } from '@solid-multiplatform/platform/app';
import { createSignal, onCleanup } from 'solid-js';
import { expect, test, vi } from 'vitest';
import { renderer } from './setup.js';

test('Presence forwards its ref and keeps child state through an interrupted exit', async () => {
  const [open, setOpen] = createSignal(false);
  const onExited = vi.fn();
  const childDisposed = vi.fn();
  let parent!: ElementNode;
  let panel!: ElementNode;
  function Content() {
    onCleanup(childDisposed);
    return <view width={30} height={30} />;
  }
  const dispose = renderer.render(() => (
    <view ref={parent}>
      <Presence
        when={open()}
        motion={{ type: 'slide-up', duration: 220 }}
        ref={panel}
        width={400}
        height={240}
        onExited={onExited}
      >
        <Content />
      </Presence>
    </view>
  ));

  try {
    expect(panel).toBeUndefined();
    setOpen(true);
    const first = panel;
    expect(first.width).toBe(400);
    expect(first.children).toHaveLength(1);
    await vi.waitFor(() => expect(first.alpha).toBe(1));

    setOpen(false);
    expect(parent.children).toContain(first);
    expect(childDisposed).not.toHaveBeenCalled();
    setOpen(true);
    expect(panel).toBe(first);
    await vi.waitFor(() => expect(first.alpha).toBe(1));
    expect(onExited).not.toHaveBeenCalled();

    setOpen(false);
    await vi.waitFor(() => expect(onExited).toHaveBeenCalledTimes(1));
    expect(parent.children).not.toContain(first);
    expect(childDisposed).toHaveBeenCalledTimes(1);
  } finally {
    dispose();
  }
});
