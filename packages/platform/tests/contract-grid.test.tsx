// Contract tests: Grid (navigation, looping, selected, scroll,
// onSelectedChanged).
//
// Pins today's behaviour (1.6.4) through the public surface: keys go through
// the focus manager's real keydown listener; assertions read the focused
// element, callback arguments and final x/y. Animations are off so y is final.
import * as v from 'vitest';
import * as s from 'solid-js';
import * as lng from '@solid-multiplatform/platform';
import {
  Grid,
  useFocusManager,
  type GridItemProps,
  type KeyEventTarget,
} from '@solid-multiplatform/platform/primitives';
import { createScenePointer, type ScenePointer } from '../src/sdk/input.js';
import { renderer } from './setup.js';

// Real KeyboardEvents on the target the focus manager listens to. A private
// target (instead of `document`) keeps listeners other files leave on
// `document` (vitest isolate: false) from handling a press twice.
const keys = new EventTarget();
const flush = () => new Promise<void>((r) => setTimeout(r, 0));

async function press(...names: string[]) {
  for (const key of names) {
    keys.dispatchEvent(new KeyboardEvent('keydown', { key }));
    await flush();
  }
}

async function mount(ui: () => s.JSX.Element) {
  const dispose = renderer.render(() => {
    useFocusManager(undefined, keys as unknown as KeyEventTarget);
    return ui();
  }) as unknown as () => void;
  await flush();
  return dispose;
}

const focusedId = () => lng.activeElement()?.id;

const Cell = (p: GridItemProps<number>) => (
  <view id={`g${p.index}`} x={p.x} y={p.y} width={p.width} height={p.height} />
);

// 10 items in 3 columns, 100x50 cells with itemOffset 10:
//   g0 g1 g2
//   g3 g4 g5
//   g6 g7 g8
//   g9
const tenItems = Array.from({ length: 10 }, (_, i) => i);

let dispose: (() => void) | undefined;
const animationsEnabled = lng.Config.animationsEnabled;

v.beforeAll(() => {
  lng.Config.animationsEnabled = false;
});
v.afterAll(() => {
  lng.Config.animationsEnabled = animationsEnabled;
});
v.afterEach(() => {
  dispose?.();
  dispose = undefined;
});

async function walk(sequence: string[], read: () => unknown) {
  const seen: unknown[] = [];
  for (const key of sequence) {
    await press(key);
    seen.push(read());
  }
  return seen;
}

v.describe('Grid', () => {
  v.it(
    'lays out cells from columns/itemWidth/itemHeight/itemOffset',
    async () => {
      let grid!: lng.ElementNode;
      dispose = await mount(() => (
        <view width={1920} height={1080}>
          <Grid
            ref={grid}
            autofocus
            y={20}
            items={tenItems}
            columns={3}
            itemWidth={100}
            itemHeight={50}
            itemOffset={10}
          >
            {Cell}
          </Grid>
        </view>
      ));
      v.expect(grid.children.map((c) => [c.x, c.y])).toEqual([
        [0, 0],
        [110, 0],
        [220, 0],
        [0, 60],
        [110, 60],
        [220, 60],
        [0, 120],
        [110, 120],
        [220, 120],
        [0, 180],
      ]);
      // 4 rows * (50 + 10)
      v.expect(grid.height).toBe(240);
      v.expect([grid.y, focusedId()]).toEqual([20, 'g0']);
    },
  );

  v.it(
    'navigation: Left/Right stay in the row, Up/Down move by a row; at an edge the key bubbles; y scrolls by row',
    async () => {
      let grid!: lng.ElementNode;
      const parent = v.vi.fn(() => true);
      dispose = await mount(() => (
        <view
          width={1920}
          height={1080}
          onRight={parent}
          onLeft={parent}
          onUp={parent}
          onDown={parent}
        >
          <Grid
            ref={grid}
            autofocus
            y={20}
            items={tenItems}
            columns={3}
            itemWidth={100}
            itemHeight={50}
            itemOffset={10}
          >
            {Cell}
          </Grid>
        </view>
      ));
      const seen = await walk(
        [
          'ArrowRight',
          'ArrowRight',
          'ArrowRight', // end of row: bubbles
          'ArrowLeft',
          'ArrowDown',
          'ArrowDown',
          'ArrowDown', // g7 + 3 = 10 is past the end: bubbles (does not go to g9)
          'ArrowRight',
          'ArrowUp',
          'ArrowUp',
          'ArrowUp', // top row: bubbles
        ],
        () => [focusedId(), grid.y, parent.mock.calls.length],
      );
      v.expect(seen).toEqual([
        ['g1', 20, 0],
        ['g2', 20, 0],
        ['g2', 20, 1],
        ['g1', 20, 1],
        ['g4', -40, 1],
        ['g7', -100, 1],
        ['g7', -100, 2],
        ['g8', -100, 2],
        ['g5', -40, 2],
        ['g2', 20, 2],
        ['g2', 20, 3],
      ]);
    },
  );

  v.it(
    'looping: Left/Right wrap within the row, Up/Down wrap to the same column',
    async () => {
      let grid!: lng.ElementNode;
      const parent = v.vi.fn(() => true);
      dispose = await mount(() => (
        <view
          width={1920}
          height={1080}
          onRight={parent}
          onLeft={parent}
          onUp={parent}
          onDown={parent}
        >
          <Grid
            ref={grid}
            autofocus
            looping
            y={20}
            items={tenItems}
            columns={3}
            itemWidth={100}
            itemHeight={50}
            itemOffset={10}
          >
            {Cell}
          </Grid>
        </view>
      ));
      const seen = await walk(
        [
          'ArrowRight',
          'ArrowRight',
          'ArrowRight', // g2 -> g0
          'ArrowLeft', // g0 -> g2
          'ArrowDown',
          'ArrowDown',
          'ArrowDown', // g8 -> g2
          'ArrowDown',
          'ArrowRight', // g5 -> g3
          'ArrowUp',
          'ArrowUp', // g0 -> g9 (last row, same column)
          'ArrowUp',
          'ArrowUp',
          'ArrowLeft', // g3 -> g5
        ],
        () => [focusedId(), grid.y],
      );
      v.expect(seen).toEqual([
        ['g1', 20],
        ['g2', 20],
        ['g0', 20],
        ['g2', 20],
        ['g5', -40],
        ['g8', -100],
        ['g2', 20],
        ['g5', -40],
        ['g3', -40],
        ['g0', 20],
        ['g9', -160],
        ['g6', -100],
        ['g3', -40],
        ['g5', -40],
      ]);
      v.expect(parent).not.toHaveBeenCalled();
    },
  );

  v.it('scroll="none": y does not follow the focused row', async () => {
    let grid!: lng.ElementNode;
    dispose = await mount(() => (
      <view width={1920} height={1080}>
        <Grid
          ref={grid}
          autofocus
          scroll="none"
          y={20}
          items={tenItems}
          columns={3}
          itemWidth={100}
          itemHeight={50}
        >
          {Cell}
        </Grid>
      </view>
    ));
    await press('ArrowDown', 'ArrowDown');
    v.expect([focusedId(), grid.y]).toEqual(['g6', 20]);
  });

  v.it(
    'onSelectedChanged is called as (idx, grid, elm) with this = grid; once on mount',
    async () => {
      let grid!: lng.ElementNode;
      const calls: unknown[][] = [];
      dispose = await mount(() => (
        <view width={1920} height={1080}>
          <Grid
            ref={grid}
            autofocus
            items={tenItems}
            columns={3}
            itemWidth={100}
            itemHeight={50}
            onSelectedChanged={function (this: unknown, ...args) {
              calls.push([
                this === grid,
                args.length,
                args[0],
                args[1] === grid,
                args[2]?.id,
              ]);
            }}
          >
            {Cell}
          </Grid>
        </view>
      ));
      v.expect(calls).toEqual([[true, 3, 0, true, 'g0']]);
      calls.length = 0;
      await press('ArrowRight', 'ArrowDown', 'ArrowRight', 'ArrowRight');
      // The last Right is at the row end: no call.
      v.expect(calls).toEqual([
        [true, 3, 1, true, 'g1'],
        [true, 3, 4, true, 'g4'],
        [true, 3, 5, true, 'g5'],
      ]);
    },
  );

  v.it(
    'selected: initial and reactive values move focus and scroll; onSelectedChanged fires once on mount with selected',
    async () => {
      let grid!: lng.ElementNode;
      const [sel, setSel] = s.createSignal(4);
      const calls: unknown[][] = [];
      dispose = await mount(() => (
        <view width={1920} height={1080}>
          <Grid
            ref={grid}
            autofocus
            selected={sel()}
            items={tenItems}
            columns={3}
            itemWidth={100}
            itemHeight={50}
            onSelectedChanged={(idx, _grid, elm) => calls.push([idx, elm?.id])}
          >
            {Cell}
          </Grid>
        </view>
      ));
      // Row 1, 50 high, no itemOffset.
      v.expect([focusedId(), grid.y]).toEqual(['g4', -50]);
      // One move, one report: focus enters on the selected cell (the selected
      // effect and the grid's onFocus each reported it, twice).
      v.expect(calls).toEqual([[4, 'g4']]);
      calls.length = 0;

      setSel(8);
      await flush();
      v.expect([focusedId(), grid.y]).toEqual(['g8', -100]);
      v.expect(calls).toEqual([[8, 'g8']]);

      await press('ArrowLeft');
      v.expect(focusedId()).toBe('g7');
    },
  );

  v.it(
    'selected on an unfocused grid moves its cursor, not focus; scrollToIndex focuses',
    async () => {
      let grid!: lng.ElementNode;
      const [sel, setSel] = s.createSignal(0);
      dispose = await mount(() => (
        <view width={1920} height={1080}>
          <view id="outside" autofocus width={50} height={50} />
          <Grid
            ref={grid}
            y={0}
            selected={sel()}
            items={tenItems}
            columns={3}
            itemWidth={100}
            itemHeight={50}
          >
            {Cell}
          </Grid>
        </view>
      ));
      v.expect(focusedId()).toBe('outside');
      setSel(5);
      await flush();
      v.expect(focusedId()).toBe('outside');
      v.expect([grid.selected, grid.y]).toEqual([5, -50]);
      grid.setFocus();
      await flush();
      v.expect(focusedId()).toBe('g5');
      (grid as unknown as { scrollToIndex(index: number): void }).scrollToIndex(
        9,
      );
      await flush();
      v.expect([focusedId(), grid.y]).toEqual(['g9', -150]);
    },
  );
});

v.describe('Grid: a tap is activation', () => {
  const entered: number[] = [];
  const TapCell = (p: GridItemProps<number>) => (
    <view
      id={`g${p.index}`}
      x={p.x}
      y={p.y}
      width={p.width}
      height={p.height}
      onEnter={() => {
        entered.push(p.index);
        return true;
      }}
    />
  );
  const tap = (pointer: ScenePointer, node: lng.ElementNode) => {
    const point = {
      x: (node.absX || 0) + node.width / 2,
      y: (node.absY || 0) + node.height / 2,
    };
    pointer.down(1, point);
    pointer.up(1, point);
  };

  v.beforeEach(() => {
    entered.length = 0;
  });

  for (const focusedFirst of [true, false]) {
    v.it(
      `a tap on cell 7 of ${focusedFirst ? 'a focused' : 'an unfocused'} grid focuses and activates it once; Right goes to 8`,
      async () => {
        let app!: lng.ElementNode;
        let grid!: lng.ElementNode;
        let other!: lng.ElementNode;
        const changes: number[] = [];
        dispose = await mount(() => (
          <view ref={app} width={1920} height={1080}>
            <view
              ref={other}
              id="other"
              x={1500}
              width={100}
              height={100}
              autofocus={!focusedFirst}
              onEnter={() => true}
            />
            <Grid
              ref={grid}
              autofocus={focusedFirst}
              items={tenItems}
              columns={3}
              itemWidth={100}
              itemHeight={50}
              itemOffset={10}
              onSelectedChanged={(index) => changes.push(index)}
            >
              {TapCell}
            </Grid>
          </view>
        ));
        const pointer = createScenePointer(app);
        try {
          v.expect(focusedId()).toBe(focusedFirst ? 'g0' : 'other');
          changes.length = 0;
          tap(pointer, grid.children[7] as lng.ElementNode);
          await flush();
          await flush();
          v.expect(focusedId()).toBe('g7');
          v.expect(grid.selected).toBe(7);
          v.expect(entered).toEqual([7]);
          // The tapped cell stays where the finger is: a tap does not scroll.
          v.expect(grid.y).toBe(0);
          await press('ArrowRight');
          v.expect(focusedId()).toBe('g8');
          // The tap is a move as a key's is: reported once, as a Row does.
          v.expect(changes).toEqual([7, 8]);
          await press('ArrowUp');
          v.expect(focusedId()).toBe('g5');
          v.expect(entered).toEqual([7]);
          // Leaving and coming back enters on the cell focus left.
          other.setFocus();
          await flush();
          grid.setFocus();
          await flush();
          v.expect(focusedId()).toBe('g5');
        } finally {
          pointer.dispose();
        }
      },
    );
  }

  // The grid reports a move once even though autofocus forwards twice; the
  // de-duplication must not swallow a later move to the same cell.
  v.it(
    'onSelectedChanged reports every entry and every move after a tap, as a Row does',
    async () => {
      let app!: lng.ElementNode;
      let grid!: lng.ElementNode;
      let other!: lng.ElementNode;
      const changes: number[] = [];
      dispose = await mount(() => (
        <view ref={app} width={1920} height={1080}>
          <view
            ref={other}
            id="other"
            x={1500}
            width={100}
            height={100}
            onEnter={() => true}
          />
          <Grid
            ref={grid}
            autofocus
            selected={3}
            items={tenItems}
            columns={3}
            itemWidth={100}
            itemHeight={50}
            onSelectedChanged={(index) => changes.push(index)}
          >
            {TapCell}
          </Grid>
        </view>
      ));
      const pointer = createScenePointer(app);
      try {
        v.expect([focusedId(), changes]).toEqual(['g3', [3]]);
        // Out and back in on the same cell, twice: each entry is reported.
        for (let i = 0; i < 2; i++) {
          other.setFocus();
          await flush();
          grid.setFocus();
          await flush();
        }
        v.expect([focusedId(), changes]).toEqual(['g3', [3, 3, 3]]);
        // Right, a tap back on the cell it came from, Right again.
        await press('ArrowRight');
        tap(pointer, grid.children[3] as lng.ElementNode);
        await flush();
        await flush();
        v.expect(focusedId()).toBe('g3');
        changes.length = 0;
        await press('ArrowRight');
        v.expect([focusedId(), changes]).toEqual(['g4', [4]]);
      } finally {
        pointer.dispose();
      }
    },
  );
});

v.describe('Grid: selected before its items', () => {
  v.it(
    'a selected set while the grid is empty waits, and focus enters on it when the items arrive',
    async () => {
      let grid!: lng.ElementNode;
      const [items, setItems] = s.createSignal<number[]>([]);
      const [sel, setSel] = s.createSignal(0);
      dispose = await mount(() => (
        <view width={1920} height={1080}>
          <view id="outside" autofocus width={10} height={10} />
          <Grid
            ref={grid}
            selected={sel()}
            items={items()}
            columns={3}
            itemWidth={100}
            itemHeight={50}
          >
            {Cell}
          </Grid>
        </view>
      ));
      setSel(5);
      await flush();
      setItems(tenItems);
      await flush();
      v.expect(focusedId()).toBe('outside');
      grid.setFocus();
      await flush();
      v.expect([focusedId(), grid.y]).toEqual(['g5', -50]);
    },
  );
});

v.describe('Grid: columns fit its width', () => {
  const Plain = (p: GridItemProps<number>) => (
    <view x={p.x} y={p.y} width={p.width} height={p.height} />
  );
  const twelve = Array.from({ length: 12 }, (_, i) => i);
  const columnsOf = (grid: lng.ElementNode) =>
    new Set(grid.children.map((c) => c.x)).size;
  const rightEdge = (grid: lng.ElementNode) =>
    Math.max(...grid.children.map((c) => (c.x || 0) + (c.width || 0)));

  for (const [width, columns, itemWidth] of [
    [390, 2, 187],
    [1280, 7, 169],
    [1920, 11, 160],
  ] as const) {
    v.it(
      `minItemWidth 160, gap 16 at width ${width}: ${columns} columns of ${itemWidth}`,
      async () => {
        let grid!: lng.ElementNode;
        dispose = await mount(() => (
          <view width={width} height={1080}>
            <Grid ref={grid} items={twelve} minItemWidth={160} itemOffset={16}>
              {Plain}
            </Grid>
          </view>
        ));
        v.expect(columnsOf(grid)).toBe(columns);
        v.expect(grid.children[0]!.width).toBe(itemWidth);
        // Square cells unless a height or a ratio is given.
        v.expect(grid.children[0]!.height).toBe(itemWidth);
        v.expect(rightEdge(grid)).toBeLessThanOrEqual(width);
        v.expect(grid.children[columns]!.y).toBe(itemWidth + 16);
      },
    );
  }

  v.it(
    'an explicit width wins over the parent, and follows changes',
    async () => {
      let grid!: lng.ElementNode;
      const [width, setWidth] = s.createSignal(390);
      dispose = await mount(() => (
        <view width={1920} height={1080}>
          <Grid
            ref={grid}
            width={width()}
            items={twelve}
            minItemWidth={160}
            itemOffset={16}
            itemAspectRatio={16 / 9}
          >
            {Plain}
          </Grid>
        </view>
      ));
      v.expect(columnsOf(grid)).toBe(2);
      v.expect(grid.children[0]!.width).toBe(187);
      v.expect(grid.children[0]!.height).toBe(Math.round((187 * 9) / 16));
      setWidth(1280);
      await flush();
      v.expect(columnsOf(grid)).toBe(7);
      v.expect(rightEdge(grid)).toBeLessThanOrEqual(1280);
    },
  );

  v.it(
    'with no columns and no minItemWidth, cells are at least 300 wide',
    async () => {
      let grid!: lng.ElementNode;
      dispose = await mount(() => (
        <view width={390} height={844}>
          <Grid ref={grid} items={twelve}>
            {Plain}
          </Grid>
        </view>
      ));
      // Was 4 columns of 300: 1200 wide on a 390 phone.
      v.expect(columnsOf(grid)).toBe(1);
      v.expect(grid.children[0]!.width).toBe(390);
      v.expect(rightEdge(grid)).toBeLessThanOrEqual(390);
    },
  );

  v.it(
    'an itemWidth without columns fits as many as the width holds',
    async () => {
      let grid!: lng.ElementNode;
      dispose = await mount(() => (
        <view width={1280} height={720}>
          <Grid
            ref={grid}
            items={twelve}
            itemWidth={300}
            itemHeight={200}
            itemOffset={20}
          >
            {Plain}
          </Grid>
        </view>
      ));
      v.expect(columnsOf(grid)).toBe(4);
      v.expect(grid.children[0]!.width).toBe(300);
      v.expect(rightEdge(grid)).toBeLessThanOrEqual(1280);
    },
  );

  v.it('a grid placed at x 40 fits what is left of its parent', async () => {
    let grid!: lng.ElementNode;
    dispose = await mount(() => (
      <view width={390} height={844}>
        <Grid
          ref={grid}
          x={40}
          items={twelve}
          minItemWidth={100}
          itemOffset={10}
        >
          {Plain}
        </Grid>
      </view>
    ));
    v.expect(columnsOf(grid)).toBe(3);
    v.expect(40 + rightEdge(grid)).toBeLessThanOrEqual(390);
  });

  v.it('a width of 0 and a huge width give whole, finite cells', async () => {
    let grid!: lng.ElementNode;
    const [width, setWidth] = s.createSignal(0);
    dispose = await mount(() => (
      <view width={1920} height={1080}>
        <Grid
          ref={grid}
          width={width()}
          items={twelve}
          minItemWidth={160}
          itemOffset={16}
        >
          {Plain}
        </Grid>
      </view>
    ));
    v.expect(columnsOf(grid)).toBe(1);
    v.expect([grid.children[0]!.width, grid.children[0]!.height]).toEqual([
      0, 0,
    ]);
    setWidth(100_000);
    await flush();
    // Every cell in one row: 12 columns, none narrower than 160.
    v.expect(columnsOf(grid)).toBe(12);
    v.expect(grid.children[0]!.width).toBeGreaterThanOrEqual(160);
    v.expect(Number.isFinite(grid.height)).toBe(true);
  });

  v.it(
    'explicit columns divide the width when no itemWidth is given',
    async () => {
      let grid!: lng.ElementNode;
      dispose = await mount(() => (
        <view width={390} height={844}>
          <Grid ref={grid} items={twelve} columns={3} itemOffset={15}>
            {Plain}
          </Grid>
        </view>
      ));
      v.expect(columnsOf(grid)).toBe(3);
      v.expect(grid.children[0]!.width).toBe(120);
      v.expect(rightEdge(grid)).toBe(390);
    },
  );
});
