// The scene's one pointer path: a host pushes down/move/up/wheel in scene
// coordinates and the framework finds the node and recognises the gesture.
// Every test drives a real ElementNode tree through a fake host pointer
// source; nothing is registered by the "app".
import * as v from 'vitest';
import type { JSX } from 'solid-js';
import * as lng from '@solid-multiplatform/platform';
import {
  pushFocusTrap,
  useFocusManager,
} from '@solid-multiplatform/platform/focusManager';
import {
  createInputScope,
  createScenePointer,
  type PointerSink,
  type PointerSource,
  type ScenePointer,
  type ScenePointerOptions,
} from '../src/sdk/input.js';
import { createSwipeActions } from '../src/sdk/sections.js';
import { KeyTarget } from './contract-focus-helpers.js';
import { renderer } from './setup.js';

/** A host's pointer: it only knows where the pointer is. */
class FakePointerHost implements PointerSource {
  sink: PointerSink | undefined;
  cursor = v.vi.fn<(style: string | undefined) => void>();
  connect(sink: PointerSink) {
    this.sink = sink;
    return () => {
      this.sink = undefined;
    };
  }
  setCursor(style: string | undefined) {
    this.cursor(style);
  }
  down(x: number, y: number, id = 1) {
    return this.sink!.down(id, { x, y });
  }
  move(x: number, y: number, id = 1) {
    this.sink!.move(id, { x, y });
  }
  up(x: number, y: number, id = 1) {
    this.sink!.up(id, { x, y });
  }
  click(x: number, y: number) {
    this.down(x, y);
    this.up(x, y);
  }
  wheel(x: number, y: number, dx: number, dy: number, time?: number) {
    return this.sink!.wheel({ x, y, time }, dx, dy);
  }
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

interface Mounted {
  app: lng.ElementNode;
  host: FakePointerHost;
  pointer: ScenePointer;
  dispose(): void;
}

/** Renders `view` in a 1920x1080 root and connects a fake host's pointer to it. */
async function mount(
  view: () => JSX.Element,
  options: ScenePointerOptions = {},
  keys?: KeyTarget,
): Promise<Mounted> {
  let app!: lng.ElementNode;
  let pointer!: ScenePointer;
  const host = new FakePointerHost();
  const dispose = renderer.render(() => {
    useFocusManager(undefined, new KeyTarget());
    const root = (
      <view ref={app} width={1920} height={1080}>
        {view()}
      </view>
    );
    pointer = createScenePointer(
      app,
      {
        ...options,
        cursor: (style) => host.setCursor(style),
      },
      keys,
    );
    host.connect(pointer);
    return root;
  }) as unknown as () => void;
  await settle();
  return {
    app,
    host,
    pointer,
    dispose() {
      pointer.dispose();
      dispose();
    },
  };
}

v.describe('hover, press and click', () => {
  v.test(
    'hover and pressed states follow the pointer with nothing registered',
    async () => {
      let a!: lng.ElementNode;
      let b!: lng.ElementNode;
      const m = await mount(() => (
        <>
          <view
            ref={a}
            x={100}
            y={100}
            width={200}
            height={100}
            onEnter={() => {}}
          />
          <view
            ref={b}
            x={400}
            y={100}
            width={200}
            height={100}
            onEnter={() => {}}
          />
        </>
      ));

      m.host.move(150, 150);
      v.expect(a.states.has('$hover')).toBe(true);
      m.host.move(450, 150);
      v.expect(a.states.has('$hover')).toBe(false);
      v.expect(b.states.has('$hover')).toBe(true);

      v.expect(m.host.down(450, 150)).toBe(true);
      v.expect(b.states.has('$pressed')).toBe(true);
      m.host.up(450, 150);
      v.expect(b.states.has('$pressed')).toBe(false);

      // Nothing there: no hover, and the press lands on nothing.
      m.host.move(900, 900);
      v.expect(b.states.has('$hover')).toBe(false);
      v.expect(m.host.down(900, 900)).toBe(false);

      m.host.move(150, 150);
      m.host.sink!.leave();
      v.expect(a.states.has('$hover')).toBe(false);
      m.dispose();
    },
  );

  v.test(
    'a click focuses the node, then presses Enter on it as a remote would',
    async () => {
      let first!: lng.ElementNode;
      let second!: lng.ElementNode;
      const order: string[] = [];
      const m = await mount(() => (
        <view onEnter={() => order.push('parent')}>
          <view
            ref={first}
            autofocus
            width={100}
            height={100}
            onEnter={() => true}
          />
          <view
            ref={second}
            x={200}
            width={100}
            height={100}
            onFocus={() => order.push('focus')}
            onEnter={() => {
              order.push('enter');
            }}
            onEnterRelease={() => {
              order.push('release');
            }}
          />
        </view>
      ));
      v.expect(lng.activeElement()).toBe(first);

      m.host.click(250, 50);
      await settle();
      v.expect(lng.activeElement()).toBe(second);
      // onEnter did not claim the key, so it bubbled, as it does from a remote.
      v.expect(order).toEqual(['focus', 'enter', 'parent', 'release']);
      m.dispose();
    },
  );

  v.test(
    'onMouseClick replaces the default click and gets the scene point',
    async () => {
      let button!: lng.ElementNode;
      let other!: lng.ElementNode;
      const onClick = v.vi.fn();
      const onEnter = v.vi.fn();
      const m = await mount(() => (
        <>
          <view
            ref={other}
            autofocus
            width={50}
            height={50}
            onEnter={() => {}}
          />
          <view
            ref={button}
            x={100}
            y={200}
            width={300}
            height={150}
            onMouseClick={onClick}
            onEnter={onEnter}
          />
        </>
      ));
      m.host.click(150, 250);
      await settle();
      v.expect(onClick).toHaveBeenCalledTimes(1);
      v.expect(onClick.mock.calls[0]![0]).toMatchObject({ x: 150, y: 250 });
      v.expect(onClick.mock.calls[0]![1]).toBe(button);
      v.expect(onEnter).not.toHaveBeenCalled();
      v.expect(lng.activeElement()).toBe(other);
      m.dispose();
    },
  );

  v.test('releasing somewhere else is not a click', async () => {
    const onEnter = v.vi.fn();
    const m = await mount(() => (
      <>
        <view x={0} y={0} width={100} height={100} onEnter={onEnter} />
        <view x={300} y={0} width={100} height={100} onEnter={onEnter} />
      </>
    ));
    m.host.down(50, 50);
    m.host.up(350, 50);
    await settle();
    v.expect(onEnter).not.toHaveBeenCalled();
    m.dispose();
  });

  v.test('the cursor follows cursorStyle through the host hook', async () => {
    const m = await mount(() => (
      <>
        <view x={100} y={200} width={200} height={100} onEnter={() => {}} />
        <view x={500} y={200} width={200} height={100} cursorStyle="grab" />
      </>
    ));
    m.host.move(150, 250);
    v.expect(m.host.cursor).toHaveBeenLastCalledWith('pointer');
    m.host.move(160, 250);
    // Told once per change, not once per move.
    v.expect(m.host.cursor).toHaveBeenCalledTimes(1);
    m.host.move(550, 250);
    v.expect(m.host.cursor).toHaveBeenLastCalledWith('grab');
    m.host.move(1500, 900);
    v.expect(m.host.cursor).toHaveBeenLastCalledWith(undefined);
    m.dispose();
  });

  v.test("a control's label shows the control's cursor", async () => {
    // As Button draws itself: the label has state styles of its own (so
    // the pointer finds it), and the control forwards its states to it.
    const m = await mount(() => (
      <view
        x={100}
        y={200}
        width={200}
        height={100}
        cursorStyle="pointer"
        forwardStates
        onEnter={() => {}}
      >
        <view
          x={50}
          y={25}
          width={100}
          height={50}
          style={{ $focus: { color: 0xffffffff } }}
        />
      </view>
    ));
    m.host.move(110, 210);
    v.expect(m.host.cursor).toHaveBeenLastCalledWith('pointer');
    m.host.move(200, 250);
    v.expect(m.host.cursor).toHaveBeenLastCalledWith('pointer');
    v.expect(m.host.cursor).toHaveBeenCalledTimes(1);
    m.dispose();
  });

  v.test('state names and focus on hover are options', async () => {
    let tile!: lng.ElementNode;
    const m = await mount(
      () => (
        <view
          ref={tile}
          x={10}
          y={10}
          width={100}
          height={100}
          onEnter={() => {}}
        />
      ),
      { hoverState: '$over', pressedState: '$down', hoverFocus: true },
    );
    m.host.move(50, 50);
    await settle();
    v.expect(tile.states.has('$over')).toBe(true);
    v.expect(lng.activeElement()).toBe(tile);
    m.host.down(50, 50);
    v.expect(tile.states.has('$down')).toBe(true);
    m.host.sink!.cancelAll();
    v.expect(tile.states.has('$down')).toBe(false);
    v.expect(tile.states.has('$over')).toBe(false);
    m.dispose();
  });
});

v.describe('which node is under the pointer', () => {
  v.test(
    'z-order: zIndex first, then later siblings, and children over parents',
    async () => {
      let low!: lng.ElementNode;
      let high!: lng.ElementNode;
      let early!: lng.ElementNode;
      let late!: lng.ElementNode;
      let parent!: lng.ElementNode;
      let child!: lng.ElementNode;
      const m = await mount(() => (
        <>
          {/* The lower zIndex comes later in the list and still loses. */}
          <view
            ref={high}
            x={0}
            y={0}
            width={100}
            height={100}
            zIndex={5}
            onEnter={() => {}}
          />
          <view
            ref={low}
            x={0}
            y={0}
            width={100}
            height={100}
            zIndex={1}
            onEnter={() => {}}
          />
          <view x={200} y={0} width={300} height={100}>
            <view ref={early} width={100} height={100} onEnter={() => {}} />
            <view ref={late} width={100} height={100} onEnter={() => {}} />
          </view>
          <view
            ref={parent}
            x={600}
            y={0}
            width={200}
            height={200}
            onEnter={() => {}}
          >
            <view
              ref={child}
              x={50}
              y={50}
              width={50}
              height={50}
              onEnter={() => {}}
            />
          </view>
        </>
      ));
      const hovered = (x: number, y: number) => {
        m.host.move(x, y);
        return [low, high, early, late, parent, child].find((node) =>
          node.states.has('$hover'),
        );
      };
      v.expect(hovered(50, 50)).toBe(high);
      v.expect(hovered(250, 50)).toBe(late);
      v.expect(hovered(675, 75)).toBe(child);
      v.expect(hovered(610, 10)).toBe(parent);
      m.dispose();
    },
  );

  v.test(
    'nodes that take no pointer let it through to what is behind',
    async () => {
      let button!: lng.ElementNode;
      const m = await mount(() => (
        <>
          <view
            ref={button}
            x={100}
            y={100}
            width={200}
            height={100}
            onEnter={() => {}}
          />
          {/* A full-screen decoration painted over the button. */}
          <view width={1920} height={1080} color={0x00000022}>
            <text>overlay</text>
          </view>
        </>
      ));
      m.host.move(150, 150);
      v.expect(button.states.has('$hover')).toBe(true);
      m.dispose();
    },
  );

  v.test('clipping: a node is hit only where its ancestors are', async () => {
    let inner!: lng.ElementNode;
    let behind!: lng.ElementNode;
    const m = await mount(() => (
      <>
        <view
          ref={behind}
          x={0}
          y={300}
          width={600}
          height={100}
          onEnter={() => {}}
        />
        <view x={100} y={100} width={200} height={100} clipping zIndex={2}>
          {/* Taller than its clipping parent: the lower half is cut off. */}
          <view ref={inner} width={200} height={400} onEnter={() => {}} />
        </view>
      </>
    ));
    m.host.move(150, 150);
    v.expect(inner.states.has('$hover')).toBe(true);
    // Inside inner's own box, outside the parent that clips it.
    m.host.move(150, 350);
    v.expect(inner.states.has('$hover')).toBe(false);
    v.expect(behind.states.has('$hover')).toBe(true);
    m.dispose();
  });

  v.test('alpha 0 and skipFocus take a node and its subtree out', async () => {
    let button!: lng.ElementNode;
    const hidden = v.vi.fn();
    const m = await mount(() => (
      <>
        <view
          ref={button}
          x={50}
          y={50}
          width={200}
          height={200}
          onEnter={() => {}}
        />
        <view x={50} y={50} width={200} height={200} zIndex={10} skipFocus>
          <view width={200} height={200} onMouseClick={hidden} />
        </view>
        <view x={50} y={50} width={200} height={200} zIndex={20} alpha={0}>
          <view width={200} height={200} onMouseClick={hidden} />
        </view>
      </>
    ));
    m.host.move(100, 100);
    v.expect(button.states.has('$hover')).toBe(true);
    m.host.click(100, 100);
    await settle();
    v.expect(hidden).not.toHaveBeenCalled();
    v.expect(lng.activeElement()).toBe(button);
    m.dispose();
  });

  v.test('a disabled node stops the pointer and does nothing', async () => {
    let disabled!: lng.ElementNode;
    let behind!: lng.ElementNode;
    const onDisabled = v.vi.fn();
    const onBehind = v.vi.fn();
    const m = await mount(() => (
      <>
        <view
          ref={behind}
          x={0}
          y={0}
          width={400}
          height={400}
          onEnter={onBehind}
        />
        <view
          ref={disabled}
          x={100}
          y={100}
          width={100}
          height={100}
          ariaDisabled
          cursorStyle="not-allowed"
          onEnter={onDisabled}
          onMouseClick={onDisabled}
        />
      </>
    ));
    m.host.move(150, 150);
    v.expect(disabled.states.has('$hover')).toBe(false);
    v.expect(behind.states.has('$hover')).toBe(false);
    v.expect(m.host.cursor).toHaveBeenLastCalledWith('not-allowed');
    v.expect(m.host.down(150, 150)).toBe(false);
    m.host.up(150, 150);
    await settle();
    v.expect(onDisabled).not.toHaveBeenCalled();
    v.expect(onBehind).not.toHaveBeenCalled();

    // A node that is disabled while pressed does not click on release.
    m.host.down(10, 10);
    behind.ariaDisabled = true;
    m.host.move(11, 11);
    v.expect(behind.states.has('$pressed')).toBe(false);
    m.host.up(11, 11);
    await settle();
    v.expect(onBehind).not.toHaveBeenCalled();
    m.dispose();
  });

  v.test('while a focus trap is active only the trap is searched', async () => {
    let outside!: lng.ElementNode;
    let dialog!: lng.ElementNode;
    let inside!: lng.ElementNode;
    const m = await mount(() => (
      <>
        <view
          ref={outside}
          x={0}
          y={0}
          width={100}
          height={100}
          onEnter={() => {}}
        />
        <view ref={dialog} x={500} y={0} width={400} height={400}>
          <view ref={inside} width={100} height={100} onEnter={() => {}} />
        </view>
      </>
    ));
    const release = pushFocusTrap(dialog);
    try {
      m.host.move(50, 50);
      v.expect(outside.states.has('$hover')).toBe(false);
      v.expect(m.host.down(50, 50)).toBe(false);
      m.host.move(550, 50);
      v.expect(inside.states.has('$hover')).toBe(true);
    } finally {
      release();
    }
    m.host.move(50, 50);
    v.expect(outside.states.has('$hover')).toBe(true);
    m.dispose();
  });
});

v.describe('hold, drag and scroll', () => {
  v.test(
    'a hold fires once and is not a click; a removed node cannot click',
    async () => {
      let row!: lng.ElementNode;
      const hold = v.vi.fn();
      const enter = v.vi.fn();
      const m = await mount(() => (
        <view
          ref={row}
          width={100}
          height={100}
          onPointerHold={hold}
          onEnter={enter}
        />
      ));
      v.vi.useFakeTimers();
      try {
        m.host.down(20, 20);
        v.vi.advanceTimersByTime(600);
        m.host.up(20, 20);
        v.expect(hold).toHaveBeenCalledTimes(1);
        v.expect(hold.mock.calls[0]![0]).toBe(row);

        // Cancelled by the platform: the hold deadline goes with the press.
        m.host.down(20, 20);
        m.host.sink!.cancelAll();
        v.vi.advanceTimersByTime(600);
        m.host.up(20, 20);
        v.expect(hold).toHaveBeenCalledTimes(1);

        // Recycled while pressed: releasing over where it was does nothing.
        m.host.down(20, 20, 2);
        row.parent!.removeChild(row);
        m.host.up(20, 20, 2);
        v.vi.advanceTimersByTime(600);
      } finally {
        v.vi.useRealTimers();
      }
      await settle();
      v.expect(enter).not.toHaveBeenCalled();
      m.dispose();
    },
  );

  v.test(
    'a drag reaches the draggable around what was pressed, and is not a click',
    async () => {
      // The content follows the pointer: a drag up scrolls down.
      let offset = 0;
      let last = 0;
      const phases: string[] = [];
      const enter = v.vi.fn();
      let item!: lng.ElementNode;
      const m = await mount(() => (
        <view
          x={0}
          y={0}
          width={400}
          height={400}
          onPointerDrag={(phase, point) => {
            phases.push(phase);
            if (phase !== 'start') offset += last - point.y;
            last = point.y;
          }}
        >
          <view ref={item} y={100} width={400} height={100} onEnter={enter} />
        </view>
      ));
      m.host.down(50, 150);
      v.expect(item.states.has('$pressed')).toBe(true);
      // Inside the slop: still a press.
      m.host.move(52, 148);
      v.expect(phases).toEqual([]);
      m.host.move(50, 110);
      v.expect(item.states.has('$pressed')).toBe(false);
      m.host.move(50, 90);
      m.host.up(50, 90);
      await settle();
      v.expect(phases).toEqual(['start', 'move', 'move', 'end']);
      // From where the drag started (110, past the slop) to 90.
      v.expect(offset).toBe(20);
      v.expect(enter).not.toHaveBeenCalled();

      // The platform takes the pointer mid-drag.
      phases.length = 0;
      m.host.down(50, 150);
      m.host.move(50, 100);
      m.host.sink!.cancel(1);
      v.expect(phases).toEqual(['start', 'move', 'cancel']);
      m.dispose();
    },
  );

  v.test(
    'with nothing to drag, a press that moves is still a click',
    async () => {
      const enter = v.vi.fn();
      const m = await mount(() => (
        <view width={400} height={400} onEnter={enter} />
      ));
      m.host.down(50, 50);
      m.host.move(150, 150);
      m.host.up(150, 150);
      await settle();
      v.expect(enter).toHaveBeenCalledTimes(1);
      m.dispose();
    },
  );

  v.test(
    'a wheel scrolls the innermost scrollable and passes on at its end',
    async () => {
      // Two lists: the outer one can scroll 2400, the inner one 100.
      const list = (max: number) => {
        const state = {
          offset: 0,
          by(delta: number) {
            const before = state.offset;
            state.offset = Math.max(0, Math.min(max, state.offset + delta));
            return state.offset !== before;
          },
        };
        return state;
      };
      const outer = list(2400);
      const inner = list(100);
      const m = await mount(() => (
        <view
          width={800}
          height={600}
          onPointerScroll={(event) => void outer.by(event.deltaY)}
        >
          <view
            x={100}
            y={100}
            width={400}
            height={400}
            // Scrolls while it can, then lets the list around it take over.
            onPointerScroll={(event) => inner.by(event.deltaY)}
          >
            <view width={400} height={100} onEnter={() => {}} />
          </view>
        </view>
      ));
      v.expect(m.host.wheel(150, 150, 0, 60, 1_000)).toBe(true);
      v.expect(inner.offset).toBe(60);
      v.expect(outer.offset).toBe(0);
      v.expect(m.host.wheel(150, 150, 0, 60, 1_050)).toBe(true);
      v.expect(inner.offset).toBe(100);
      // The inner list is at its end. A wheel in the same transaction stays
      // with it (consumed, nothing moves); 1500 ms after the last event it
      // used (1050), a new transaction passes on to the outer one. On
      // overhaul the outer list scrolled at once, in the same transaction.
      v.expect(m.host.wheel(150, 150, 0, 60, 1_100)).toBe(true);
      v.expect(outer.offset).toBe(0);
      v.expect(m.host.wheel(150, 150, 0, 60, 2_551)).toBe(true);
      v.expect(inner.offset).toBe(100);
      v.expect(outer.offset).toBe(60);
      // Outside the inner list only the outer one is asked.
      v.expect(m.host.wheel(700, 50, 0, 40, 2_650)).toBe(true);
      v.expect(outer.offset).toBe(100);
      m.dispose();
    },
  );

  v.test(
    'a wheel transaction stays with the scroller that took its first event until 1500 ms pass without an event it used, or the pointer leaves it',
    async () => {
      const outer: number[] = [];
      const inner: number[] = [];
      let innerOffset = 0;
      const m = await mount(() => (
        <view
          width={800}
          height={600}
          onPointerScroll={(event) => void outer.push(event.deltaY)}
        >
          <view
            x={100}
            y={100}
            width={400}
            height={400}
            // A scroller that can move 100 units down, and none up.
            onPointerScroll={(event) => {
              const next = Math.max(
                0,
                Math.min(100, innerOffset + event.deltaY),
              );
              if (next === innerOffset) return false;
              inner.push(event.deltaY);
              innerOffset = next;
              return true;
            }}
          />
        </view>
      ));
      // The first event latches the inner scroller; at its end, later events
      // of the transaction are consumed by it, up to 1500 ms after the last
      // one it used (10).
      v.expect(m.host.wheel(150, 150, 0, 80, 0)).toBe(true);
      v.expect(m.host.wheel(150, 150, 0, 80, 10)).toBe(true);
      v.expect(m.host.wheel(150, 150, 0, 80, 1_000)).toBe(true);
      v.expect(m.host.wheel(150, 150, 0, 80, 1_510)).toBe(true);
      v.expect(inner).toEqual([80, 80]);
      v.expect(outer).toEqual([]);
      // The wheel never paused, but the events at the end did not extend the
      // transaction (Firefox's WheelTransaction::UpdateTransaction leaves
      // its clock alone when the target cannot scroll): 1501 ms after the
      // last event the inner scroller used, a new one chains outward. Before
      // the review, a wheel that kept turning stayed with the inner scroller
      // for as long as it turned.
      v.expect(m.host.wheel(150, 150, 0, 80, 1_511)).toBe(true);
      v.expect(outer).toEqual([80]);
      // Now the outer one holds the transaction, even over the inner one,
      // which could scroll up.
      v.expect(m.host.wheel(150, 150, 0, -80, 1_520)).toBe(true);
      v.expect(outer).toEqual([80, -80]);
      v.expect(innerOffset).toBe(100);

      // The pointer leaves the latched scroller: the transaction ends there
      // (Firefox's WheelTransaction ends when the pointer leaves its frame).
      innerOffset = 0;
      inner.length = 0;
      outer.length = 0;
      v.expect(m.host.wheel(150, 150, 0, 80, 10_000)).toBe(true);
      v.expect(m.host.wheel(700, 550, 0, 80, 10_010)).toBe(true);
      v.expect(inner).toEqual([80]);
      v.expect(outer).toEqual([80]);
      m.dispose();
    },
  );

  v.test(
    "a wheel nothing scrolls with steps focus like the arrow keys on a remote's pointer (webOS), and is the host's elsewhere",
    async () => {
      const keys: string[] = [];
      const m = await mount(() => (
        <view
          autofocus
          width={400}
          height={400}
          onUp={() => {
            keys.push('up');
            return true;
          }}
          onDown={() => {
            keys.push('down');
            return true;
          }}
        />
      ));
      const now = v.vi.spyOn(performance, 'now');
      try {
        // A browser or desktop window: the wheel moves no focus and the
        // host keeps it. On overhaul this stepped focus on every host.
        lng.setCapabilities('web');
        now.mockReturnValue(9_000);
        v.expect(m.host.wheel(50, 50, 0, 120)).toBe(false);
        v.expect(keys).toEqual([]);

        // The Magic Remote's wheel steps focus.
        lng.setCapabilities('webos');
        now.mockReturnValue(10_000);
        v.expect(m.host.wheel(50, 50, 0, 120)).toBe(true);
        // More wheel in the same quarter second is one step.
        now.mockReturnValue(10_100);
        m.host.wheel(50, 50, 0, 120);
        now.mockReturnValue(10_400);
        m.host.wheel(50, 50, 0, -120);
      } finally {
        now.mockRestore();
        lng.resetCapabilities();
      }
      v.expect(keys).toEqual(['down', 'up']);
      m.dispose();
    },
  );
});

// One router: the scene pointer alone chooses who takes a drag, by the
// axis the press moved along when it left the slop (scroll design 2.8).
v.describe('the axis of a drag chooses its target', () => {
  v.test(
    "a swipe row (dragAxis 'x') inside a vertical drag target: a vertical drag goes to the page, a horizontal one swipes the row (the row took both on overhaul)",
    async () => {
      const page: string[] = [];
      const row: string[] = [];
      const swipe = createSwipeActions();
      const m = await mount(() => (
        <view
          width={400}
          height={800}
          dragAxis="y"
          onPointerDrag={(phase) => void page.push(phase)}
        >
          <view
            y={100}
            width={400}
            height={100}
            dragAxis={swipe.dragAxis}
            onPointerDrag={(phase, point, origin) => {
              row.push(phase);
              swipe.drag(phase, point, origin);
            }}
          />
        </view>
      ));
      v.expect(swipe.dragAxis).toBe('x');
      // Mostly up: the page. The axis stays locked for the drag, even when
      // the finger then moves sideways.
      m.host.down(200, 150);
      m.host.move(203, 130);
      m.host.move(320, 120);
      m.host.up(320, 120);
      v.expect(page).toEqual(['start', 'move', 'move', 'end']);
      v.expect(row).toEqual([]);

      // Mostly sideways: the row.
      page.length = 0;
      m.host.down(200, 150);
      m.host.move(180, 152);
      m.host.move(100, 190);
      v.expect(swipe.offset()).toBe(-100);
      m.host.up(100, 190);
      v.expect(row).toEqual(['start', 'move', 'move', 'end']);
      v.expect(page).toEqual([]);
      m.dispose();
    },
  );

  v.test(
    'a tie goes to the horizontal axis; with no target on the axis the press stays a press',
    async () => {
      const rail: string[] = [];
      const enter = v.vi.fn();
      const m = await mount(() => (
        <view
          width={400}
          height={200}
          dragAxis="x"
          onPointerDrag={(phase) => void rail.push(phase)}
        >
          <view width={100} height={100} onEnter={enter} />
        </view>
      ));
      m.host.down(50, 50);
      m.host.move(60, 60);
      m.host.up(60, 60);
      v.expect(rail).toEqual(['start', 'move', 'end']);

      // Vertical over a horizontal-only target: nothing drags, and a lift
      // over the same node is still a tap (Android: RecyclerView does not
      // intercept a move across its axis).
      rail.length = 0;
      m.host.down(50, 20);
      m.host.move(50, 40);
      m.host.move(50, 80);
      m.host.up(50, 80);
      await settle();
      v.expect(rail).toEqual([]);
      v.expect(enter).toHaveBeenCalledTimes(1);
      m.dispose();
    },
  );

  v.test(
    "a target that declines the drag's start passes it to the next one out on the axis",
    async () => {
      const outer: string[] = [];
      const inner: string[] = [];
      const m = await mount(() => (
        <view
          width={400}
          height={400}
          onPointerDrag={(p) => void outer.push(p)}
        >
          <view
            width={400}
            height={100}
            dragAxis="y"
            onPointerDrag={(phase, point) => {
              inner.push(phase);
              // A scroller does not drag with a mouse.
              if (phase === 'start' && point.pointerType === 'mouse')
                return false;
            }}
          />
        </view>
      ));
      m.host.sink!.down(1, { x: 50, y: 80, pointerType: 'mouse' });
      m.host.sink!.move(1, { x: 50, y: 40 });
      m.host.sink!.up(1, { x: 50, y: 40 });
      v.expect(inner).toEqual(['start']);
      v.expect(outer).toEqual(['start', 'move', 'end']);

      inner.length = 0;
      outer.length = 0;
      m.host.sink!.down(1, { x: 50, y: 80, pointerType: 'touch' });
      m.host.sink!.move(1, { x: 50, y: 40 });
      m.host.sink!.up(1, { x: 50, y: 40 });
      v.expect(inner).toEqual(['start', 'move', 'end']);
      v.expect(outer).toEqual([]);
      m.dispose();
    },
  );

  v.test(
    'a tap on a node that can only be dragged activates nothing (it focused and pressed Enter on overhaul)',
    async () => {
      let first!: lng.ElementNode;
      let rail!: lng.ElementNode;
      const enter = v.vi.fn();
      const m = await mount(() => (
        <view onEnter={enter}>
          <view
            ref={first}
            autofocus
            width={100}
            height={100}
            onEnter={() => true}
          />
          <view
            ref={rail}
            y={200}
            width={400}
            height={100}
            onPointerDrag={() => {}}
            onPointerScroll={() => true}
          />
        </view>
      ));
      v.expect(lng.activeElement()).toBe(first);
      v.expect(m.host.down(50, 250)).toBe(true);
      m.host.up(50, 250);
      await settle();
      v.expect(enter).not.toHaveBeenCalled();
      v.expect(lng.activeElement()).toBe(first);
      v.expect(rail.states.has('$pressed')).toBe(false);
      m.dispose();
    },
  );
});

// Inside a scroller a touch does not show as pressed at once: it may be the
// start of a scroll (UIScrollView delaysContentTouches; Android's
// shouldDelayChildPressedState with TAP_TIMEOUT).
v.describe('pointerPressDelay', () => {
  async function mountList(delay = 150) {
    let item!: lng.ElementNode;
    const enter = v.vi.fn();
    const hold = v.vi.fn();
    const phases: string[] = [];
    const m = await mount(() => (
      <view
        width={400}
        height={400}
        pointerPressDelay={delay}
        onPointerDrag={(phase) => void phases.push(phase)}
      >
        <view
          ref={item}
          width={400}
          height={100}
          onEnter={enter}
          onPointerHold={hold}
          $pressed={{ alpha: 0.5 }}
        />
      </view>
    ));
    return { m, item, enter, hold, phases };
  }

  v.afterEach(() => v.vi.useRealTimers());

  v.test(
    '$pressed waits for the delay: absent at 0 and 149 ms, present at 150; the hold still comes 550 ms after the down',
    async () => {
      const { m, item, enter, hold } = await mountList();
      v.vi.useFakeTimers();
      m.host.down(50, 50);
      v.expect(item.states.has('$pressed')).toBe(false);
      v.vi.advanceTimersByTime(149);
      v.expect(item.states.has('$pressed')).toBe(false);
      v.vi.advanceTimersByTime(1);
      v.expect(item.states.has('$pressed')).toBe(true);
      v.vi.advanceTimersByTime(399);
      v.expect(hold).not.toHaveBeenCalled();
      v.vi.advanceTimersByTime(1);
      v.expect(hold).toHaveBeenCalledTimes(1);
      m.host.up(50, 50);
      v.expect(item.states.has('$pressed')).toBe(false);
      v.expect(v.vi.getTimerCount()).toBe(0);
      v.vi.useRealTimers();
      await settle();
      // A hold is not a tap.
      v.expect(enter).not.toHaveBeenCalled();
      m.dispose();
    },
  );

  v.test(
    'a drag that starts at 50 ms never shows $pressed, nor does a cancel',
    async () => {
      const { m, item, enter, phases } = await mountList();
      v.vi.useFakeTimers();
      m.host.down(50, 50);
      v.vi.advanceTimersByTime(50);
      m.host.move(50, 80);
      v.expect(phases).toEqual(['start', 'move']);
      v.vi.advanceTimersByTime(500);
      v.expect(item.states.has('$pressed')).toBe(false);
      m.host.up(50, 80);
      v.expect(v.vi.getTimerCount()).toBe(0);

      m.host.down(50, 50);
      v.vi.advanceTimersByTime(100);
      m.host.sink!.cancel(1);
      v.vi.advanceTimersByTime(500);
      v.expect(item.states.has('$pressed')).toBe(false);
      v.expect(v.vi.getTimerCount()).toBe(0);
      v.vi.useRealTimers();
      await settle();
      v.expect(enter).not.toHaveBeenCalled();
      m.dispose();
    },
  );

  v.test('a quick tap shows $pressed for 64 ms and activates', async () => {
    const { m, item, enter } = await mountList();
    v.vi.useFakeTimers();
    m.host.down(50, 50);
    v.vi.advanceTimersByTime(30);
    m.host.up(50, 50);
    v.expect(item.states.has('$pressed')).toBe(true);
    v.vi.advanceTimersByTime(63);
    v.expect(item.states.has('$pressed')).toBe(true);
    v.vi.advanceTimersByTime(1);
    v.expect(item.states.has('$pressed')).toBe(false);
    v.expect(v.vi.getTimerCount()).toBe(0);

    // A new press during the flash takes the state over from it.
    m.host.down(50, 50);
    v.vi.advanceTimersByTime(30);
    m.host.up(50, 50);
    m.host.down(50, 50);
    v.expect(item.states.has('$pressed')).toBe(false);
    v.vi.advanceTimersByTime(150);
    v.expect(item.states.has('$pressed')).toBe(true);
    m.host.sink!.cancel(1);
    v.expect(item.states.has('$pressed')).toBe(false);
    v.expect(v.vi.getTimerCount()).toBe(0);
    v.vi.useRealTimers();
    await settle();
    v.expect(enter).toHaveBeenCalledTimes(2);
    m.dispose();
  });

  v.test(
    'a mouse shows $pressed at once; a pen waits like a finger; the largest delay on the way out wins',
    async () => {
      let item!: lng.ElementNode;
      const m = await mount(() => (
        <view width={400} height={400} pointerPressDelay={150}>
          <view width={400} height={400} pointerPressDelay={100}>
            <view ref={item} width={100} height={100} onEnter={() => {}} />
          </view>
        </view>
      ));
      v.vi.useFakeTimers();
      m.host.sink!.down(1, { x: 50, y: 50, pointerType: 'mouse' });
      v.expect(item.states.has('$pressed')).toBe(true);
      m.host.sink!.cancel(1);

      m.host.sink!.down(1, { x: 50, y: 50, pointerType: 'pen' });
      v.vi.advanceTimersByTime(100);
      v.expect(item.states.has('$pressed')).toBe(false);
      v.vi.advanceTimersByTime(50);
      v.expect(item.states.has('$pressed')).toBe(true);
      m.host.sink!.cancel(1);
      v.expect(v.vi.getTimerCount()).toBe(0);
      v.vi.useRealTimers();
      m.dispose();
    },
  );
});

// Touch hosts report several fingers. A node's drag belongs to the finger
// that started it; every other node is still free.
v.describe('two fingers', () => {
  type Call = [phase: string, x: number, y: number, ox: number, oy: number];
  const record =
    (calls: Call[]) =>
    (
      phase: string,
      point: { x: number; y: number },
      origin: { x: number; y: number },
    ) => {
      calls.push([phase, point.x, point.y, origin.x, origin.y]);
    };

  v.test(
    'a second finger on a node that is being dragged is not part of the gesture, and not a click',
    async () => {
      const calls: Call[] = [];
      const click = v.vi.fn();
      const m = await mount(() => (
        <view
          width={400}
          height={400}
          onPointerDrag={record(calls)}
          onMouseClick={click}
        />
      ));
      m.host.down(100, 300, 1);
      m.host.move(100, 250, 1);
      m.host.move(100, 200, 1);
      v.expect(calls.map((call) => call[0])).toEqual(['start', 'move', 'move']);

      // The second finger lands far away and travels: the handler hears
      // nothing of it. Before, it got a second `start` from that finger.
      m.host.down(300, 350, 2);
      m.host.move(300, 150, 2);
      m.host.move(300, 50, 2);
      v.expect(calls).toHaveLength(3);
      m.host.up(300, 50, 2);
      v.expect(calls).toHaveLength(3);
      v.expect(click).not.toHaveBeenCalled();

      // The first finger still owns the drag, from its own origin.
      m.host.move(100, 190, 1);
      v.expect(calls.at(-1)).toEqual(['move', 100, 190, 100, 300]);
      m.host.up(100, 190, 1);
      v.expect(calls.at(-1)![0]).toBe('end');
      m.dispose();
    },
  );

  v.test(
    'when the owner lifts first, the waiting finger takes the node over from where it is',
    async () => {
      const calls: Call[] = [];
      const action = v.vi.fn();
      // A handler that measures from the origin, as swipe actions and
      // pull-to-refresh do: a stale origin would be a jump.
      const swipe = createSwipeActions({ onAction: action });
      const m = await mount(() => (
        <view
          width={800}
          height={100}
          onPointerDrag={(phase, point, origin) => {
            record(calls)(phase, point, origin);
            swipe.drag(phase, point, origin);
          }}
        />
      ));
      m.host.down(100, 50, 1);
      m.host.move(120, 50, 1);
      m.host.move(130, 50, 1);
      v.expect(swipe.offset()).toBe(30);

      // The second finger travels 300 units while it is ignored.
      m.host.down(400, 50, 2);
      m.host.move(550, 50, 2);
      m.host.move(700, 50, 2);
      v.expect(swipe.offset()).toBe(30);

      // The owner lifts short of the threshold: the row springs back.
      m.host.up(130, 50, 1);
      v.expect(swipe.offset()).toBe(0);
      v.expect(action).not.toHaveBeenCalled();

      // The second finger's next move starts its own drag, here and now.
      m.host.move(705, 50, 2);
      v.expect(calls.at(-2)).toEqual(['start', 705, 50, 705, 50]);
      v.expect(swipe.offset()).toBe(0);
      m.host.move(725, 50, 2);
      v.expect(calls.at(-1)).toEqual(['move', 725, 50, 705, 50]);
      v.expect(swipe.offset()).toBe(20);
      m.host.up(725, 50, 2);
      // 20 units is not a swipe: the 300 it travelled before do not count.
      v.expect(action).not.toHaveBeenCalled();
      v.expect(swipe.offset()).toBe(0);
      m.dispose();
    },
  );

  v.test('two nodes are dragged by two fingers, each on its own', async () => {
    const left: Call[] = [];
    const right: Call[] = [];
    const m = await mount(() => (
      <>
        <view width={400} height={400} onPointerDrag={record(left)} />
        <view x={500} width={400} height={400} onPointerDrag={record(right)} />
      </>
    ));
    m.host.down(100, 300, 1);
    m.host.move(100, 250, 1);
    m.host.down(600, 100, 2);
    m.host.move(600, 160, 2);
    m.host.move(100, 240, 1);
    m.host.move(600, 170, 2);
    v.expect(left).toEqual([
      ['start', 100, 250, 100, 300],
      ['move', 100, 250, 100, 300],
      ['move', 100, 240, 100, 300],
    ]);
    v.expect(right).toEqual([
      ['start', 600, 160, 600, 100],
      ['move', 600, 160, 600, 100],
      ['move', 600, 170, 600, 100],
    ]);
    m.host.up(100, 240, 1);
    m.host.up(600, 170, 2);
    v.expect(left.at(-1)![0]).toBe('end');
    v.expect(right.at(-1)![0]).toBe('end');
    m.dispose();
  });

  v.test(
    'during a drag a tap on another control still clicks; a tap or a hold on what is being dragged does not',
    async () => {
      const outside = v.vi.fn();
      const inside = v.vi.fn();
      const hold = v.vi.fn();
      const m = await mount(() => (
        <>
          {/* A list a finger drags, with a row in it. */}
          <view width={400} height={400} onPointerDrag={() => {}}>
            <view
              y={300}
              width={400}
              height={80}
              onMouseClick={inside}
              onPointerHold={hold}
            />
          </view>
          {/* A button beside the list. */}
          <view x={500} width={200} height={80} onMouseClick={outside} />
        </>
      ));
      v.vi.useFakeTimers();
      try {
        m.host.down(100, 100, 1);
        m.host.move(100, 60, 1);

        m.host.down(550, 40, 2);
        m.host.up(550, 40, 2);
        v.expect(outside).toHaveBeenCalledTimes(1);

        // The row moves under the second finger: resting on it is not a
        // hold, and lifting is not a tap.
        m.host.down(100, 340, 3);
        v.vi.advanceTimersByTime(600);
        m.host.up(100, 340, 3);
        v.expect(hold).not.toHaveBeenCalled();
        v.expect(inside).not.toHaveBeenCalled();

        // Once the drag has ended the row is a control again.
        m.host.up(100, 60, 1);
        m.host.down(100, 340, 3);
        m.host.up(100, 340, 3);
        v.expect(inside).toHaveBeenCalledTimes(1);
      } finally {
        v.vi.useRealTimers();
      }
      m.dispose();
    },
  );
});

v.describe('pointer enter, leave and context menus', () => {
  v.test(
    'enter and leave follow the target and the cursor follows cursorStyle',
    async () => {
      const enter = v.vi.fn();
      const leave = v.vi.fn();
      const m = await mount(() => (
        <view
          x={100}
          y={100}
          width={200}
          height={100}
          cursorStyle="text"
          onPointerEnter={enter}
          onPointerLeave={leave}
        />
      ));
      m.host.move(150, 150);
      v.expect(enter).toHaveBeenCalledTimes(1);
      v.expect(leave).not.toHaveBeenCalled();
      v.expect(m.host.cursor).toHaveBeenLastCalledWith('text');
      // A move within the same target is not a second enter.
      m.host.move(160, 160);
      v.expect(enter).toHaveBeenCalledTimes(1);
      m.host.move(600, 600);
      v.expect(leave).toHaveBeenCalledTimes(1);
      v.expect(m.host.cursor).toHaveBeenLastCalledWith(undefined);
      // Leaving the surface also leaves the target.
      m.host.move(150, 150);
      m.host.sink!.leave();
      v.expect(leave).toHaveBeenCalledTimes(2);
      m.dispose();
    },
  );

  v.test(
    'a secondary click reaches the nearest handler and is not a click',
    async () => {
      const click = v.vi.fn();
      const inner = v.vi.fn();
      const outer = v.vi.fn();
      const m = await mount(() => (
        <view x={0} y={0} width={500} height={400} onPointerContext={outer}>
          <view
            x={100}
            y={100}
            width={200}
            height={100}
            onEnter={click}
            onPointerContext={inner}
          />
        </view>
      ));
      v.expect(m.host.sink!.context!({ x: 150, y: 150 })).toBe(true);
      v.expect(inner).toHaveBeenCalledTimes(1);
      v.expect(inner.mock.calls[0]![0]).toEqual({ x: 150, y: 150 });
      v.expect(outer).not.toHaveBeenCalled();
      v.expect(click).not.toHaveBeenCalled();
      // Outside the inner control the outer handler takes it.
      v.expect(m.host.sink!.context!({ x: 450, y: 350 })).toBe(true);
      v.expect(outer).toHaveBeenCalledTimes(1);
      // Empty space handles nothing.
      v.expect(m.host.sink!.context!({ x: 700, y: 700 })).toBe(false);
      m.dispose();
    },
  );

  v.test('a disabled control stops the context search', async () => {
    const outer = v.vi.fn();
    const m = await mount(() => (
      <view x={0} y={0} width={500} height={400} onPointerContext={outer}>
        <view
          x={100}
          y={100}
          width={200}
          height={100}
          ariaDisabled
          onPointerContext={() => {}}
        />
      </view>
    ));
    v.expect(m.host.sink!.context!({ x: 150, y: 150 })).toBe(false);
    v.expect(outer).not.toHaveBeenCalled();
    m.dispose();
  });

  v.test.each(['host', 'browser'])(
    'Escape cancels an active drag through %s keys',
    async (mode) => {
      const keys = mode === 'host' ? new KeyTarget() : undefined;
      const phases: string[] = [];
      const m = await mount(
        () => (
          <view
            x={0}
            y={0}
            width={400}
            height={400}
            onPointerDrag={(phase) => phases.push(phase)}
          />
        ),
        {},
        keys,
      );
      m.host.down(50, 50);
      m.host.move(50, 120);
      // The move that crossed the slop starts the drag and reports the move.
      v.expect(phases).toEqual(['start', 'move']);
      if (keys) keys.down('Escape');
      else
        document.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }),
        );
      v.expect(phases).toEqual(['start', 'move', 'cancel']);
      m.host.up(50, 120);
      // Cancelled is not also an end.
      v.expect(phases).toEqual(['start', 'move', 'cancel']);
      m.dispose();
    },
  );
});

v.describe('cost', () => {
  v.test(
    'moving the pointer sets no timer, schedules no frame and adds no listener',
    async () => {
      const m = await mount(() => (
        <>
          <view x={0} y={0} width={200} height={200} onEnter={() => {}} />
          <view x={300} y={0} width={200} height={200} onEnter={() => {}} />
        </>
      ));
      const spies = [
        v.vi.spyOn(globalThis, 'setTimeout'),
        v.vi.spyOn(globalThis, 'setInterval'),
        v.vi.spyOn(globalThis, 'requestAnimationFrame'),
        v.vi.spyOn(globalThis, 'queueMicrotask'),
        v.vi.spyOn(window, 'addEventListener'),
        v.vi.spyOn(document, 'addEventListener'),
      ];
      try {
        for (let i = 0; i < 200; i++) m.host.move((i * 7) % 500, 100);
        // A press on a node without a hold handler needs no deadline either.
        m.host.down(50, 50);
        m.host.move(60, 60);
        m.host.sink!.cancel(1);
        for (const spy of spies) v.expect(spy).not.toHaveBeenCalled();
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
      m.dispose();
    },
  );

  v.test(
    'the scene keeps no reference to the point a host passes',
    async () => {
      let tile!: lng.ElementNode;
      const click = v.vi.fn();
      const m = await mount(() => (
        <view ref={tile} width={200} height={200} onMouseClick={click} />
      ));
      // A host may reuse one point object for every event.
      const point = { x: 50, y: 50 };
      m.host.sink!.down(1, point);
      point.x = 60;
      m.host.sink!.move(1, point);
      point.x = 70;
      m.host.sink!.up(1, point);
      point.x = 999;
      // The click's point is the scene's own: its place and its press's
      // clock (this host gave no time).
      v.expect(click.mock.calls[0]![0]).toMatchObject({
        x: 70,
        y: 50,
        synthetic: true,
      });
      m.dispose();
    },
  );
});

v.describe('catching a press: onPointerDownCapture', () => {
  v.test(
    'every hook from the outermost in sees the press, with the pressed node',
    async () => {
      let outer!: lng.ElementNode;
      let middle!: lng.ElementNode;
      let item!: lng.ElementNode;
      const calls: [string, lng.ElementNode, number, number][] = [];
      const hook = (name: string) =>
        function (
          this: lng.ElementNode,
          point: lng.ScenePoint,
          node: lng.ElementNode,
        ) {
          calls.push([name, node, point.x, point.y]);
          v.expect(this.id).toBe(name);
          // The outer one catches: the inner ones still run.
          return name === 'outer';
        };
      const enter = v.vi.fn();
      const m = await mount(() => (
        <view
          ref={outer}
          id="outer"
          width={400}
          height={400}
          onPointerDownCapture={hook('outer')}
        >
          <view
            ref={middle}
            id="middle"
            width={400}
            height={400}
            onPointerDownCapture={hook('middle')}
          >
            <view
              ref={item}
              id="item"
              width={100}
              height={100}
              onEnter={enter}
              onPointerDownCapture={hook('item')}
            />
          </view>
        </view>
      ));
      m.host.down(20, 30);
      v.expect(calls).toEqual([
        ['outer', item, 20, 30],
        ['middle', item, 20, 30],
        ['item', item, 20, 30],
      ]);
      v.expect(outer.id).toBe('outer');
      v.expect(middle.id).toBe('middle');
      m.host.up(20, 30);
      await settle();
      v.expect(enter).not.toHaveBeenCalled();
      m.dispose();
    },
  );

  v.test(
    'a caught press shows no pressed state, holds nothing and activates nothing, and a drag still routes',
    async () => {
      let item!: lng.ElementNode;
      const enter = v.vi.fn();
      const click = v.vi.fn();
      const hold = v.vi.fn();
      const phases: string[] = [];
      const ups: string[] = [];
      let moving = true;
      const m = await mount(() => (
        <view
          width={400}
          height={400}
          onPointerDownCapture={() => moving}
          onPointerUpCapture={(point) => void ups.push(`${point.x},${point.y}`)}
          onPointerDrag={(phase) => void phases.push(phase)}
        >
          <view
            ref={item}
            width={100}
            height={100}
            onEnter={enter}
            onPointerHold={hold}
            $pressed={{ alpha: 0.5 }}
          />
        </view>
      ));
      v.vi.useFakeTimers();
      try {
        // A tap on moving content: a catch.
        m.host.down(20, 20);
        v.expect(item.states.has('$pressed')).toBe(false);
        v.vi.advanceTimersByTime(1_000);
        v.expect(v.vi.getTimerCount()).toBe(0);
        m.host.up(20, 20);
        v.expect(ups).toEqual(['20,20']);

        // A long press on it holds nothing either.
        m.host.down(20, 20);
        v.vi.advanceTimersByTime(1_000);
        m.host.up(20, 20);
        v.expect(hold).not.toHaveBeenCalled();

        // A drag from a caught press still goes to the draggable.
        m.host.down(20, 20);
        m.host.move(20, 60);
        m.host.move(20, 80);
        m.host.up(20, 80);
        v.expect(phases).toEqual(['start', 'move', 'move', 'end']);

        // Cancelled by the platform: still let go.
        m.host.down(20, 20);
        m.host.sink!.cancel(1);
        v.expect(ups).toEqual(['20,20', '20,20', '20,80', '20,20']);
        v.vi.runAllTimers();
      } finally {
        v.vi.useRealTimers();
      }
      await settle();
      v.expect(enter).not.toHaveBeenCalled();
      v.expect(click).not.toHaveBeenCalled();

      // Resting content: the same tap is a tap, and nothing lets go.
      moving = false;
      m.host.down(20, 20);
      v.expect(item.states.has('$pressed')).toBe(true);
      m.host.up(20, 20);
      await settle();
      v.expect(enter).toHaveBeenCalledTimes(1);
      v.expect(ups).toHaveLength(4);
      m.dispose();
    },
  );

  v.test('the walk sets no timer and schedules nothing', async () => {
    const m = await mount(() => (
      <view width={400} height={400} onPointerDownCapture={() => false}>
        <view width={400} height={400} onPointerDownCapture={() => false}>
          <view width={100} height={100} onEnter={() => {}} />
        </view>
      </view>
    ));
    const spies = [
      v.vi.spyOn(globalThis, 'setTimeout'),
      v.vi.spyOn(globalThis, 'requestAnimationFrame'),
      v.vi.spyOn(globalThis, 'queueMicrotask'),
    ];
    try {
      m.host.down(20, 20);
      m.host.sink!.cancel(1);
      for (const spy of spies) v.expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    m.dispose();
  });
});

v.describe('createInputScope: a pointer source a host pushes into', () => {
  v.test(
    'does nothing until connected, then forwards; Tab walks the focus stops',
    async () => {
      let first!: lng.ElementNode;
      let second!: lng.ElementNode;
      const m = await mount(() => (
        <>
          <view ref={first} width={100} height={100} onEnter={() => {}} />
          <view
            ref={second}
            x={200}
            width={100}
            height={100}
            onEnter={() => {}}
          />
          <view
            x={400}
            width={100}
            height={100}
            ariaDisabled
            onEnter={() => {}}
          />
        </>
      ));
      const scope = createInputScope();
      v.expect(scope.down(1, { x: 50, y: 50 })).toBe(false);
      scope.move(1, { x: 50, y: 50 });
      v.expect(first.states.has('$hover')).toBe(false);
      v.expect(scope.key('Tab', true)).toBe(false);

      const disconnect = scope.connect(m.pointer);
      scope.move(1, { x: 50, y: 50 });
      v.expect(first.states.has('$hover')).toBe(true);
      v.expect(scope.down(1, { x: 50, y: 50 })).toBe(true);
      scope.cancelAll();

      v.expect(scope.key('Tab', true)).toBe(true);
      await settle();
      v.expect(lng.activeElement()).toBe(first);
      scope.key('Tab', true);
      await settle();
      v.expect(lng.activeElement()).toBe(second);
      // Around at the end, skipping the disabled one; Shift+Tab goes back.
      scope.key('Tab', true);
      await settle();
      v.expect(lng.activeElement()).toBe(first);
      scope.key('Tab', true, false, true);
      await settle();
      v.expect(lng.activeElement()).toBe(second);
      v.expect(scope.key('Enter', true)).toBe(false);

      disconnect();
      v.expect(scope.down(1, { x: 50, y: 50 })).toBe(false);
      m.dispose();
    },
  );
});
