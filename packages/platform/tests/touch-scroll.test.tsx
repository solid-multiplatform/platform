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
import { rubberBandDistance, UIKIT_PHYSICS } from '../src/sdk/scroll.js';
import { createSwipeActions, type SwipeActions } from '../src/sdk/sections.js';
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

/**
 * Fake clocks for every timer, frame and `performance.now`. A frame the DOM
 * backend asked for on the real clock (an earlier test's animation) runs
 * first: the backend asks for one frame at a time.
 */
async function fakeTime() {
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  v.vi.useFakeTimers({
    toFake: [
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'performance',
    ],
  });
}
const tick = (ms: number) => v.vi.advanceTimersByTimeAsync(ms);

/**
 * Where the backend draws `node` this frame. The element's own `x`/`y` read
 * the value a running animation lands on (core-engine-04, flipped in
 * layout-u01), so a read mid-flight goes to the backend node. Once a touch
 * catches the content, its animation is stopped and the element reads the
 * stopped value again.
 */
const drawnX = (node: lng.ElementNode) => (node.lng as { x: number }).x;
const drawnY = (node: lng.ElementNode) => (node.lng as { y: number }).y;

/** Runs frames until nothing is scheduled: the scrollers are at rest. */
async function untilRest() {
  for (let i = 0; i < 500 && v.vi.getTimerCount() > 0; i++) await tick(16);
  v.expect(v.vi.getTimerCount(), 'a timer or frame left at rest').toBe(0);
}

/**
 * Plays a press: `[x, y, ms after the previous event]`, the last one the up.
 * Event times and the clock advance together, so the release is the same
 * whichever clock measures it.
 */
async function gesture(m: Mounted, id: number, steps: number[][]) {
  for (let i = 0; i < steps.length; i++) {
    const [x, y, wait] = steps[i]!;
    if (wait) await tick(wait);
    const point = { x: x!, y: y!, time: performance.now() };
    if (i === 0) m.pointer.down(id, point);
    else if (i === steps.length - 1) m.pointer.up(id, point);
    else m.pointer.move(id, point);
  }
}

/** A fast horizontal flick on the rail: 2.5 units/ms. */
const flickRail = (m: Mounted) =>
  gesture(m, 1, [
    [300, 150, 0],
    [280, 150, 16],
    [240, 150, 16],
    [200, 150, 16],
    [200, 150, 0],
  ]);

v.describe('a touch on moving content catches it', () => {
  v.beforeEach(() => lng.setCapabilities('android'));
  v.afterEach(() => {
    v.vi.useRealTimers();
    lng.resetCapabilities();
  });

  v.test(
    'a tap on a flinging rail stops it where it is drawn: no onEnter, no pressed state, no hold',
    async () => {
      const enter = v.vi.fn();
      const hold = v.vi.fn();
      const m = await mount({
        onEnter: enter,
        onPointerHold: hold,
        $pressed: { alpha: 0.5 },
      });
      await fakeTime();
      try {
        await flickRail(m);
        await tick(80);
        const drawn = drawnX(m.row);
        // Moving, and still well inside the rail.
        v.expect(drawn).toBeLessThan(-150);
        v.expect(drawn).toBeGreaterThan(-1100);

        const item = m.row.children[2] as lng.ElementNode;
        m.pointer.down(2, { x: 100, y: 150, time: performance.now() });
        v.expect(m.row.x).toBe(drawn);
        v.expect(item.states.has('$pressed')).toBe(false);
        // Held under the finger, past the hold time: nothing moves or holds.
        await tick(700);
        v.expect(m.row.x).toBe(drawn);
        v.expect(hold).not.toHaveBeenCalled();
        m.pointer.up(2, { x: 100, y: 150, time: performance.now() });
        await untilRest();
        v.expect(enter).not.toHaveBeenCalled();
        // Let go, the rail settles into the slot nearest where it stopped.
        v.expect(-m.row.x).toBe(Math.round(-drawn / 150) * 150);
      } finally {
        v.vi.useRealTimers();
        m.dispose();
      }
    },
  );

  v.test(
    'a rail flinging inside a flinging page: one touch stops both',
    async () => {
      const m = await mount();
      await fakeTime();
      try {
        await flickRail(m);
        // Then a gentle flick of the page, below the rail: 0.5 units/ms.
        await gesture(m, 3, [
          [100, 290, 0],
          [100, 278, 16],
          [100, 270, 16],
          [100, 262, 16],
          [100, 262, 0],
        ]);
        await tick(16);
        const rail = drawnX(m.row);
        const page = drawnY(m.column);
        await tick(16);
        v.expect(drawnX(m.row)).not.toBe(rail);
        v.expect(drawnY(m.column)).not.toBe(page);

        const clip = m.row.parent!;
        const y = (clip.absY || 0) + 60;
        const atRail = drawnX(m.row);
        const atPage = drawnY(m.column);
        m.pointer.down(4, { x: 100, y, time: performance.now() });
        await tick(300);
        v.expect(m.row.x).toBe(atRail);
        v.expect(m.column.y).toBe(atPage);
        m.pointer.up(4, { x: 100, y, time: performance.now() });
        await untilRest();
      } finally {
        v.vi.useRealTimers();
        m.dispose();
      }
    },
  );

  v.test(
    'a bounce caught at -30 stays there, then the drag follows the rubber band (jumped 28 units on overhaul)',
    async () => {
      const m = await mount();
      await fakeTime();
      try {
        // Pull the page 140 units past its start; the platform takes the
        // touch away, and the page returns to its edge.
        m.pointer.down(1, { x: 100, y: 260, time: performance.now() });
        await tick(16);
        m.pointer.move(1, { x: 100, y: 280, time: performance.now() });
        await tick(16);
        m.pointer.move(1, { x: 100, y: 420, time: performance.now() });
        const pulled = m.column.y;
        v.expect(pulled).toBeCloseTo(rubberBandDistance(140, 300), 6);
        m.pointer.cancel(1);
        // The return is under way: catch it near 30 past the edge.
        for (let i = 0; i < 200 && drawnY(m.column) > 30; i++) await tick(4);
        const drawn = drawnY(m.column);
        v.expect(drawn).toBeGreaterThan(20);
        v.expect(drawn).toBeLessThanOrEqual(30);

        m.pointer.down(2, { x: 100, y: 200, time: performance.now() });
        v.expect(Math.abs(m.column.y - drawn)).toBeLessThanOrEqual(0.5);
        await tick(100);
        v.expect(Math.abs(m.column.y - drawn)).toBeLessThanOrEqual(0.5);
        // Past the slop the drag takes it from there: nothing jumps.
        m.pointer.move(2, { x: 100, y: 210, time: performance.now() });
        v.expect(Math.abs(m.column.y - drawn)).toBeLessThanOrEqual(0.5);
        // 20 more units down stretch it along the same rubber band.
        await tick(16);
        m.pointer.move(2, { x: 100, y: 230, time: performance.now() });
        const raw = (drawn * 300) / (0.55 * (300 - drawn));
        v.expect(m.column.y).toBeCloseTo(rubberBandDistance(raw + 20, 300), 6);
        await tick(200);
        m.pointer.up(2, { x: 100, y: 230, time: performance.now() });
        await untilRest();
        v.expect(m.column.y).toBe(0);
      } finally {
        v.vi.useRealTimers();
        m.dispose();
      }
    },
  );

  v.test(
    'a caught rail that the finger drags along the page is let go into a slot at the lift, and the next tap is a tap',
    async () => {
      const enter = v.vi.fn();
      const m = await mount({ onEnter: enter });
      await fakeTime();
      try {
        await flickRail(m);
        await tick(80);
        const drawn = drawnX(m.row);
        v.expect(drawn).toBeLessThan(-150);
        // The press catches the rail; the drag is vertical, so the page
        // takes it and the rail stays where it was caught.
        await gesture(m, 2, [
          [100, 190, 0],
          [100, 170, 16],
          [100, 150, 16],
          [100, 130, 16],
          [100, 130, 100],
        ]);
        // From the slop crossing at 170 to 130.
        v.expect(m.column.y).toBe(-40);
        await untilRest();
        v.expect(m.row.x % 150 === 0 || m.row.x === -1100).toBe(true);
        v.expect(Math.abs(m.row.x - drawn)).toBeLessThanOrEqual(75);
        v.expect(enter).not.toHaveBeenCalled();

        // Nothing is held any more: a tap on the resting rail activates.
        const y = (m.row.absY || 0) + 60;
        await gesture(m, 3, [
          [100, y, 0],
          [100, y, 30],
        ]);
        await tick(16);
        v.expect(enter).toHaveBeenCalledTimes(1);
        await untilRest();
      } finally {
        v.vi.useRealTimers();
        m.dispose();
      }
    },
  );

  v.test(
    'a caught press the platform cancels lets the rail settle',
    async () => {
      const m = await mount();
      await fakeTime();
      try {
        await flickRail(m);
        await tick(80);
        m.pointer.down(2, { x: 100, y: 150, time: performance.now() });
        const drawn = m.row.x;
        await tick(50);
        v.expect(m.row.x).toBe(drawn);
        m.pointer.cancel(2);
        await untilRest();
        v.expect(-m.row.x).toBe(Math.round(-drawn / 150) * 150);
      } finally {
        v.vi.useRealTimers();
        m.dispose();
      }
    },
  );

  v.test(
    'a bounce caught past the edge and lifted without a drag returns to the edge',
    async () => {
      const m = await mount();
      await fakeTime();
      try {
        m.pointer.down(1, { x: 100, y: 260, time: performance.now() });
        await tick(16);
        m.pointer.move(1, { x: 100, y: 280, time: performance.now() });
        await tick(16);
        m.pointer.move(1, { x: 100, y: 420, time: performance.now() });
        m.pointer.cancel(1);
        await tick(32);
        const drawn = drawnY(m.column);
        v.expect(drawn).toBeGreaterThan(20);
        m.pointer.down(2, { x: 100, y: 200, time: performance.now() });
        await tick(300);
        v.expect(m.column.y).toBe(drawn);
        m.pointer.up(2, { x: 100, y: 200, time: performance.now() });
        await untilRest();
        v.expect(m.column.y).toBe(0);
      } finally {
        v.vi.useRealTimers();
        m.dispose();
      }
    },
  );
});

v.describe('a release that does not fling', () => {
  v.beforeEach(() => lng.setCapabilities('android'));
  v.afterEach(() => {
    v.vi.useRealTimers();
    lng.resetCapabilities();
  });

  v.test(
    'a rail released with a slow last sample settles into the slot nearest the finger, however fast the drag was',
    async () => {
      const m = await mount();
      await fakeTime();
      try {
        // 2 units/ms, then 3 units in the last 16 ms (0.19 units/ms): the
        // blend still reads about 1.9, the last sample says no fling.
        await gesture(m, 1, [
          [300, 150, 0],
          [268, 150, 16],
          [236, 150, 16],
          [204, 150, 16],
          [172, 150, 16],
          [169, 150, 16],
          [169, 150, 0],
        ]);
        const left = -drawnX(m.row);
        v.expect(left).toBeCloseTo(99, 0);
        await untilRest();
        // Without slots the same release stays where it is; with them it
        // goes to the nearest one, not to one ten slots away.
        v.expect(-m.row.x).toBe(150);
      } finally {
        v.vi.useRealTimers();
        m.dispose();
      }
    },
  );
});

/** A touch Column of six 100-high rows that swipe sideways. */
async function mountSwipeList(): Promise<
  Pick<Mounted, 'column' | 'pointer' | 'dispose'> & { swipes: SwipeActions[] }
> {
  let column!: lng.ElementNode;
  let app!: lng.ElementNode;
  let pointer!: ScenePointer;
  const swipes = Array.from({ length: 6 }, () => createSwipeActions());
  const dispose = renderer.render(() => {
    useFocusManager(undefined, keys as unknown as KeyEventTarget);
    const tree = (
      <view ref={app} width={1920} height={1080}>
        <view width={400} height={300} clipping>
          <Column ref={column} scroll="touch" gap={0} width={400}>
            {swipes.map((swipe) => (
              <view
                width={400}
                height={100}
                dragAxis={swipe.dragAxis}
                onPointerDrag={swipe.drag}
              />
            ))}
          </Column>
        </view>
      </view>
    );
    pointer = createScenePointer(app);
    return tree;
  }) as unknown as () => void;
  await settle();
  return {
    column,
    pointer,
    swipes,
    dispose() {
      pointer.dispose();
      dispose();
    },
  };
}

// One router: the scene pointer gives a drag to the nearest target on the
// axis it moved along; Row declares 'x', Column 'y' (scroll design 2.8).
v.describe('one router for Row and Column', () => {
  v.beforeEach(() => lng.setCapabilities('android'));
  v.afterEach(() => {
    v.vi.useRealTimers();
    lng.resetCapabilities();
  });

  v.test(
    "a swipe row (dragAxis 'x') in a touch Column: a vertical drag scrolls the Column, a horizontal one swipes the row (the row took both on overhaul)",
    async () => {
      const m = await mountSwipeList();
      await fakeTime();
      try {
        // Up over row 1, still at the lift: the page moves from the slop
        // crossing (130) to 110.
        await gesture(m as Mounted, 1, [
          [200, 150, 0],
          [200, 130, 16],
          [200, 110, 16],
          [200, 110, 100],
        ]);
        await untilRest();
        v.expect(m.column.y).toBe(-20);
        v.expect(m.swipes[1]!.offset()).toBe(0);

        // Sideways over row 2 (content 200..300, drawn at 180..280): the row
        // swipes past its threshold and opens; the page stays.
        await gesture(m as Mounted, 1, [
          [300, 230, 0],
          [280, 232, 16],
          [200, 235, 16],
          [200, 235, 0],
        ]);
        v.expect(m.swipes[2]!.open()).toBe(true);
        v.expect(m.swipes[2]!.offset()).toBe(-96);
        await untilRest();
        v.expect(m.column.y).toBe(-20);
      } finally {
        v.vi.useRealTimers();
        m.dispose();
      }
    },
  );

  v.test(
    'a rail in a Column: a 30 degree drag moves the rail, a 60 degree one the Column',
    async () => {
      const m = await mount();
      await fakeTime();
      try {
        const cos = Math.cos(Math.PI / 6) * 20;
        const sin = Math.sin(Math.PI / 6) * 20;
        /** Three 20-unit steps from (300, 180), held still, then lifted. */
        const drag = async (dx: number, dy: number, check: () => void) => {
          m.pointer.down(1, { x: 300, y: 180, time: performance.now() });
          for (let i = 1; i <= 3; i++) {
            await tick(16);
            m.pointer.move(1, {
              x: 300 - i * dx,
              y: 180 - i * dy,
              time: performance.now(),
            });
          }
          // From the slop crossing (the first step) to the third.
          check();
          await tick(100);
          m.pointer.up(1, {
            x: 300 - 3 * dx,
            y: 180 - 3 * dy,
            time: performance.now(),
          });
          await untilRest();
        };
        // 30 degrees above the horizontal, to the left, over the rail.
        await drag(cos, sin, () => {
          v.expect(m.row.x).toBeCloseTo(-2 * cos, 6);
          v.expect(m.column.y || 0).toBe(0);
        });
        // Released still, it settles into the nearest slot.
        v.expect(m.row.x || 0).toBe(0);
        // 60 degrees: the page.
        await drag(sin, cos, () => {
          v.expect(m.column.y).toBeCloseTo(-2 * cos, 6);
          v.expect(m.row.x || 0).toBe(0);
        });
      } finally {
        v.vi.useRealTimers();
        m.dispose();
      }
    },
  );

  v.test(
    'a mouse drags nothing: both offsets stay at 0, and a press lifted over the item it started on is a click',
    async () => {
      const enter = v.vi.fn();
      const m = await mount({ onEnter: enter });
      await fakeTime();
      try {
        const at = (x: number, y: number) => ({
          x,
          y,
          time: performance.now(),
          pointerType: 'mouse' as const,
        });
        m.pointer.down(1, at(300, 160));
        await tick(16);
        m.pointer.move(1, at(240, 160));
        await tick(16);
        m.pointer.move(1, at(150, 160));
        m.pointer.up(1, at(150, 160));
        v.expect(m.row.x || 0).toBe(0);
        v.expect(m.column.y || 0).toBe(0);

        m.pointer.down(1, at(100, 160));
        await tick(16);
        m.pointer.move(1, at(100, 120));
        await tick(16);
        m.pointer.move(1, at(100, 190));
        m.pointer.up(1, at(100, 170));
        v.expect(m.row.x || 0).toBe(0);
        v.expect(m.column.y || 0).toBe(0);
        await tick(16);
        v.expect(enter).toHaveBeenCalledTimes(1);
        await untilRest();
      } finally {
        v.vi.useRealTimers();
        m.dispose();
      }
    },
  );

  v.test(
    `a touch on a rail item shows $pressed after ${UIKIT_PHYSICS.pressDelayMs} ms, never when it drags, and for 64 ms on a quick tap`,
    async () => {
      const m = await mount({ $pressed: { alpha: 0.5 } });
      await fakeTime();
      try {
        const item = m.row.children[0] as lng.ElementNode;
        m.pointer.down(1, { x: 100, y: 160, time: performance.now() });
        v.expect(item.states.has('$pressed')).toBe(false);
        await tick(149);
        v.expect(item.states.has('$pressed')).toBe(false);
        await tick(1);
        v.expect(item.states.has('$pressed')).toBe(true);
        m.pointer.cancel(1);
        v.expect(item.states.has('$pressed')).toBe(false);

        // A drag along the page from the same item.
        await gesture(m, 1, [
          [100, 160, 0],
          [100, 140, 50],
          [100, 120, 16],
          [100, 120, 200],
        ]);
        v.expect(item.states.has('$pressed')).toBe(false);
        await untilRest();
        v.expect(item.states.has('$pressed')).toBe(false);

        // A quick tap.
        const y = (item.absY || 0) + 50;
        m.pointer.down(1, { x: 100, y, time: performance.now() });
        await tick(40);
        m.pointer.up(1, { x: 100, y, time: performance.now() });
        v.expect(item.states.has('$pressed')).toBe(true);
        await tick(64);
        v.expect(item.states.has('$pressed')).toBe(false);
        await untilRest();
      } finally {
        v.vi.useRealTimers();
        m.dispose();
      }
    },
  );

  v.test(
    'a tap on the rail itself, which can only be dragged, activates nothing (it pressed Enter on overhaul)',
    async () => {
      const m = await mount();
      const enter = v.vi.fn();
      // An app handler on the page's viewport, where an Enter would bubble.
      m.column.parent!.onEnter = enter;
      try {
        m.pointer.down(1, { x: 100, y: 160 });
        m.pointer.up(1, { x: 100, y: 160 });
        await settle();
        await settle();
        v.expect(enter).not.toHaveBeenCalled();
      } finally {
        m.dispose();
      }
    },
  );
});

v.describe('the wheel over touch scrollers', () => {
  v.beforeEach(() => lng.setCapabilities('android'));
  v.afterEach(() => {
    v.vi.useRealTimers();
    lng.resetCapabilities();
  });

  v.test(
    'a vertical wheel over a rail scrolls the page (the rail swallowed it on overhaul)',
    async () => {
      const m = await mount();
      await fakeTime();
      try {
        v.expect(m.pointer.wheel({ x: 100, y: 160, time: 1_000 }, 0, 50)).toBe(
          true,
        );
        v.expect(m.column.y).toBe(-50);
        v.expect(m.row.x || 0).toBe(0);
        // A horizontal one scrolls the rail.
        v.expect(m.pointer.wheel({ x: 100, y: 110, time: 3_000 }, 70, 0)).toBe(
          true,
        );
        v.expect(m.row.x).toBe(-70);
        v.expect(m.column.y).toBe(-50);
        await untilRest();
      } finally {
        v.vi.useRealTimers();
        m.dispose();
      }
    },
  );

  v.test(
    "at the rail's end a horizontal wheel chains 1500 ms after the rail last moved, even while the wheel keeps turning",
    async () => {
      const m = await mount();
      await fakeTime();
      // An app's handler around the page: what a chained wheel reaches.
      const outer = v.vi.fn();
      m.column.parent!.onPointerScroll = outer;
      try {
        const wheel = (dx: number, time: number) =>
          m.pointer.wheel({ x: 100, y: 160, time }, dx, 0);
        v.expect(wheel(2_000, 1_000)).toBe(true);
        v.expect(m.row.x).toBe(-1100);
        // At its end, in the same transaction: still the rail's.
        v.expect(wheel(100, 1_100)).toBe(true);
        v.expect(wheel(100, 1_600)).toBe(true);
        v.expect(wheel(100, 2_100)).toBe(true);
        v.expect(wheel(100, 2_500)).toBe(true);
        v.expect(outer).not.toHaveBeenCalled();
        // 1501 ms after the rail last moved: a new transaction, which the
        // rail at its end and the vertical page pass on, though the wheel
        // never paused (the events at the rail's end did not extend it).
        v.expect(wheel(100, 2_501)).toBe(true);
        v.expect(outer).toHaveBeenCalledTimes(1);
        v.expect(m.row.x).toBe(-1100);
        v.expect(m.column.y || 0).toBe(0);
        await untilRest();
      } finally {
        v.vi.useRealTimers();
        m.dispose();
      }
    },
  );

  v.test(
    "a scroller's wheel returns false for a zero delta on its axis and at its edge",
    async () => {
      const m = await mount();
      try {
        const row = m.row;
        const column = m.column;
        v.expect(
          row.onPointerScroll!.call(row, { deltaX: 0, deltaY: 40 }, row),
        ).toBe(false);
        v.expect(
          column.onPointerScroll!.call(
            column,
            { deltaX: 40, deltaY: 0 },
            column,
          ),
        ).toBe(false);
        // At the start: nothing to scroll back to.
        v.expect(
          row.onPointerScroll!.call(row, { deltaX: -40, deltaY: 0 }, row),
        ).toBe(false);
        v.expect(
          row.onPointerScroll!.call(row, { deltaX: 40, deltaY: 0 }, row),
        ).toBe(true);
        v.expect(row.x).toBe(-40);
      } finally {
        m.dispose();
      }
    },
  );
});
