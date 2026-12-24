// Contract tests: a container's selection follows focus, whatever moved it.
//
// A click, a hover on a pointer remote, Tab and setFocus() from code move
// focus without the container's own arrow keys. Every container on the new
// focus path still selects the child focus is in (Row/Column `selected`,
// Virtual's cursor, Grid's focused cell), so the next arrow moves on from the
// focused item. Such a move only reveals: a list does not scroll under a
// pointer that is over the item.
import * as v from 'vitest';
import { createSignal, For } from 'solid-js';
import * as lng from '@solid-multiplatform/platform';
import {
  Column,
  Grid,
  Modal,
  Row,
  VirtualGrid,
  VirtualRow,
  type GridItemProps,
} from '@solid-multiplatform/platform/primitives';
import { flush, mountTestApp, type TestApp } from './contract-focus-helpers.js';

const animationsEnabled = lng.Config.animationsEnabled;
let app: TestApp | undefined;

v.beforeAll(() => {
  // Positions are read right after a move: no transition in between.
  lng.Config.animationsEnabled = false;
});
v.afterAll(() => {
  lng.Config.animationsEnabled = animationsEnabled;
});
v.afterEach(() => {
  app?.dispose();
  app = undefined;
});

const focused = () => lng.activeElement();
const focusedId = () => focused()?.id;
const press = async (key: string, shiftKey = false) => {
  app!.keys.down(key, { shiftKey });
  app!.keys.up(key, { shiftKey });
  await flush();
};
const node = (id: string): lng.ElementNode => {
  const found = find(lng.rootNode, id);
  if (found === undefined) throw new Error(`no node ${id}`);
  return found;
};
function find(root: lng.ElementNode, id: string): lng.ElementNode | undefined {
  for (const child of root.children) {
    if (!lng.isElementNode(child)) continue;
    if (child.id === id) return child;
    const found = find(child, id);
    if (found !== undefined) return found;
  }
  return undefined;
}

const indices = (n: number) => Array.from({ length: n }, (_, i) => i);

interface ShelfRefs {
  column?: lng.ElementNode;
  rows: lng.ElementNode[];
  changes: string[];
}

/** A Column of `rows` Rows of `cards` 200x100 cards, `r<row>c<card>`. */
const Shelf = (props: { rows: number; cards: number; refs: ShelfRefs }) => (
  <Column
    ref={(n: lng.ElementNode) => (props.refs.column = n)}
    id="column"
    autofocus
    onSelectedChanged={(index, _el, _child, last) =>
      props.refs.changes.push(`column ${last}->${index}`)
    }
  >
    <For each={indices(props.rows)}>
      {(r) => (
        <Row
          ref={(n: lng.ElementNode) => (props.refs.rows[r] = n)}
          id={`r${r}`}
          height={100}
          onSelectedChanged={(index, _el, _child, last) =>
            props.refs.changes.push(`r${r} ${last}->${index}`)
          }
        >
          <For each={indices(props.cards)}>
            {(c) => (
              <view
                id={`r${r}c${c}`}
                width={200}
                height={100}
                onEnter={() => {}}
              />
            )}
          </For>
        </Row>
      )}
    </For>
  </Column>
);

v.describe('Row and Column follow focus', () => {
  v.it(
    'a click selects the card in every container; Down moves on from it',
    async () => {
      const refs: ShelfRefs = { rows: [], changes: [] };
      app = await mountTestApp(() => <Shelf rows={4} cards={5} refs={refs} />);
      v.expect(focusedId()).toBe('r0c0');
      refs.changes.length = 0;

      app.pointer.clickOn(node('r2c3'));
      await flush();
      v.expect(focusedId()).toBe('r2c3');
      v.expect(refs.column!.selected).toBe(2);
      v.expect(refs.rows[2]!.selected).toBe(3);
      // The containers hear it as an arrow would have told them: leaf first.
      v.expect(refs.changes).toEqual(['r2 0->3', 'column 0->2']);

      await press('ArrowDown');
      v.expect(focused()?.parent).toBe(refs.rows[3]);
      v.expect(refs.column!.selected).toBe(3);
    },
  );

  v.it('Tab selects what it focuses; Down moves on from there', async () => {
    const refs: ShelfRefs = { rows: [], changes: [] };
    app = await mountTestApp(() => <Shelf rows={4} cards={5} refs={refs} />);
    v.expect(focusedId()).toBe('r0c0');
    // r0c0 .. r0c4, r1c0 .. r1c4, r2c0, r2c1.
    for (let i = 0; i < 11; i++) await press('Tab');
    v.expect(focusedId()).toBe('r2c1');
    v.expect(refs.column!.selected).toBe(2);
    v.expect(refs.rows[2]!.selected).toBe(1);

    await press('ArrowDown');
    v.expect(focused()?.parent).toBe(refs.rows[3]);
    // Shift+Tab goes back through the same order.
    await press('Tab', true);
    v.expect(focusedId()).toBe('r2c4');
    v.expect(refs.column!.selected).toBe(2);
    v.expect(refs.rows[2]!.selected).toBe(4);
  });

  v.it(
    'hover focus selects the hovered card; Down moves on from it',
    async () => {
      const refs: ShelfRefs = { rows: [], changes: [] };
      app = await mountTestApp(() => <Shelf rows={4} cards={5} refs={refs} />);
      app.pointer.scene.setHoverFocus(true);
      app.pointer.moveOver(node('r2c3'));
      await flush();
      v.expect(focusedId()).toBe('r2c3');
      v.expect(refs.column!.selected).toBe(2);
      v.expect(refs.rows[2]!.selected).toBe(3);

      await press('ArrowDown');
      v.expect(focused()?.parent).toBe(refs.rows[3]);
    },
  );

  v.it('setFocus() from code selects the node in every container', async () => {
    const refs: ShelfRefs = { rows: [], changes: [] };
    app = await mountTestApp(() => <Shelf rows={4} cards={5} refs={refs} />);
    node('r3c2').setFocus();
    await flush();
    v.expect(refs.column!.selected).toBe(3);
    v.expect(refs.rows[3]!.selected).toBe(2);
    await press('ArrowUp');
    v.expect(focused()?.parent).toBe(refs.rows[2]);
    await press('ArrowRight');
    v.expect(focusedId()).toBe('r2c1');
  });

  v.it(
    'a selection of -1 or past the end is replaced by the focused child',
    async () => {
      const refs: ShelfRefs = { rows: [], changes: [] };
      app = await mountTestApp(() => <Shelf rows={2} cards={4} refs={refs} />);
      refs.rows[1]!.selected = -1;
      refs.column!.selected = 99;
      app.pointer.clickOn(node('r1c2'));
      await flush();
      v.expect(refs.column!.selected).toBe(1);
      v.expect(refs.rows[1]!.selected).toBe(2);
      await press('ArrowLeft');
      v.expect(focusedId()).toBe('r1c1');
    },
  );

  v.it('plinko: Down after a click keeps the clicked column', async () => {
    const rows: lng.ElementNode[] = [];
    app = await mountTestApp(() => (
      <Column autofocus plinko>
        <For each={indices(3)}>
          {(r) => (
            <Row ref={(n: lng.ElementNode) => (rows[r] = n)} height={100}>
              <For each={indices(4)}>
                {(c) => (
                  <view
                    id={`p${r}c${c}`}
                    width={200}
                    height={100}
                    onEnter={() => {}}
                  />
                )}
              </For>
            </Row>
          )}
        </For>
      </Column>
    ));
    app.pointer.clickOn(node('p1c3'));
    await flush();
    await press('ArrowDown');
    v.expect(focusedId()).toBe('p2c3');
  });

  v.it(
    'an arrow tells each container once: focus applying adds nothing',
    async () => {
      const refs: ShelfRefs = { rows: [], changes: [] };
      app = await mountTestApp(() => <Shelf rows={4} cards={5} refs={refs} />);
      refs.changes.length = 0;
      await press('ArrowRight');
      await press('ArrowDown');
      // Down: the Column selects row 1, whose forwardFocus selects its card
      // first. Focus applying a microtask later finds both in place.
      v.expect(refs.changes).toEqual(['r0 0->1', 'r1 0->0', 'column 0->1']);
    },
  );

  v.it(
    'a click does not scroll a card that is on screen, and reveals one that is not',
    async () => {
      const refs: ShelfRefs = { rows: [], changes: [] };
      // 12 cards of 200 and a gap of 30: card 8 starts at 1840, past 1920 - 200.
      app = await mountTestApp(() => <Shelf rows={1} cards={12} refs={refs} />);
      const row = refs.rows[0]!;
      app.pointer.clickOn(node('r0c3'));
      await flush();
      v.expect(focusedId()).toBe('r0c3');
      v.expect(row.x).toBe(0);

      // Half of card 8 is on screen: the click shows all of it, no more.
      app.pointer.click(1880, 50);
      await flush();
      v.expect(focusedId()).toBe('r0c8');
      v.expect(row.x).toBe(1920 - (8 * 230 + 200));
      // An arrow still steps as the scroll mode says.
      await press('ArrowRight');
      v.expect(focusedId()).toBe('r0c9');
      v.expect(row.x).toBeLessThan(1920 - (8 * 230 + 200));
    },
  );

  // A pointer remote focuses what it hovers: a reveal that moved the card
  // away from the pointer would focus its neighbour on the next move, and the
  // row would creep on by itself.
  v.it(
    'hover over a half-shown card reveals it once; moving over it does not scroll again',
    async () => {
      const refs: ShelfRefs = { rows: [], changes: [] };
      app = await mountTestApp(() => <Shelf rows={1} cards={12} refs={refs} />);
      app.pointer.scene.setHoverFocus(true);
      const row = refs.rows[0]!;
      app.pointer.move(1880, 50);
      await flush();
      v.expect(focusedId()).toBe('r0c8');
      const x = row.x;
      v.expect(x).toBe(1920 - (8 * 230 + 200));
      for (const px of [1890, 1900, 1919, 1730]) {
        app.pointer.move(px, 50);
        await flush();
        v.expect(focusedId()).toBe('r0c8');
        v.expect(row.x).toBe(x);
      }
    },
  );
});

v.describe('VirtualRow follows focus', () => {
  const items = indices(50);
  const Rail = () => (
    <VirtualRow id="rail" each={items} displaySize={5} autofocus>
      {(item) => (
        <view id={`v${item()}`} width={200} height={100} onEnter={() => {}} />
      )}
    </VirtualRow>
  );

  v.it(
    'a click on window item 3 moves the cursor there; Right goes on',
    async () => {
      app = await mountTestApp(() => <Rail />);
      const rail = node('rail');
      v.expect(focusedId()).toBe('v0');
      app.pointer.clickOn(rail.children[3] as lng.ElementNode);
      await flush();
      v.expect(focusedId()).toBe('v3');
      v.expect(rail.cursor).toBe(3);
      v.expect(rail.selected).toBe(3);

      await press('ArrowRight');
      v.expect(focusedId()).toBe('v4');
      v.expect(rail.cursor).toBe(4);
      await press('ArrowRight');
      v.expect(focusedId()).toBe('v5');
      v.expect(rail.cursor).toBe(5);
      await press('ArrowLeft');
      v.expect(focusedId()).toBe('v4');
      v.expect(rail.cursor).toBe(4);
    },
  );

  v.it(
    'after the window has moved, a click maps the slot to its data item',
    async () => {
      app = await mountTestApp(() => <Rail />);
      const rail = node('rail');
      for (let i = 0; i < 8; i++) await press('ArrowRight');
      v.expect(focusedId()).toBe('v8');
      // The slot after the focused one, whichever data item it shows now.
      const target = rail.children[rail.selected! + 1] as lng.ElementNode;
      const id = Number(target.id!.slice(1));
      app.pointer.clickOn(target);
      await flush();
      v.expect(focusedId()).toBe(`v${id}`);
      v.expect(rail.cursor).toBe(id);
      await press('ArrowRight');
      v.expect(focusedId()).toBe(`v${id + 1}`);
      v.expect(rail.cursor).toBe(id + 1);
    },
  );
});

v.describe('Grid follows focus', () => {
  const Cell = (p: GridItemProps<number>) => (
    <view
      id={`g${p.index}`}
      x={p.x}
      y={p.y}
      width={p.width}
      height={p.height}
      onEnter={() => {}}
    />
  );
  const Screen = (props: { selected?: (index: number) => void }) => (
    <view>
      <view id="outside" autofocus width={100} height={50} onEnter={() => {}} />
      <Grid
        id="grid"
        y={100}
        items={indices(20)}
        columns={4}
        itemWidth={150}
        itemHeight={100}
        itemOffset={10}
        onSelectedChanged={(index) => props.selected?.(index)}
      >
        {Cell}
      </Grid>
    </view>
  );

  v.it(
    'a click on cell 7 of an unfocused grid focuses cell 7; Down goes to 11',
    async () => {
      const selected: number[] = [];
      app = await mountTestApp(() => (
        <Screen selected={(index) => selected.push(index)} />
      ));
      v.expect(focusedId()).toBe('outside');
      const grid = node('grid');
      app.pointer.clickOn(node('g7'));
      await flush();
      v.expect(focusedId()).toBe('g7');
      v.expect(selected).toEqual([7]);
      // The grid does not scroll under the pointer.
      v.expect(grid.y).toBe(100);

      await press('ArrowDown');
      v.expect(focusedId()).toBe('g11');
      await press('ArrowLeft');
      v.expect(focusedId()).toBe('g10');
    },
  );

  v.it('hover focus moves the cursor without scrolling the grid', async () => {
    app = await mountTestApp(() => <Screen />);
    app.pointer.scene.setHoverFocus(true);
    const grid = node('grid');
    for (const id of ['g5', 'g9', 'g13']) {
      app.pointer.moveOver(node(id));
      await flush();
      v.expect(focusedId()).toBe(id);
      v.expect(grid.y).toBe(100);
    }
    await press('ArrowRight');
    v.expect(focusedId()).toBe('g14');
  });

  v.it(
    'hover focus reports each cell it moves to once, as a key does',
    async () => {
      const selected: number[] = [];
      app = await mountTestApp(() => (
        <Screen selected={(index) => selected.push(index)} />
      ));
      app.pointer.scene.setHoverFocus(true);
      for (const id of ['g5', 'g5', 'g6']) {
        app.pointer.moveOver(node(id));
        await flush();
      }
      v.expect(selected).toEqual([5, 6]);
      await press('ArrowDown');
      v.expect(focusedId()).toBe('g10');
      v.expect(selected).toEqual([5, 6, 10]);
    },
  );
});

v.describe('VirtualGrid follows focus', () => {
  const items = indices(60);
  const Wall = (props: { selected?: (index: number) => void }) => (
    <VirtualGrid
      id="wall"
      each={items}
      columns={3}
      rows={3}
      width={700}
      autofocus
      onSelectedChanged={(index) => props.selected?.(index)}
    >
      {(item) => (
        <view
          id={`w${item()}`}
          item={item()}
          width={200}
          height={100}
          onEnter={() => {}}
        />
      )}
    </VirtualGrid>
  );

  v.it(
    'a click moves the cursor to the cell, in place; Down goes on below it',
    async () => {
      const selected: number[] = [];
      app = await mountTestApp(() => (
        <Wall selected={(index) => selected.push(index)} />
      ));
      const wall = node('wall');
      v.expect(focusedId()).toBe('w0');
      const y = wall.y;
      selected.length = 0;
      app.pointer.clickOn(node('w4'));
      await flush();
      v.expect(focusedId()).toBe('w4');
      v.expect(wall.cursor).toBe(4);
      v.expect(selected).toEqual([4]);
      v.expect(wall.y).toBe(y);
      await press('ArrowDown');
      v.expect(focusedId()).toBe('w7');
      v.expect(wall.cursor).toBe(7);
    },
  );

  v.it(
    'hover focus does not scroll the grid away from the pointer',
    async () => {
      app = await mountTestApp(() => <Wall />);
      app.pointer.scene.setHoverFocus(true);
      const wall = node('wall');
      const y = wall.y;
      for (const id of ['w4', 'w7', 'w8']) {
        app.pointer.moveOver(node(id));
        await flush();
        v.expect(focusedId()).toBe(id);
        v.expect(wall.y).toBe(y);
      }
      v.expect(wall.cursor).toBe(8);
    },
  );

  // More rows on screen than the buffer: the window must not follow the
  // cursor down on a click, or the rows above it unmount while on screen.
  const Tall = () => (
    <VirtualGrid
      id="tall"
      each={items}
      columns={3}
      rows={4}
      buffer={1}
      width={700}
      autofocus
    >
      {(item) => (
        <view
          id={`t${item()}`}
          item={item()}
          width={200}
          height={100}
          onEnter={() => {}}
        />
      )}
    </VirtualGrid>
  );
  const mounted = (grid: lng.ElementNode, id: string) =>
    grid.children.some((child) => child.id === id);

  v.it(
    'a click on the fourth row keeps the rows above it mounted',
    async () => {
      app = await mountTestApp(() => <Tall />);
      const tall = node('tall');
      const y = tall.y;
      app.pointer.clickOn(node('t10'));
      await flush();
      v.expect(focusedId()).toBe('t10');
      v.expect(tall.cursor).toBe(10);
      v.expect(tall.y).toBe(y);
      v.expect(mounted(tall, 't0')).toBe(true);
      // Two clicks, then the arrows move on from the last one.
      app.pointer.clickOn(node('t5'));
      await flush();
      v.expect(tall.cursor).toBe(5);
      v.expect(mounted(tall, 't0')).toBe(true);
      await press('ArrowDown');
      v.expect([focusedId(), tall.cursor]).toEqual(['t8', 8]);
      await press('ArrowUp');
      await press('ArrowUp');
      v.expect([focusedId(), tall.cursor]).toEqual(['t2', 2]);
    },
  );

  v.it(
    'after a walk down, a click lower on screen keeps the top row in place',
    async () => {
      app = await mountTestApp(() => <Tall />);
      const tall = node('tall');
      for (let i = 0; i < 5; i++) await press('ArrowDown');
      v.expect(focusedId()).toBe('t15');
      const top = node('t15').absY;
      app.pointer.clickOn(node('t24'));
      await flush();
      v.expect([focusedId(), tall.cursor]).toEqual(['t24', 24]);
      v.expect(mounted(tall, 't15')).toBe(true);
      v.expect(node('t15').absY).toBe(top);
      await press('ArrowDown');
      v.expect([focusedId(), tall.cursor]).toEqual(['t27', 27]);
      await press('ArrowLeft');
      v.expect(focusedId()).toBe('t26');
    },
  );
});

v.describe('Modal', () => {
  v.it('closing a dialog puts its opener back as the selection', async () => {
    const refs: ShelfRefs = { rows: [], changes: [] };
    const [open, setOpen] = createSignal(false);
    app = await mountTestApp(() => (
      <view>
        <Shelf rows={3} cards={4} refs={refs} />
        <Modal
          visible={open()}
          label="Dialog"
          onRequestClose={() => setOpen(false)}
        >
          <view id="dialog" width={300} height={100} onEnter={() => {}} />
        </Modal>
      </view>
    ));
    app.pointer.clickOn(node('r1c2'));
    await flush();
    setOpen(true);
    await flush();
    await flush();
    v.expect(focusedId()).toBe('dialog');
    // While the dialog is open the app moves the row's selection.
    refs.rows[1]!.selected = 0;
    setOpen(false);
    await flush();
    v.expect(focusedId()).toBe('r1c2');
    v.expect(refs.rows[1]!.selected).toBe(2);
    await press('ArrowRight');
    v.expect(focusedId()).toBe('r1c3');
  });
});
