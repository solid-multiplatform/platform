import type { ElementNode } from '@solid-multiplatform/platform';
import { Presence } from '@solid-multiplatform/platform/app';
import { createSignal, onCleanup, Show } from 'solid-js';
import { expect, test, vi } from 'vitest';
import { motion } from '../src/core/motion/tokens.js';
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
        motion="slide-up"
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
    expect(first.translateY).toBe(0);

    setOpen(false);
    expect(parent.children).toContain(first);
    expect(childDisposed).not.toHaveBeenCalled();
    setOpen(true);
    expect(panel).toBe(first);
    expect(parent.children).toHaveLength(1);
    await vi.waitFor(() => {
      expect(first.alpha).toBe(1);
      expect(first.translateY).toBe(0);
    });
    expect(onExited).not.toHaveBeenCalled();

    setOpen(false);
    await vi.waitFor(() => expect(onExited).toHaveBeenCalledTimes(1));
    expect(parent.children).not.toContain(first);
    expect(childDisposed).toHaveBeenCalledTimes(1);
  } finally {
    dispose();
  }
});

/** A flex Column: a 100-unit header, a 10-unit gap, then the panel. */
function mountColumn(motionOption: Parameters<typeof Presence>[0]['motion']) {
  const [open, setOpen] = createSignal(false);
  const [banner, setBanner] = createSignal(false);
  let column!: ElementNode;
  let panel!: ElementNode;
  const dispose = renderer.render(() => (
    <view
      ref={column}
      display="flex"
      flexDirection="column"
      width={400}
      height={600}
      gap={10}
    >
      <Show when={banner()}>
        <view width={400} height={50} />
      </Show>
      <view width={400} height={100} />
      <Presence
        when={open()}
        motion={motionOption}
        ref={panel}
        width={400}
        height={80}
      />
    </view>
  ));
  return {
    setOpen,
    setBanner,
    dispose,
    column: () => column,
    panel: () => panel,
  };
}

test('a slide in a flex Column lands where layout puts it (motion-core-06)', async () => {
  const view = mountColumn('slide-up');
  try {
    view.setOpen(true);
    const panel = view.panel();
    // Hidden until it enters, after layout.
    expect(panel.alpha).toBe(0);
    await vi.waitFor(() => expect(panel.translateY).toBeGreaterThan(0));
    // Layout's y, from the first frame of the enter: the slide is an offset.
    expect(panel.y).toBe(110);
    await vi.waitFor(() => {
      expect(panel.alpha).toBe(1);
      expect(panel.translateY).toBe(0);
    });
    expect(panel.y).toBe(110);
    expect(panel.lng.absY).toBe(view.column().lng.absY + 110);
  } finally {
    view.dispose();
  }
});

test('layout that moves an entering slide moves its target with it', async () => {
  // Slow, so layout changes while the panel enters.
  const view = mountColumn({
    from: { alpha: 0, translateY: 40 },
    enter: { duration: 600, easing: 'linear' },
    exit: { duration: 600, easing: 'linear' },
  });
  try {
    view.setOpen(true);
    const panel = view.panel();
    await vi.waitFor(() => {
      expect(panel.translateY).toBeGreaterThan(0);
      expect(panel.translateY).toBeLessThan(35);
    });
    const before = panel.translateY as number;
    // A sibling above: layout moves the panel's box down by 60.
    view.setBanner(true);
    await vi.waitFor(() => expect(panel.y).toBe(170));
    // The offset goes on where it was: the move is layout's, not a jump of
    // the slide.
    expect(panel.translateY).toBeLessThanOrEqual(before);
    expect(panel.translateY).toBeGreaterThan(0);
    await vi.waitFor(() => expect(panel.translateY).toBe(0));
    expect(panel.y).toBe(170);
    expect(panel.alpha).toBe(1);
  } finally {
    view.dispose();
  }
});

test('a percentage pose is a share of the laid-out size', async () => {
  const view = mountColumn({
    from: { translateY: '50%' },
    enter: { duration: 600, easing: 'linear' },
    exit: { duration: 600, easing: 'linear' },
  });
  try {
    view.setOpen(true);
    const panel = view.panel();
    await vi.waitFor(() => expect(panel.translateY).toBeGreaterThan(0));
    // Half of the panel's 80 units, at most.
    expect(panel.translateY).toBeLessThanOrEqual(40);
    expect(panel.translateY).toBeGreaterThan(20);
  } finally {
    view.dispose();
  }
});

test('the family kinds: each enters from its pose and exits to its own', () => {
  for (const kind of ['fade', 'scale', 'slide-up', 'slide-down'] as const) {
    const spec = motion().presence[kind];
    expect(spec.from.alpha, kind).toBe(0);
    expect(spec.enter, kind).toBeDefined();
    expect(spec.exit, kind).toBeDefined();
  }
});
