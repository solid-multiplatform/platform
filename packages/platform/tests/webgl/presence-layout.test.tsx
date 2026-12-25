// Presence lands where layout puts it (motion-core-06) and turns round on
// the same view (motion-core-24), on the WebGL renderer. An entering view in
// a flex column moves by its render offset, which layout never touches, so
// a layout pass mid-run moves where it lands without a jump, and the
// painted box (absY) is layout's y plus the offset at every frame.
import type { ElementNode } from '@solid-multiplatform/platform';
import { Presence } from '@solid-multiplatform/platform/app';
import { createSignal, Show } from 'solid-js';
import { expect, test, vi } from 'vitest';
import { frameCount, render, settle } from './setup';

// Long and linear, so a run can be caught in the middle.
const DURATION = 1500;
const slide = {
  from: { alpha: 0, translateY: '100%' },
  enter: { duration: DURATION, easing: 'linear' },
  exit: { duration: DURATION, easing: 'linear' },
} as const;

const PANEL = 0x3c9d5dff;

const nextFrame = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

// core-engine-04 (flipped in layout-u01): the element reads where its
// motion is heading; where it is painted now is the backend's value.
const live = (node: ElementNode) =>
  node.lng as unknown as { alpha: number; translateY: number };

/** Column at y 50: a 80 high header, then (banner), then the panel, 30 apart. */
function scene() {
  const [open, setOpen] = createSignal(false);
  const [banner, setBanner] = createSignal(false);
  let column!: ElementNode;
  let panel: ElementNode | undefined;
  const dispose = render(() => (
    <view
      ref={column}
      x={100}
      y={50}
      width={400}
      height={800}
      display="flex"
      flexDirection="column"
      gap={30}
    >
      <view width={400} height={80} color={0x2d3e57ff} />
      <Show when={banner()}>
        <view width={400} height={60} color={0x5b7aa8ff} />
      </Show>
      <Presence
        when={open()}
        motion={slide}
        ref={(node: ElementNode) => (panel = node)}
        width={400}
        height={80}
        color={PANEL}
      />
    </view>
  ));
  return {
    column,
    panel: () => panel!,
    /** The column's panels: one, however often it entered and exited. */
    panels: () => column.children.filter((child) => child.color === PANEL),
    setOpen,
    setBanner,
    dispose,
    /** Where the panel is painted, against where layout put it. */
    painted: () => panel!.lng.absY - column.lng.absY,
  };
}

test('a slide lands at the y layout gives it, painted at layout y plus its offset', async () => {
  const s = scene();
  try {
    await settle();
    s.setOpen(true);
    const panel = s.panel();
    // Hidden at once, before layout has placed it.
    expect(live(panel).alpha).toBe(0);
    await vi.waitFor(() => expect(live(panel).translateY).toBeGreaterThan(0));
    // Layout's y from the first frame on; the offset is the panel's height.
    expect(panel.y).toBe(110);
    expect(live(panel).translateY).toBeLessThanOrEqual(80);
    for (let i = 0; i < 5; i++) {
      await nextFrame();
      expect(panel.y).toBe(110);
      expect(s.painted()).toBeCloseTo(110 + live(panel).translateY, 5);
    }
    await vi.waitFor(() => expect(live(panel).translateY).toBe(0), {
      timeout: 3000,
    });
    expect([panel.y, live(panel).alpha, s.painted()]).toEqual([110, 1, 110]);
  } finally {
    s.dispose();
  }
});

test('a sibling added mid-enter moves where the slide lands, without a jump', async () => {
  const s = scene();
  try {
    await settle();
    s.setOpen(true);
    const panel = s.panel();
    await vi.waitFor(() => {
      expect(live(panel).translateY).toBeGreaterThan(0);
      expect(live(panel).translateY).toBeLessThan(60);
    });
    const before = live(panel).translateY;
    s.setBanner(true);
    // The layout pass the insertion queued, before any frame.
    await Promise.resolve();
    expect(panel.y).toBe(200);
    // The offset is where it was: only layout moved the panel.
    expect(live(panel).translateY).toBe(before);
    await nextFrame();
    expect(s.painted()).toBeCloseTo(200 + live(panel).translateY, 5);
    expect(live(panel).translateY).toBeLessThanOrEqual(before);
    await vi.waitFor(() => expect(live(panel).translateY).toBe(0), {
      timeout: 3000,
    });
    expect([panel.y, s.painted()]).toEqual([200, 200]);
  } finally {
    s.dispose();
  }
});

test('reversing mid-exit turns the same view round, continuously, and nothing runs after', async () => {
  const request = vi.spyOn(window, 'requestAnimationFrame');
  const s = scene();
  try {
    s.setOpen(true);
    const panel = s.panel();
    // Entered: alpha is 0 from the mount until the entrance has run.
    await vi.waitFor(
      () => {
        expect(live(panel).alpha).toBe(1);
        expect(live(panel).translateY).toBe(0);
      },
      { timeout: 3000 },
    );
    s.setOpen(false);
    await vi.waitFor(() => {
      expect(live(panel).translateY).toBeGreaterThan(20);
      expect(live(panel).translateY).toBeLessThan(60);
    });
    const before = live(panel).translateY;
    const start = performance.now();
    s.setOpen(true);
    await nextFrame();
    // Not back to the entering pose (80), not snapped to rest (0): from
    // here, no further than twice the run's speed takes it in the time.
    const speed = 80 / DURATION;
    expect(Math.abs(live(panel).translateY - before)).toBeLessThan(
      2 * speed * (performance.now() - start) + 2,
    );
    expect(s.panel()).toBe(panel);
    expect(s.panels()).toEqual([panel]);
    await vi.waitFor(
      () => {
        expect(live(panel).translateY).toBe(0);
        expect(live(panel).alpha).toBe(1);
      },
      { timeout: 3000 },
    );
    expect([panel.y, s.painted()]).toEqual([110, 110]);
    expect(s.panels()).toEqual([panel]);

    // Settled: no frame is requested or drawn while the scene is idle.
    await settle();
    const frames = frameCount();
    request.mockClear();
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
    expect(frameCount()).toBe(frames);
    expect(request).not.toHaveBeenCalled();
  } finally {
    s.dispose();
    request.mockRestore();
  }
});

test('a slide sized by its text starts from its full height once the text is measured', async () => {
  // The panel's height is its text's, and a text is measured in the frame
  // that first draws it: when the entrance starts, after the first layout,
  // the panel is 0 high, and 100% of it is nothing.
  const [open, setOpen] = createSignal(false);
  let column!: ElementNode;
  let panel: ElementNode | undefined;
  const dispose = render(() => (
    <view
      ref={column}
      x={100}
      y={50}
      width={400}
      height={800}
      display="flex"
      flexDirection="column"
      gap={30}
    >
      <view width={400} height={80} color={0x2d3e57ff} />
      <Presence
        when={open()}
        motion={slide}
        ref={(node: ElementNode) => (panel = node)}
        display="flex"
        flexDirection="column"
        width={400}
        color={PANEL}
      >
        <text fontSize={30}>Saved to your library</text>
      </Presence>
    </view>
  ));
  try {
    await settle();
    setOpen(true);
    // Every frame the panel is seen in: from where it is laid out plus an
    // offset of its own full height, falling at the run's linear speed.
    const seen: { h: number; ty: number; alpha: number }[] = [];
    for (let i = 0; i < 6; i++) {
      await nextFrame();
      const p = panel!;
      if (live(p).alpha > 0)
        seen.push({
          h: p.height,
          ty: live(p).translateY,
          alpha: live(p).alpha,
        });
      expect(s(p)).toBeCloseTo(110 + live(p).translateY, 5);
    }
    expect(seen.length).toBeGreaterThan(3);
    const first = seen[0]!;
    expect(first.h).toBeGreaterThan(20);
    // Within a few frames of the run's start: not 0, which is a fade.
    expect(first.ty).toBeGreaterThan(first.h * 0.9);
    for (const frame of seen) expect(frame.h).toBe(first.h);
    await vi.waitFor(() => expect(live(panel!).translateY).toBe(0), {
      timeout: 3000,
    });
    expect([panel!.y, live(panel!).alpha, s(panel!)]).toEqual([110, 1, 110]);
  } finally {
    dispose();
  }

  /** Where the panel is painted, against the column. */
  function s(p: ElementNode) {
    return p.lng.absY - column.lng.absY;
  }
});
