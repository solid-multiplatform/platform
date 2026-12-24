// `scroll="touch"` on the layout primitives: a real scene pointer drag moves
// the view, a horizontal rail inside a vertical page claims only horizontal
// drags, and a vertical drag that starts on the rail moves the page.
import * as v from 'vitest';
import * as lng from '@solid-multiplatform/platform';
import {
  Column,
  Row,
  useFocusManager,
  type KeyEventTarget,
} from '@solid-multiplatform/platform/primitives';
import { createScenePointer, type ScenePointer } from '../src/sdk/input.js';
import { renderer } from './setup.js';

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const pause = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));
const keys = new EventTarget();

/** Wait until the scene stops writing `read()`, so no fixed-duration guess. */
async function waitStable(read: () => number) {
  let last = read();
  let quiet = 0;
  for (let i = 0; i < 200 && quiet < 4; i++) {
    await pause(30);
    const value = read();
    if (value === last) {
      quiet++;
    } else {
      quiet = 0;
      last = value;
    }
  }
  if (quiet < 4) throw new Error('the scroller never settled');
}

interface Mounted {
  row: lng.ElementNode;
  column: lng.ElementNode;
  pointer: ScenePointer;
  dispose(): void;
}

/** `item` adds props to every rail item. */
async function mount(item: Record<string, unknown> = {}): Promise<Mounted> {
  let row!: lng.ElementNode;
  let column!: lng.ElementNode;
  let app!: lng.ElementNode;
  let pointer!: ScenePointer;
  const dispose = renderer.render(() => {
    useFocusManager(undefined, keys as unknown as KeyEventTarget);
    const tree = (
      <view ref={app} width={1920} height={1080}>
        {/* The page's viewport. */}
        <view width={400} height={300} clipping>
          <Column ref={column} scroll="touch" gap={0} width={400}>
            <view width={400} height={100} />
            {/* The rail's viewport, inside the page. */}
            <view width={400} height={120} clipping>
              <Row ref={row} scroll="touch" gap={0} autofocus>
                {Array.from({ length: 10 }, () => (
                  <view width={150} height={120} {...item} />
                ))}
              </Row>
            </view>
            <view width={400} height={100} />
            <view width={400} height={100} />
          </Column>
        </view>
      </view>
    );
    pointer = createScenePointer(app);
    return tree;
  }) as unknown as () => void;
  await settle();
  return {
    row,
    column,
    pointer,
    dispose() {
      pointer.dispose();
      dispose();
    },
  };
}

v.describe('touch scrolling on Row and Column', () => {
  // The drag tests mount on a pointer-touch host. Capabilities are global and
  // other suites leave their own behind (a television disables touch
  // scrolling), so each test states the host it needs; the television test
  // overrides this itself.
  v.beforeEach(() => lng.setCapabilities('android'));
  v.afterEach(() => lng.resetCapabilities());

  v.test('a horizontal drag moves a rail and snaps to its slot', async () => {
    const m = await mount();
    try {
      // Start on the rail, move left by 60 scene units.
      m.pointer.down(1, { x: 300, y: 150 });
      m.pointer.move(1, { x: 240, y: 150 });
      // `start` is at the first move past the slop; the next move is the
      // drag. The rail follows the pointer, the page does not move.
      m.pointer.move(1, { x: 200, y: 150 });
      v.expect(m.row.x).toBeLessThan(-30);
      v.expect(m.column.y || 0).toBe(0);

      // Release still: a horizontal Row snaps to item + gap (150 here).
      await pause(120);
      m.pointer.move(1, { x: 200, y: 150 });
      m.pointer.up(1, { x: 200, y: 150 });
      await waitStable(() => m.row.x);
      const stable = -m.row.x;
      // A slot, or the content's end (1100 here), which is a slot too.
      v.expect(stable === 1100 || stable % 150 === 0).toBe(true);
    } finally {
      m.dispose();
    }
  });

  v.test(
    'a vertical drag that starts on a rail scrolls the page, not the rail',
    async () => {
      const m = await mount();
      try {
        // Down on the rail, then up: the dominant axis is vertical, so the
        // vertical Column (an ancestor) claims the gesture.
        m.pointer.down(1, { x: 60, y: 180 });
        m.pointer.move(1, { x: 62, y: 150 });
        m.pointer.move(1, { x: 62, y: 120 });
        v.expect(m.column.y).toBeLessThan(-20);
        v.expect(m.row.x || 0).toBe(0);

        await pause(120);
        m.pointer.move(1, { x: 62, y: 120 });
        m.pointer.up(1, { x: 62, y: 120 });
      } finally {
        m.dispose();
      }
    },
  );

  v.test('a vertical drag on the page scrolls the Column', async () => {
    const m = await mount();
    try {
      // Start below the rail, on the page itself.
      m.pointer.down(1, { x: 100, y: 260 });
      m.pointer.move(1, { x: 100, y: 230 });
      m.pointer.move(1, { x: 100, y: 200 });
      v.expect(m.column.y).toBeLessThan(-20);
      await pause(120);
      m.pointer.move(1, { x: 100, y: 200 });
      m.pointer.up(1, { x: 100, y: 200 });
    } finally {
      m.dispose();
    }
  });

  v.test('a second finger on the page cannot restart its scroll', async () => {
    const m = await mount();
    try {
      // Finger one owns the page: a steady vertical drag.
      m.pointer.down(1, { x: 100, y: 260 });
      m.pointer.move(1, { x: 100, y: 230 });
      m.pointer.move(1, { x: 100, y: 200 });
      const before = m.column.y;
      v.expect(before).toBeLessThan(-20);

      // Finger two lands elsewhere on the page and travels 240 units. It
      // used to restart the gesture from its own position, and the next
      // move of either finger threw the page by the distance between them.
      m.pointer.down(2, { x: 300, y: 280 });
      m.pointer.move(2, { x: 300, y: 120 });
      m.pointer.move(2, { x: 300, y: 40 });
      v.expect(m.column.y).toBe(before);
      m.pointer.up(2, { x: 300, y: 40 });

      // Finger one still owns it, and moves it by its own 10 units.
      m.pointer.move(1, { x: 100, y: 190 });
      v.expect(m.column.y).toBeCloseTo(before - 10, 5);
      m.pointer.up(1, { x: 100, y: 190 });
      await waitStable(() => m.column.y);
    } finally {
      m.dispose();
    }
  });

  v.test(
    'two fingers that start on different nodes of one page: the page follows the first, then the second from where it is',
    async () => {
      const m = await mount();
      try {
        // Finger one starts on the rail and drags along the page: the
        // rail's drag is routed to the Column.
        m.pointer.down(1, { x: 60, y: 180 });
        m.pointer.move(1, { x: 62, y: 150 });
        m.pointer.move(1, { x: 62, y: 120 });
        const before = m.column.y;
        v.expect(before).toBeLessThan(-20);
        v.expect(m.row.x || 0).toBe(0);

        // Finger two starts on the page itself, a different node, and drags
        // the same way. One finger drives a scroller: nothing moves.
        m.pointer.down(2, { x: 300, y: 280 });
        m.pointer.move(2, { x: 300, y: 240 });
        m.pointer.move(2, { x: 300, y: 200 });
        v.expect(m.column.y).toBe(before);
        m.pointer.move(1, { x: 62, y: 110 });
        v.expect(m.column.y).toBeCloseTo(before - 10, 5);

        // Finger one lifts without speed and the page settles. Finger two
        // takes it from where the page and the finger are: its next 10 units
        // move the page 10 units, not the 80 it travelled while it waited.
        await pause(120);
        m.pointer.move(1, { x: 62, y: 110 });
        m.pointer.up(1, { x: 62, y: 110 });
        await waitStable(() => m.column.y);
        const resting = m.column.y;
        v.expect(resting).toBeLessThan(-20);
        m.pointer.move(2, { x: 300, y: 205 });
        v.expect(m.column.y).toBe(resting);
        m.pointer.move(2, { x: 300, y: 215 });
        v.expect(m.column.y).toBeCloseTo(resting + 10, 5);
        m.pointer.up(2, { x: 300, y: 215 });
        await waitStable(() => m.column.y);
      } finally {
        m.dispose();
      }
    },
  );

  v.test('focus keys scroll the same rail, only as far as needed', async () => {
    const m = await mount();
    try {
      await settle();
      // Six Rights: item 6 is at content x 900..1050, the viewport is 400.
      for (let i = 0; i < 6; i++) {
        keys.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
        await settle();
      }
      await waitStable(() => m.row.x);
      v.expect(m.row.selected).toBe(6);
      v.expect(-m.row.x).toBeCloseTo(6 * 150 + 150 - 400, 0);
    } finally {
      m.dispose();
    }
  });

  v.test(
    'focus keys reveal the size a focus scale ends at, about the pivot',
    async () => {
      // Scale 1.2 about the centre draws 0.1 * 150 = 15 past each side.
      const m = await mount({ $focus: { scale: 1.2 } });
      try {
        await settle();
        for (let i = 0; i < 6; i++) {
          keys.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'ArrowRight' }),
          );
          await settle();
        }
        await waitStable(() => m.row.x);
        v.expect(m.row.selected).toBe(6);
        v.expect(-m.row.x).toBeCloseTo(6 * 150 + 150 + 15 - 400, 0);
      } finally {
        m.dispose();
      }
    },
  );

  v.test('a television keeps focus scrolling', async () => {
    // webOS reports a mouse, but it is a television: the focus model stays,
    // and `scroll="touch"` binds nothing.
    lng.setCapabilities('webos');
    const m = await mount();
    try {
      v.expect(m.row.onPointerDrag).toBeUndefined();
      v.expect(m.column.onPointerDrag).toBeUndefined();
    } finally {
      m.dispose();
      lng.resetCapabilities();
    }
  });
});
