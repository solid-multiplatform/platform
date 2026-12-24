// Focus reveal on a remote host is measured against the clip band: the stage
// cut by every clipping ancestor, in the scroller's units. The reveal
// reserves an item's declared focus scale and reads nothing it cached.
//
// Keys go through the focus manager's real keydown listener. Animations are
// off, so positions are final. While keys are pressed the timers are fake:
// after the last press none is left (a resting scroller schedules nothing).
import * as v from 'vitest';
import * as s from 'solid-js';
import * as lng from '@solid-multiplatform/platform';
import {
  Column,
  Row,
  useFocusManager,
  type KeyEventTarget,
} from '@solid-multiplatform/platform/primitives';
import { revealOffset, type RevealRequest } from '../src/sdk/reveal.js';
import { renderer } from './setup.js';

const keys = new EventTarget();
const flush = () => new Promise<void>((r) => setTimeout(r, 0));

async function mount(ui: () => s.JSX.Element) {
  const dispose = renderer.render(() => {
    useFocusManager(undefined, keys as unknown as KeyEventTarget);
    return ui();
  }) as unknown as () => void;
  await flush();
  return dispose;
}

/** Microtasks only: focus moves in one, layout runs in one. */
async function settle() {
  for (let i = 0; i < 4; i++) await Promise.resolve();
}

async function press(key: string) {
  keys.dispatchEvent(new KeyboardEvent('keydown', { key }));
  await settle();
}

/**
 * Presses `sequence` with fake timers and calls `check` after each press.
 * Ends with no timer, frame or interval pending.
 */
async function pressAll(sequence: string[], check: (step: string) => void) {
  v.vi.useFakeTimers({
    toFake: [
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'requestAnimationFrame',
      'cancelAnimationFrame',
    ],
  });
  try {
    for (let i = 0; i < sequence.length; i++) {
      await press(sequence[i]!);
      check(`press ${i + 1} (${sequence[i]})`);
    }
    v.expect(v.vi.getTimerCount()).toBe(0);
  } finally {
    v.vi.useRealTimers();
  }
}

const focused = () => lng.activeElement() as lng.ElementNode;

const posters = (n: number, props: Record<string, unknown> = {}) =>
  Array.from({ length: n }, (_, i) => (
    <view id={`p${i}`} width={300} height={200} {...props} />
  ));

const nine = (key: string) => Array<string>(9).fill(key);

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

v.describe('a Row reveals the focused item inside the clip band', () => {
  v.it(
    'a clipping grandparent: every focused poster lies inside it (Right x9, Left x9)',
    async () => {
      let row!: lng.ElementNode;
      dispose = await mount(() => (
        <view width={1920} height={1080}>
          <view x={400} y={100} width={800} height={300} clipping>
            <view>
              <Row ref={row} autofocus gap={20}>
                {posters(10)}
              </Row>
            </view>
          </view>
        </view>
      ));
      v.expect(focused().id).toBe('p0');
      // World x = clip 400 + wrapper 0 + row x + item x.
      const inside = (step: string) => {
        const item = focused();
        const start = 400 + row.x + item.x;
        v.expect(start, `${step}: ${item.id} start`).toBeGreaterThanOrEqual(
          400,
        );
        v.expect(start + 300, `${step}: ${item.id} end`).toBeLessThanOrEqual(
          1200,
        );
      };
      await pressAll([...nine('ArrowRight'), ...nine('ArrowLeft')], inside);
      v.expect(focused().id).toBe('p0');
    },
  );

  v.it(
    'under a parent scaled 0.5 about its top-left: inside the band in world units',
    async () => {
      let row!: lng.ElementNode;
      dispose = await mount(() => (
        <view width={1920} height={1080} scale={0.5} pivot={0}>
          <view x={400} y={100} width={800} height={300} clipping>
            <view>
              <Row ref={row} autofocus gap={20}>
                {posters(10)}
              </Row>
            </view>
          </view>
        </view>
      ));
      // The clip is drawn at [200, 600]; everything inside it at half size.
      const inside = (step: string) => {
        const item = focused();
        const start = 0.5 * (400 + row.x + item.x);
        v.expect(start, `${step}: ${item.id} start`).toBeGreaterThanOrEqual(
          200,
        );
        v.expect(start + 150, `${step}: ${item.id} end`).toBeLessThanOrEqual(
          600,
        );
      };
      await pressAll([...nine('ArrowRight'), ...nine('ArrowLeft')], inside);
    },
  );

  v.it(
    'under a parent scaled 2 with no clip, the stage ends the band: inside [0, 1920] in world units',
    async () => {
      let row!: lng.ElementNode;
      // A Screen scales its design units to the window the same way.
      dispose = await mount(() => (
        <view width={1920} height={1080} scale={2} pivot={0}>
          <Row ref={row} autofocus x={100} gap={20}>
            {posters(10)}
          </Row>
        </view>
      ));
      const inside = (step: string) => {
        const item = focused();
        const start = 2 * (row.x + item.x);
        v.expect(start, `${step}: ${item.id} start`).toBeGreaterThanOrEqual(0);
        v.expect(start + 600, `${step}: ${item.id} end`).toBeLessThanOrEqual(
          1920,
        );
      };
      await pressAll([...nine('ArrowRight'), ...nine('ArrowLeft')], inside);
    },
  );

  v.it(
    'a declared $focus scale is reserved about the pivot, at both ends of the band',
    async () => {
      let row!: lng.ElementNode;
      // The focused poster's live scale when the row scrolls for it.
      const live: number[] = [];
      dispose = await mount(() => (
        <view width={1920} height={1080}>
          <view x={400} y={100} width={800} height={300} clipping>
            <view>
              <Row
                ref={row}
                autofocus
                gap={20}
                onSelectedChanged={(_index, _row, active) => {
                  live.push(active.scale);
                }}
              >
                {posters(10, { $focus: { scale: 1.2 } })}
              </Row>
            </view>
          </view>
        </view>
      ));
      live.length = 0;
      // Scale 1.2 about the centre draws 0.1 * 300 = 30 past each side.
      const inside = (step: string) => {
        const item = focused();
        v.expect(item.scale, `${step}: ${item.id} scale`).toBe(1.2);
        const start = 400 + row.x + item.x;
        v.expect(
          start - 30,
          `${step}: ${item.id} start`,
        ).toBeGreaterThanOrEqual(400);
        v.expect(start + 330, `${step}: ${item.id} end`).toBeLessThanOrEqual(
          1200,
        );
      };
      await pressAll([...nine('ArrowRight'), ...nine('ArrowLeft')], inside);
      // Each reveal ran while the poster was still at scale 1: what it
      // reserved came from the declaration, not from the live scale.
      v.expect(live).toEqual(Array<number>(18).fill(1));
    },
  );

  v.it(
    'a clip resized after a reveal: the next reveal uses the new band, and the app props stay unset',
    async () => {
      let row!: lng.ElementNode;
      const [width, setWidth] = s.createSignal(800);
      dispose = await mount(() => (
        <view width={1920} height={1080}>
          <view x={400} y={100} width={width()} height={300} clipping>
            <Row ref={row} autofocus gap={20}>
              {posters(10)}
            </Row>
          </view>
        </view>
      ));
      const insideTo = (end: number) => (step: string) => {
        const item = focused();
        const start = 400 + row.x + item.x;
        v.expect(start, `${step}: ${item.id} start`).toBeGreaterThanOrEqual(
          400,
        );
        v.expect(start + 300, `${step}: ${item.id} end`).toBeLessThanOrEqual(
          end,
        );
      };
      await pressAll(Array<string>(8).fill('ArrowRight'), insideTo(1200));
      setWidth(600);
      await flush();
      await pressAll(['ArrowRight', ...nine('ArrowLeft')], insideTo(1000));
      v.expect(row.offset).toBeUndefined();
      v.expect(row.endOffset).toBeUndefined();
    },
  );

  v.it(
    'scroll="edge" steps only once the next item is out of the band, a clip included',
    async () => {
      let row!: lng.ElementNode;
      const xs: number[] = [];
      dispose = await mount(() => (
        <view width={1920} height={1080}>
          <view x={400} y={100} width={800} height={300} clipping>
            <view>
              <Row ref={row} autofocus gap={20} scroll="edge">
                {posters(10)}
              </Row>
            </view>
          </view>
        </view>
      ));
      await pressAll(nine('ArrowRight'), () => xs.push(row.x));
      // p2 (640..940) still intersects the band [0, 800] when p1 is focused;
      // p3 (960..) does not when p2 is: the row steps by one slot (320).
      v.expect(xs.slice(0, 3)).toEqual([0, -320, -640]);
      // At the end the last poster ends at the band's end: 3180 - 800.
      v.expect(xs.at(-1)).toBe(-2380);
    },
  );

  v.it(
    'onScrolled reports the start when the first poster is shown, its focus bleed included',
    async () => {
      let row!: lng.ElementNode;
      const calls: [number, boolean][] = [];
      dispose = await mount(() => (
        <view width={1920} height={1080}>
          <view x={400} y={100} width={800} height={300} clipping>
            <Row
              ref={row}
              autofocus
              gap={20}
              onScrolled={(_row, x, isInitial) => {
                calls.push([x, isInitial]);
              }}
            >
              {posters(10, { $focus: { scale: 1.2 } })}
            </Row>
          </view>
        </view>
      ));
      await pressAll(
        ['ArrowRight', 'ArrowRight', 'ArrowLeft', 'ArrowLeft'],
        () => undefined,
      );
      // When focus enters, p0's bleed (30, whole units) moves the content 30
      // before where it rests: that is its start (comparing x with the rest
      // said it was not). Away from p0 it is not.
      v.expect(calls).toEqual([
        [30, true],
        [-290, false],
        [-610, false],
        [-290, false],
        [30, true],
      ]);
    },
  );

  v.it(
    'a Column under an ancestor scaled 2/3 about its centre (a Screen), clipped: inside on y',
    async () => {
      let column!: lng.ElementNode;
      // The 1920x1080 design is drawn at 2/3 about its centre: y 180..900.
      // The clip inside it is at design y 100..800.
      dispose = await mount(() => (
        <view width={1920} height={1080}>
          <view width={1920} height={1080} scale={2 / 3}>
            <view y={100} width={1920} height={700} clipping>
              <Column ref={column} autofocus y={50} gap={20}>
                {Array.from({ length: 12 }, (_, i) => (
                  <view id={`r${i}`} width={600} height={200} />
                ))}
              </Column>
            </view>
          </view>
        </view>
      ));
      const k = 2 / 3;
      const origin = 1080 * 0.5 * (1 - k);
      const inside = (step: string) => {
        const item = focused();
        const start = origin + k * (100 + column.y + item.y);
        v.expect(start, `${step}: ${item.id} start`).toBeGreaterThanOrEqual(
          origin + k * 100 - 1e-9,
        );
        v.expect(
          start + k * 200,
          `${step}: ${item.id} end`,
        ).toBeLessThanOrEqual(origin + k * 800 + 1e-9);
      };
      await pressAll(
        [
          ...Array<string>(11).fill('ArrowDown'),
          ...Array<string>(11).fill('ArrowUp'),
        ],
        inside,
      );
      v.expect(focused().id).toBe('r0');
    },
  );

  v.it(
    'a right-to-left Row: the reveal keeps every focused poster inside the clip',
    async () => {
      let row!: lng.ElementNode;
      dispose = await mount(() => (
        <view width={1920} height={1080}>
          <view x={400} y={100} width={800} height={300} clipping>
            <view>
              <Row ref={row} autofocus gap={20} direction="rtl">
                {posters(10)}
              </Row>
            </view>
          </view>
        </view>
      ));
      // p0 is laid out last (x 2880): the stepping modes assume the next
      // index lies further along, so the nearest correction does the work.
      const inside = (step: string) => {
        const item = focused();
        const start = 400 + row.x + item.x;
        v.expect(start, `${step}: ${item.id} start`).toBeGreaterThanOrEqual(
          400,
        );
        v.expect(start + 300, `${step}: ${item.id} end`).toBeLessThanOrEqual(
          1200,
        );
      };
      inside('mount');
      await pressAll([...nine('ArrowRight'), ...nine('ArrowLeft')], inside);
    },
  );

  for (const mode of ['auto', 'edge', 'always', 'center'] as const) {
    v.it(
      `scroll="${mode}": a scrollToIndex jump before any key, then back to the start`,
      async () => {
        let row!: lng.ElementNode;
        dispose = await mount(() => (
          <view width={1920} height={1080}>
            <view x={400} y={100} width={800} height={300} clipping>
              <view>
                <Row ref={row} autofocus gap={20} scroll={mode}>
                  {posters(20)}
                </Row>
              </view>
            </view>
          </view>
        ));
        // The jump is the first reveal: where the row rests stays where it
        // was laid out (taken at the first step, the jump became the rest
        // and `always` drew p14..p0 at 400 - 3900).
        (
          row as unknown as { scrollToIndex(index: number): void }
        ).scrollToIndex(15);
        await flush();
        v.expect(focused().id).toBe('p15');
        const inside = (step: string) => {
          const item = focused();
          const start = 400 + row.x + item.x;
          v.expect(start, `${step}: ${item.id} start`).toBeGreaterThanOrEqual(
            400,
          );
          v.expect(start + 300, `${step}: ${item.id} end`).toBeLessThanOrEqual(
            1200,
          );
        };
        inside('jump');
        await pressAll(Array<string>(15).fill('ArrowLeft'), inside);
        v.expect(focused().id).toBe('p0');
        v.expect(row.x).toBe(0);
      },
    );
  }

  v.it(
    'a Row scaled 0.5 about its centre moves by its own scale: inside the clip',
    async () => {
      let row!: lng.ElementNode;
      dispose = await mount(() => (
        <view width={1920} height={1080}>
          <view x={400} y={100} width={800} height={300} clipping>
            <Row ref={row} autofocus gap={20} scale={0.5}>
              {posters(10)}
            </Row>
          </view>
        </view>
      ));
      // The row's 0 is drawn at x + w * 0.5 * (1 - 0.5); its items at half size.
      const inside = (step: string) => {
        const item = focused();
        const start = 400 + row.x + row.width * 0.25 + 0.5 * item.x;
        v.expect(start, `${step}: ${item.id} start`).toBeGreaterThanOrEqual(
          400,
        );
        v.expect(start + 150, `${step}: ${item.id} end`).toBeLessThanOrEqual(
          1200,
        );
      };
      await pressAll([...nine('ArrowRight'), ...nine('ArrowLeft')], inside);
    },
  );

  v.it(
    "the app's offset is where the row rests, and the stage's edge less 2 * gap where it ends",
    async () => {
      let row!: lng.ElementNode;
      dispose = await mount(() => (
        <view width={1920} height={1080}>
          <Row ref={row} autofocus x={100} offset={100} gap={20}>
            {posters(10)}
          </Row>
        </view>
      ));
      await pressAll(nine('ArrowRight'), () => undefined);
      // p9 ends at 1920 - 40 (the old code also counted the offset as the
      // row's screen position, and went 100 further: p9 ended at 1780).
      v.expect(row.x + 2880 + 300).toBe(1880);
      await pressAll(nine('ArrowLeft'), () => undefined);
      v.expect(row.x).toBe(100);
    },
  );

  v.it(
    'a zero-width clip and an ancestor at scale 0 leave a finite position',
    async () => {
      let a!: lng.ElementNode;
      let b!: lng.ElementNode;
      dispose = await mount(() => (
        <view width={1920} height={1080}>
          <view x={400} width={0} height={300} clipping>
            <Row ref={a} autofocus gap={20}>
              {posters(5)}
            </Row>
          </view>
          <view y={400} width={1920} height={300} scale={0}>
            <Row ref={b} gap={20}>
              {posters(5)}
            </Row>
          </view>
        </view>
      ));
      await pressAll(['ArrowRight', 'ArrowRight', 'ArrowLeft'], () => {
        v.expect(Number.isFinite(a.x)).toBe(true);
      });
      b.setFocus();
      await pressAll(['ArrowRight', 'ArrowRight', 'ArrowLeft'], () => {
        v.expect(Number.isFinite(b.x)).toBe(true);
      });
    },
  );
});

v.describe('page keys count what the band shows', () => {
  v.it(
    'PageDown in a Column under nested clips moves by the rows the tighter clip shows',
    async () => {
      let column!: lng.ElementNode;
      dispose = await mount(() => (
        <view width={1920} height={1080}>
          <view y={100} width={600} height={400} clipping>
            <view width={600} height={900} clipping>
              <Column ref={column} autofocus gap={0}>
                {Array.from({ length: 20 }, (_, i) => (
                  <view id={`r${i}`} width={600} height={100} />
                ))}
              </Column>
            </view>
          </view>
        </view>
      ));
      v.expect(focused().id).toBe('r0');
      // The inner clip is 900 high, the outer one 400: four rows are drawn.
      await pressAll(['PageDown'], () => undefined);
      v.expect(focused().id).toBe('r4');
      v.expect(column.selected).toBe(4);
    },
  );
});

v.describe('revealOffset: the policies', () => {
  // Ten 300-wide items, gap 20 (slot 320, extent 3180), in a band of 800
  // starting at the content's start: max = 3180 - 800 = 2380.
  const base = (over: Partial<RevealRequest>): RevealRequest => ({
    policy: 'auto',
    current: 0,
    max: 2380,
    bandStart: 0,
    bandEnd: 800,
    itemStart: 0,
    itemEnd: 300,
    forward: true,
    index: 0,
    count: 10,
    gap: 20,
    ...over,
  });
  const item = (i: number) => ({
    index: i,
    itemStart: 320 * i,
    itemEnd: 320 * i + 300,
    neighbourStart: undefined as number | undefined,
    neighbourEnd: undefined as number | undefined,
  });
  const towards = (i: number, forward: boolean) => {
    const next = forward ? i + 1 : i - 1;
    return {
      ...item(i),
      forward,
      previous: forward ? i - 1 : i + 1,
      ...(next >= 0 && next < 10
        ? { neighbourStart: 320 * next, neighbourEnd: 320 * next + 300 }
        : {}),
    };
  };

  v.it('none: never moves', () => {
    v.expect(
      revealOffset(base({ policy: 'none', current: 640, ...towards(9, true) })),
    ).toBe(640);
  });

  v.it(
    'nearest: no move when visible, the least move either way, start-aligned when too large',
    () => {
      const nearest = (current: number, i: number) =>
        revealOffset(base({ policy: 'nearest', current, ...item(i) }));
      // p1 (320..620) is inside [100, 900].
      v.expect(nearest(100, 1)).toBe(100);
      // p4 (1280..1580) ends past 900: its end goes to the band's end.
      v.expect(nearest(100, 4)).toBe(1580 - 800);
      // p0 starts before 400: its start goes to the band's start.
      v.expect(nearest(400, 0)).toBe(0);
      // Larger than the band: the start is shown.
      v.expect(
        revealOffset(
          base({
            policy: 'nearest',
            current: 0,
            itemStart: 500,
            itemEnd: 1500,
          }),
        ),
      ).toBe(500);
      // A margin keeps that much room on the side it reveals.
      v.expect(
        revealOffset(
          base({ policy: 'nearest', current: 100, margin: 16, ...item(4) }),
        ),
      ).toBe(1580 + 16 - 800);
      // The declared focus bleed is part of the item, even past the range.
      v.expect(
        revealOffset(
          base({
            policy: 'nearest',
            current: 2380,
            bleedStart: 30,
            bleedEnd: 30,
            ...item(9),
          }),
        ),
      ).toBe(3210 - 800);
      v.expect(
        revealOffset(
          base({
            policy: 'nearest',
            current: 320,
            bleedStart: 30,
            bleedEnd: 30,
            ...item(0),
          }),
        ),
      ).toBe(-30);
    },
  );

  v.it(
    'auto: one slot per press in the travel direction, clamped to the range',
    () => {
      v.expect(revealOffset(base({ current: 0, ...towards(1, true) }))).toBe(
        320,
      );
      v.expect(revealOffset(base({ current: 2240, ...towards(8, true) }))).toBe(
        2380,
      );
      v.expect(
        revealOffset(base({ current: 2380, ...towards(8, false) })),
      ).toBe(2060);
      v.expect(revealOffset(base({ current: 200, ...towards(0, false) }))).toBe(
        0,
      );
      // scrollIndex 3: no step back while the selection is in the last three
      // items, none forward before the third.
      v.expect(
        revealOffset(
          base({ current: 2380, scrollIndex: 3, ...towards(8, false) }),
        ),
      ).toBe(2380);
      v.expect(
        revealOffset(
          base({ current: 640, scrollIndex: 3, ...towards(2, true) }),
        ),
      ).toBe(640);
      // stopLast: the last item steps one slot like the others instead of
      // aligning the end (here the range keeps 2 * gap after it: max 2420).
      v.expect(
        revealOffset(
          base({
            current: 2080,
            max: 2420,
            stopLast: true,
            ...towards(9, true),
          }),
        ),
      ).toBe(2400);
      v.expect(
        revealOffset(base({ current: 2080, max: 2420, ...towards(9, true) })),
      ).toBe(2420);
      // A restore lands at once where steps from the start left it: p5 where
      // the item steps start from (p1 with scrollIndex 2) started, whatever
      // `current` is; the last item still aligns the end.
      v.expect(
        revealOffset(base({ current: 0, landFrom: 320, ...towards(5, true) })),
      ).toBe(1600 - 320);
      v.expect(
        revealOffset(base({ current: 0, landFrom: 0, ...towards(9, true) })),
      ).toBe(2380);
    },
  );

  v.it('edge: no step while the next item intersects the drawn band', () => {
    // At 0 the band draws [0, 800]: p2 (640..940) intersects it.
    v.expect(
      revealOffset(base({ policy: 'edge', current: 0, ...towards(1, true) })),
    ).toBe(0);
    // p3 (960..1260) does not: one slot, then p2 is shown whole.
    v.expect(
      revealOffset(base({ policy: 'edge', current: 0, ...towards(2, true) })),
    ).toBe(320);
    // Back from the end ([2380, 3180] drawn): p7 still intersects it, p5
    // does not, and the step back puts p6 at the band's start.
    v.expect(
      revealOffset(
        base({ policy: 'edge', current: 2380, ...towards(8, false) }),
      ),
    ).toBe(2380);
    v.expect(
      revealOffset(
        base({ policy: 'edge', current: 2380, ...towards(6, false) }),
      ),
    ).toBe(1920);
  });

  v.it('always, bounded, center and centerScroll', () => {
    v.expect(
      revealOffset(base({ policy: 'always', ...towards(9, true) })),
    ).toBe(2880);
    // bounded with upCount 3: the zone starts at 7; entering it pins p7, then it stays.
    v.expect(
      revealOffset(
        base({ policy: 'bounded', upCount: 3, ...towards(6, true) }),
      ),
    ).toBe(1920);
    v.expect(
      revealOffset(
        base({
          policy: 'bounded',
          upCount: 3,
          current: 1920,
          ...towards(7, true),
        }),
      ),
    ).toBe(2240);
    v.expect(
      revealOffset(
        base({
          policy: 'bounded',
          upCount: 3,
          current: 2240,
          ...towards(8, true),
        }),
      ),
    ).toBe(2240);
    // center: the item's centre on the band's centre (400), clamped.
    v.expect(
      revealOffset(base({ policy: 'center', ...towards(4, true) })),
    ).toBe(1430 - 400);
    v.expect(
      revealOffset(base({ policy: 'center', ...towards(0, false) })),
    ).toBe(0);
    v.expect(
      revealOffset(base({ policy: 'center', ...towards(9, true) })),
    ).toBe(2380);
    // centerScroll centres even before the start when moving forward.
    v.expect(
      revealOffset(base({ centerScroll: true, ...towards(0, true) })),
    ).toBe(150 - 400);
  });
});
