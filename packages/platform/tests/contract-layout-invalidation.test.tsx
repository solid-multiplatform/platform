/**
 * Contract tests: layout invalidation (layout track, layout-u01).
 *
 * core-engine-01 / layout-overflow-01: a write to a layout input after the
 * first layout lays the node out again in the same microtask, with no
 * updateLayout() call and no updateLayoutOn. A write to a paint-only prop
 * lays nothing out.
 * core-engine-06: text `loaded` events batch into one layout of the parent.
 * core-engine-13: an onLayout that keeps invalidating stops after 8 rounds.
 * core-engine-04: a prop in motion reads its target, not the live value.
 */
import { describe, it, expect, vi } from 'vitest';
import * as s from 'solid-js';
import * as lng from '@solid-multiplatform/platform';
import { renderer } from './setup.js';
import { layoutRect } from '../src/core/utils.js';

/** The DOM backend measures text in a promise callback: one task settles it. */
const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

type Props = Record<string, unknown>;
type Probe = 'x' | 'y' | 'width' | 'height';

interface InvalidationRow {
  /** The prop written after the first layout. */
  prop: string;
  container: Props;
  kids: Props[];
  /** Index of the kid written to, or 'container'. */
  target: number | 'container';
  value: unknown;
  /** Kid index and the box value that the write moves. */
  probe: [number, Probe];
  before: number;
  after: number;
}

const sq = (width: number, height: number, extra: Props = {}): Props => ({
  width,
  height,
  ...extra,
});
const row = (extra: Props = {}): Props => ({ display: 'flex', ...extra });
const column = (extra: Props = {}): Props =>
  row({ flexDirection: 'column', ...extra });
const fixed = (extra: Props = {}): Props =>
  row({ flexBoundary: 'fixed', ...extra });

const rows: InvalidationRow[] = [
  // Sizes: a child's own size moves its next sibling.
  ...(['w', 'width'] as const).map((prop) => ({
    prop,
    container: row(),
    kids: [sq(50, 50), sq(60, 50)],
    target: 0,
    value: 100,
    probe: [1, 'x'] as [number, Probe],
    before: 50,
    after: 100,
  })),
  ...(['h', 'height'] as const).map((prop) => ({
    prop,
    container: column(),
    kids: [sq(50, 50), sq(50, 60)],
    target: 0,
    value: 80,
    probe: [1, 'y'] as [number, Probe],
    before: 50,
    after: 80,
  })),
  {
    prop: 'minWidth',
    container: row(),
    kids: [sq(50, 50), sq(60, 50)],
    target: 0,
    value: 80,
    probe: [1, 'x'],
    before: 50,
    after: 80,
  },
  {
    prop: 'minHeight',
    container: column(),
    kids: [sq(50, 50), sq(50, 60)],
    target: 0,
    value: 70,
    probe: [1, 'y'],
    before: 50,
    after: 70,
  },
  {
    prop: 'maxWidth',
    container: row(),
    kids: [{ text: 'Hi', maxWidth: 70, maxHeight: 20 }, sq(60, 50)],
    target: 0,
    value: 120,
    probe: [1, 'x'],
    before: 70,
    after: 120,
  },
  // Margins.
  {
    prop: 'marginLeft',
    container: row(),
    kids: [sq(50, 50), sq(60, 50)],
    target: 1,
    value: 10,
    probe: [1, 'x'],
    before: 50,
    after: 60,
  },
  {
    prop: 'marginTop',
    container: column(),
    kids: [sq(50, 50), sq(50, 60)],
    target: 1,
    value: 10,
    probe: [1, 'y'],
    before: 50,
    after: 60,
  },
  {
    prop: 'marginRight',
    container: row(),
    kids: [sq(50, 50), sq(60, 50)],
    target: 0,
    value: 10,
    probe: [1, 'x'],
    before: 50,
    after: 60,
  },
  {
    prop: 'marginBottom',
    container: column(),
    kids: [sq(50, 50), sq(50, 60)],
    target: 0,
    value: 10,
    probe: [1, 'y'],
    before: 50,
    after: 60,
  },
  {
    prop: 'margin',
    container: row(),
    kids: [sq(50, 50), sq(60, 50)],
    target: 0,
    value: 10,
    probe: [1, 'x'],
    before: 50,
    after: 70,
  },
  // Item props.
  {
    prop: 'flexGrow',
    container: fixed({ width: 300 }),
    kids: [sq(50, 50), sq(60, 50)],
    target: 0,
    value: 1,
    probe: [1, 'x'],
    before: 50,
    after: 240,
  },
  {
    prop: 'flexShrink',
    container: fixed({ width: 200 }),
    kids: [sq(150, 50), sq(150, 50)],
    target: 0,
    value: 1,
    probe: [1, 'x'],
    before: 150,
    after: 50,
  },
  {
    prop: 'flexBasis',
    container: row(),
    kids: [sq(50, 50), sq(60, 50)],
    target: 0,
    value: 80,
    probe: [1, 'x'],
    before: 50,
    after: 80,
  },
  {
    prop: 'flexOrder',
    container: row(),
    kids: [sq(50, 50), sq(60, 50)],
    target: 1,
    value: -1,
    probe: [1, 'x'],
    before: 50,
    after: 0,
  },
  {
    prop: 'flexItem',
    container: row(),
    kids: [sq(50, 50), sq(60, 50)],
    target: 0,
    value: false,
    probe: [1, 'x'],
    before: 50,
    after: 0,
  },
  {
    prop: 'alignSelf',
    container: row({ height: 100, alignItems: 'flexStart' }),
    kids: [sq(50, 50), sq(60, 50)],
    target: 0,
    value: 'flexEnd',
    probe: [0, 'y'],
    before: 0,
    after: 50,
  },
  // Container props.
  {
    prop: 'gap',
    container: row(),
    kids: [sq(50, 50), sq(60, 50)],
    target: 'container',
    value: 10,
    probe: [1, 'x'],
    before: 50,
    after: 60,
  },
  {
    prop: 'rowGap',
    container: column({ height: 100, flexWrap: 'wrap' }),
    kids: [sq(50, 60), sq(50, 60)],
    target: 'container',
    value: 10,
    probe: [1, 'x'],
    before: 50,
    after: 60,
  },
  {
    prop: 'columnGap',
    container: fixed({ width: 100, flexWrap: 'wrap' }),
    kids: [sq(60, 50), sq(60, 50)],
    target: 'container',
    value: 10,
    probe: [1, 'y'],
    before: 50,
    after: 60,
  },
  ...(['padding', 'paddingLeft'] as const).map((prop) => ({
    prop,
    container: row(),
    kids: [sq(50, 50), sq(60, 50)],
    target: 'container' as const,
    value: 10,
    probe: [0, 'x'] as [number, Probe],
    before: 0,
    after: 10,
  })),
  {
    prop: 'paddingTop',
    container: row(),
    kids: [sq(50, 50), sq(60, 50)],
    target: 'container',
    value: 10,
    probe: [0, 'y'],
    before: 0,
    after: 10,
  },
  {
    prop: 'paddingRight',
    container: fixed({ width: 300, justifyContent: 'flexEnd' }),
    kids: [sq(50, 50), sq(60, 50)],
    target: 'container',
    value: 10,
    probe: [1, 'x'],
    before: 240,
    after: 230,
  },
  {
    prop: 'paddingBottom',
    container: row({ height: 100, alignItems: 'flexEnd' }),
    kids: [sq(50, 50), sq(60, 50)],
    target: 'container',
    value: 10,
    probe: [0, 'y'],
    before: 50,
    after: 40,
  },
  {
    prop: 'flexDirection',
    container: row(),
    kids: [sq(50, 50), sq(60, 50)],
    target: 'container',
    value: 'column',
    probe: [1, 'y'],
    before: 0,
    after: 50,
  },
  {
    prop: 'flexWrap',
    container: fixed({ width: 100 }),
    kids: [sq(60, 50), sq(60, 50)],
    target: 'container',
    value: 'wrap',
    probe: [1, 'y'],
    before: 0,
    after: 50,
  },
  {
    prop: 'justifyContent',
    container: fixed({ width: 300 }),
    kids: [sq(50, 50), sq(60, 50)],
    target: 'container',
    value: 'flexEnd',
    probe: [0, 'x'],
    before: 0,
    after: 190,
  },
  {
    prop: 'alignItems',
    container: row({ height: 100 }),
    kids: [sq(50, 50), sq(60, 50)],
    target: 'container',
    value: 'center',
    probe: [0, 'y'],
    before: 0,
    after: 25,
  },
  {
    prop: 'display',
    container: { display: 'block' },
    kids: [sq(50, 50), sq(60, 50)],
    target: 'container',
    value: 'flex',
    probe: [1, 'x'],
    before: 0,
    after: 50,
  },
  {
    prop: 'direction',
    container: row(),
    kids: [sq(50, 50), sq(60, 50)],
    target: 'container',
    value: 'rtl',
    probe: [1, 'x'],
    before: 50,
    after: 0,
  },
];

/** Renders a container and its kids; a kid with `text` is a <text>. */
async function mount(container: Props, kids: Props[]) {
  let node!: lng.ElementNode;
  let layouts = 0;
  const dispose = renderer.render(() => (
    <view
      ref={node}
      {...container}
      onLayout={() => {
        layouts++;
      }}
    >
      {kids.map(({ text, ...props }) =>
        text === undefined ? (
          <view {...props} />
        ) : (
          <text {...props}>{text as string}</text>
        ),
      )}
    </view>
  ));
  await nextTask();
  return {
    node,
    kids: node.children as lng.ElementNode[],
    layouts: () => layouts,
    dispose,
  };
}

describe('contract: a layout input write lays out again in the same microtask', () => {
  it.each(rows.map((r) => [r.prop, r] as const))('%s', async (_name, r) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const m = await mount(r.container, r.kids);
    try {
      const [index, key] = r.probe;
      expect(m.kids[index]![key]).toBe(r.before);
      const target = r.target === 'container' ? m.node : m.kids[r.target]!;
      (target as unknown as Props)[r.prop] = r.value;
      await Promise.resolve();
      expect(m.kids[index]![key]).toBe(r.after);
    } finally {
      m.dispose();
      warn.mockRestore();
    }
  });

  it('a write of the value a prop already has lays nothing out', async () => {
    const m = await mount(row({ gap: 10 }), [sq(50, 50), sq(60, 50)]);
    const before = m.layouts();
    m.node.gap = 10;
    m.kids[0]!.width = 50;
    m.kids[0]!.flexGrow = undefined;
    await nextTask();
    expect(m.layouts()).toBe(before);
    m.dispose();
  });

  it('paint-only writes (color, alpha, scale, zIndex, rotation) and x/y lay nothing out', async () => {
    const m = await mount(row({ gap: 10 }), [sq(50, 50), sq(60, 50)]);
    const before = m.layouts();
    expect(before).toBeGreaterThanOrEqual(1);
    for (const node of [m.node, m.kids[0]!]) {
      node.color = 0xff0000ff;
      node.alpha = 0.5;
      node.scale = 1.2;
      node.zIndex = 3;
      node.rotation = 0.5;
      node.x = 7;
      node.y = 9;
    }
    await nextTask();
    expect(m.layouts()).toBe(before);
    m.dispose();
  });

  it('layoutRect runs a pending layout first: it reads the box a write a moment ago moved', async () => {
    const m = await mount(row(), [sq(50, 50), sq(60, 50)]);
    try {
      m.kids[0]!.width = 100;
      // Before the microtask: the plain read is the last layout's...
      expect(m.kids[1]!.x).toBe(50);
      // ...a geometry query lays out what is pending.
      expect(layoutRect(m.kids[1]!).x - layoutRect(m.node).x).toBe(100);
      expect(m.kids[1]!.x).toBe(100);
    } finally {
      m.dispose();
    }
  });
});

describe('contract: batched layout', () => {
  it('20 text `loaded` events in one synchronous batch lay the row out once', async () => {
    let layouts = 0;
    let rowNode!: lng.ElementNode;
    const labels = Array.from({ length: 20 }, (_, i) => `label ${i}`);
    const dispose = renderer.render(() => (
      <view
        ref={rowNode}
        display="flex"
        gap={4}
        onLayout={() => {
          layouts++;
        }}
      >
        {labels.map((label) => (
          <text>{label}</text>
        ))}
      </view>
    ));
    await nextTask();
    const before = layouts;
    const texts = rowNode.children as lng.ElementNode[];
    expect(texts).toHaveLength(20);
    for (const t of texts) {
      (t.lng as unknown as lng.IEventEmitter).emit('loaded', {
        type: 'text',
        dimensions: { w: 40, h: 20 },
      });
    }
    // Marked, not laid out: one layout after the batch.
    expect(layouts).toBe(before);
    await Promise.resolve();
    expect(layouts).toBe(before + 1);
    await nextTask();
    expect(layouts).toBe(before + 1);
    dispose();
  });

  it('a text measured 12 content-sized rows deep resizes every row in one flush, without a warning', async () => {
    // Before (review of layout-u01): each level of the size change took a
    // round, so past 8 levels the flush stopped with the outer rows stale.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const depth = 12;
    const rows: lng.ElementNode[] = [];
    const layouts: number[] = Array.from({ length: depth }, () => 0);
    let text!: lng.ElementNode;
    const nest = (level: number): s.JSX.Element =>
      level === depth ? (
        <text ref={text}>a</text>
      ) : (
        <view
          ref={(el) => (rows[level] = el)}
          display="flex"
          height={50}
          onLayout={() => {
            layouts[level]!++;
          }}
        >
          {nest(level + 1)}
        </view>
      );
    try {
      const dispose = renderer.render(() => <view>{nest(0)}</view>);
      await nextTask();
      const before = [...layouts];
      (text.lng as unknown as { w: number }).w = 300;
      (text.lng as unknown as lng.IEventEmitter).emit('loaded', {
        type: 'text',
        dimensions: { w: 300, h: 20 },
      });
      await Promise.resolve();
      expect(rows.map((r) => r.width)).toEqual(rows.map(() => 300));
      // One layout per row.
      expect(layouts.map((n, i) => n - before[i]!)).toEqual(
        layouts.map(() => 1),
      );
      expect(
        warn.mock.calls.filter((c) =>
          String(c[0]).startsWith('Layout did not settle'),
        ),
      ).toHaveLength(0);
      dispose();
    } finally {
      warn.mockRestore();
    }
  });

  it('20 tiles whose texts load in one batch lay out each tile and the row once', async () => {
    let rowLayouts = 0;
    let tileLayouts = 0;
    let rowNode!: lng.ElementNode;
    const texts: lng.ElementNode[] = [];
    const dispose = renderer.render(() => (
      <view
        ref={rowNode}
        display="flex"
        gap={4}
        onLayout={() => {
          rowLayouts++;
        }}
      >
        {Array.from({ length: 20 }, (_, i) => (
          <view
            display="flex"
            onLayout={() => {
              tileLayouts++;
            }}
          >
            <text ref={(el) => (texts[i] = el)}>{`label ${i}`}</text>
          </view>
        ))}
      </view>
    ));
    await nextTask();
    const rows = rowLayouts;
    const tiles = tileLayouts;
    for (const t of texts) {
      (t.lng as unknown as { w: number; h: number }).w = 40;
      (t.lng as unknown as { w: number; h: number }).h = 20;
      (t.lng as unknown as lng.IEventEmitter).emit('loaded', {
        type: 'text',
        dimensions: { w: 40, h: 20 },
      });
    }
    await Promise.resolve();
    expect(tileLayouts - tiles).toBe(20);
    expect(rowLayouts - rows).toBe(1);
    // Every tile took its text's width; the row holds them.
    const tilesInRow = rowNode.children as lng.ElementNode[];
    expect(tilesInRow.map((t) => t.width)).toEqual(tilesInRow.map(() => 40));
    expect(tilesInRow[19]!.x).toBe(19 * 44);
    expect(rowNode.width).toBe(20 * 40 + 19 * 4);
    dispose();
  });

  it('an onLayout that grows its own width each call stops after 8 rounds with one dev warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let calls = 0;
    let rowNode!: lng.ElementNode;
    try {
      const dispose = renderer.render(() => (
        <view>
          <view
            ref={rowNode}
            display="flex"
            onLayout={function (this: lng.ElementNode) {
              calls++;
              this.width = this.width + 1;
            }}
          >
            <view width={50} height={50} />
          </view>
        </view>
      ));
      await nextTask();
      expect(calls).toBe(8);
      const settle = warn.mock.calls.filter((c) =>
        String(c[0]).startsWith('Layout did not settle after 8 rounds'),
      );
      expect(settle).toHaveLength(1);
      expect(settle[0]![1]).toEqual([rowNode]);
      // Stopped: nothing is left queued.
      await nextTask();
      expect(calls).toBe(8);
      dispose();
    } finally {
      warn.mockRestore();
    }
  });

  it('a reactive width on a row with a flexGrow child relays out in the same microtask', async () => {
    const [w, setW] = s.createSignal(1280);
    let rowNode!: lng.ElementNode;
    let grow!: lng.ElementNode;
    const dispose = renderer.render(() => (
      <view ref={rowNode} display="flex" width={w()} height={100}>
        <view width={100} height={100} />
        <view ref={grow} flexGrow={1} height={100} />
      </view>
    ));
    await nextTask();
    expect(grow.x).toBe(100);
    expect(grow.width).toBe(1180);
    // The engine's write is a target, not an authored value.
    expect(Number.isNaN(grow._lbox.aw)).toBe(true);

    setW(1920);
    await Promise.resolve();
    expect(rowNode.width).toBe(1920);
    expect(grow.width).toBe(1820);
    dispose();
  });
});

describe('contract: a prop in motion reads its target', () => {
  it('a transitioned x or alpha reads the written value at once; a looping animate() keeps the target', async () => {
    let node!: lng.ElementNode;
    const dispose = renderer.render(() => (
      <view
        ref={node}
        x={0}
        width={50}
        height={50}
        alpha={1}
        transition={{ x: { duration: 200 }, alpha: { duration: 200 } }}
      />
    ));
    await nextTask();
    const live = node.lng as unknown as Record<string, number>;

    node.x = 100;
    expect(node.x).toBe(100);
    expect(live.x).toBe(0);

    node.alpha = 0.5;
    expect(node.alpha).toBe(0.5);
    expect(live.alpha).toBe(1);

    // A looping run never lands: the element keeps its target.
    const loop = node.animate({ alpha: 0 }, { duration: 200, loop: true });
    loop.start();
    expect(node.alpha).toBe(0.5);
    loop.stop();

    // A landing run reads its end value at once.
    node.animate({ x: 300 }, { duration: 200 }).start();
    expect(node.x).toBe(300);
    dispose();
  });

  it('layout places siblings by a transitioned width’s target while the backend still animates it', async () => {
    let grows!: lng.ElementNode;
    let next!: lng.ElementNode;
    const dispose = renderer.render(() => (
      <view display="flex" gap={10}>
        <view
          ref={grows}
          width={50}
          height={50}
          transition={{ width: { duration: 500 } }}
        />
        <view ref={next} width={60} height={50} />
      </view>
    ));
    await nextTask();
    expect(next.x).toBe(60);
    grows.width = 200;
    await Promise.resolve();
    expect((grows.lng as unknown as { w: number }).w).toBe(50);
    expect(grows.width).toBe(200);
    expect(next.x).toBe(210);
    dispose();
  });

  it('a stopped animate() run reads where it stopped; restore() reads the value before it', async () => {
    let node!: lng.ElementNode;
    const dispose = renderer.render(() => (
      <view ref={node} x={10} width={50} height={50} />
    ));
    await nextTask();
    const run = node.animate({ x: 400 }, { duration: 200 }).start();
    expect(node.x).toBe(400);
    // The backend moved it part of the way, then the run is stopped there.
    (node.lng as unknown as { x: number }).x = 123;
    run.stop();
    expect(node.x).toBe(123);
    run.start();
    expect(node.x).toBe(400);
    run.restore();
    expect(node.x).toBe((node.lng as unknown as { x: number }).x);
    expect(node.x).toBe(10);
    dispose();
  });
});
