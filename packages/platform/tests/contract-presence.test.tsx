import { onAfterLayout, type ElementNode } from '@solid-multiplatform/platform';
import { Presence } from '@solid-multiplatform/platform/app';
import { createSignal, onCleanup, Show } from 'solid-js';
import { expect, test, vi } from 'vitest';
import { motion } from '../src/core/motion/tokens.js';
import { useTransition } from '../src/sdk/transition.js';
import { renderer } from './setup.js';

const frame = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/** Where the backend has the node now: the element reads its targets. */
const live = (node: ElementNode) =>
  node.lng as unknown as { alpha: number; translateY: number };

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
    await vi.waitFor(() => expect(live(first).alpha).toBe(1));
    expect(live(first).translateY).toBe(0);

    setOpen(false);
    expect(parent.children).toContain(first);
    expect(childDisposed).not.toHaveBeenCalled();
    setOpen(true);
    expect(panel).toBe(first);
    expect(parent.children).toHaveLength(1);
    await vi.waitFor(() => {
      expect(live(first).alpha).toBe(1);
      expect(live(first).translateY).toBe(0);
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
    expect(live(panel).alpha).toBe(0);
    await vi.waitFor(() => expect(live(panel).translateY).toBeGreaterThan(0));
    // Layout's y, from the first frame of the enter: the slide is an offset.
    expect(panel.y).toBe(110);
    await vi.waitFor(() => {
      expect(live(panel).alpha).toBe(1);
      expect(live(panel).translateY).toBe(0);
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
      expect(live(panel).translateY).toBeGreaterThan(0);
      expect(live(panel).translateY).toBeLessThan(35);
    });
    const before = live(panel).translateY;
    // A sibling above: layout moves the panel's box down by 60.
    view.setBanner(true);
    await vi.waitFor(() => expect(panel.y).toBe(170));
    // The offset goes on where it was: the move is layout's, not a jump of
    // the slide.
    expect(live(panel).translateY).toBeLessThanOrEqual(before);
    expect(live(panel).translateY).toBeGreaterThan(0);
    await vi.waitFor(() => expect(live(panel).translateY).toBe(0));
    expect(panel.y).toBe(170);
    expect(live(panel).alpha).toBe(1);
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
    await vi.waitFor(() => expect(live(panel).translateY).toBeGreaterThan(0));
    // Half of the panel's 80 units, at most.
    expect(live(panel).translateY).toBeLessThanOrEqual(40);
    expect(live(panel).translateY).toBeGreaterThan(20);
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

test('toggled rapidly: one view, at rest where layout puts it, and one exit', async () => {
  const [open, setOpen] = createSignal(false);
  const onExited = vi.fn();
  const panels = new Set<ElementNode>();
  let column!: ElementNode;
  const dispose = renderer.render(() => (
    <view ref={column} display="flex" flexDirection="column">
      <view width={100} height={30} />
      <Presence
        when={open()}
        motion="slide-up"
        onExited={onExited}
        ref={(node: ElementNode) => panels.add(node)}
        width={100}
        height={40}
      />
    </view>
  ));
  const shown = () => column.children.filter((c) => panels.has(c));
  try {
    // Nine toggles, some in one task, some a microtask or a frame apart.
    for (let i = 0; i < 9; i++) {
      setOpen((o) => !o);
      expect(shown().length).toBeLessThanOrEqual(1);
      if (i % 3 === 0) await Promise.resolve();
      if (i % 2 === 0) await frame();
    }
    await vi.waitFor(() => {
      const [panel] = shown() as [ElementNode];
      expect([live(panel).alpha, live(panel).translateY, panel.y]).toEqual([
        1, 0, 30,
      ]);
    });
    expect(panels.size).toBe(1);
    expect(onExited).not.toHaveBeenCalled();
    setOpen(false);
    await vi.waitFor(() => expect(shown()).toHaveLength(0));
    expect(onExited).toHaveBeenCalledTimes(1);
  } finally {
    dispose();
  }
});

test('closing mid-enter turns the same view round with its speed', async () => {
  const [when, setWhen] = createSignal(false);
  let view!: ElementNode;
  const dispose = renderer.render(() => {
    const presence = useTransition({
      when,
      motion: {
        from: { translateY: 100 },
        enter: { duration: 1000, easing: 'linear' },
        exit: { duration: 1000, easing: 'ease-in-out' },
      },
    });
    return (
      <Show when={presence.mounted()}>
        <view
          ref={(node: ElementNode) => {
            view = node;
            presence.ref(node);
          }}
          width={100}
          height={50}
        />
      </Show>
    );
  });
  try {
    setWhen(true);
    await vi.waitFor(() => {
      expect(live(view).translateY).toBeGreaterThan(0);
      expect(live(view).translateY).toBeLessThan(80);
    });
    const reversed = live(view).translateY;
    setWhen(false);
    // Taken over, not stopped: it goes on rising a moment before it falls.
    await frame();
    await frame();
    expect(live(view).translateY).toBeLessThan(reversed);
  } finally {
    dispose();
  }
});

test('a view the app keeps mounted comes back after its exit', async () => {
  const [when, setWhen] = createSignal(true);
  const onExited = vi.fn();
  let view!: ElementNode;
  const dispose = renderer.render(() => {
    const presence = useTransition({ when, motion: 'slide-up', onExited });
    return (
      <view
        ref={(node: ElementNode) => {
          view = node;
          presence.ref(node);
        }}
        width={100}
        height={50}
      />
    );
  });
  try {
    setWhen(false);
    await vi.waitFor(() => expect(onExited).toHaveBeenCalledTimes(1));
    expect(live(view).alpha).toBe(0);
    setWhen(true);
    await vi.waitFor(() => {
      expect(live(view).alpha).toBe(1);
      expect(live(view).translateY).toBe(0);
    });
  } finally {
    dispose();
  }
});

test('onAfterLayout runs once after layout; a waiting callback queues no pass', async () => {
  const [above, setAbove] = createSignal(0);
  let box!: ElementNode;
  const dispose = renderer.render(() => (
    <view display="flex" flexDirection="column">
      <Show when={above() > 0}>
        <view width={10} height={above()} />
      </Show>
      <view ref={box} width={10} height={10} />
    </view>
  ));
  try {
    await Promise.resolve();
    const seen: number[] = [];
    setAbove(30);
    onAfterLayout(() => seen.push(box.y));
    expect(seen).toEqual([]);
    await Promise.resolve();
    // After the pass the insertion queued: where layout put the box.
    expect(seen).toEqual([30]);

    // Waiting: no pass of its own, however long; the next one runs it.
    // (The renderer runs a queued pass again in its next frame: let it.)
    await frame();
    await frame();
    const waited = vi.fn(() => box.y);
    onAfterLayout(waited, true);
    await frame();
    await frame();
    expect(waited).not.toHaveBeenCalled();
    setAbove(0);
    await Promise.resolve();
    expect(waited).toHaveBeenCalledTimes(1);
    expect(waited).toHaveReturnedWith(0);
    setAbove(20);
    await Promise.resolve();
    expect(waited).toHaveBeenCalledTimes(1);
  } finally {
    dispose();
  }
});
