// The held-key policy, in the focus manager for every host: one press is one
// action (Enter, Back, Space, Escape and other mapped keys act once however
// long they are held), arrows repeat, a burst of repeats replayed by a
// stalled thread moves focus once, and a list follows a held arrow with
// linear tracking legs instead of restarting an eased curve per repeat.
import * as v from 'vitest';
import { createRoot, createSignal } from 'solid-js';
import * as lng from '@solid-multiplatform/platform';
import {
  Column,
  Grid,
  Modal,
  Row,
  VirtualGrid,
  defaultTransitionBack,
  defaultTransitionDown,
  isKeyHeld,
  spatialForwardFocus,
  spatialHandleNavigation,
  useFocusManager,
  type GridItemProps,
  type KeyMap,
} from '@solid-multiplatform/platform/primitives';
import { setFocusPath } from '../src/core/focusManager.js';
import { setActiveElement } from '../src/core/activeElement.js';
import { Button } from '../src/primitives/Button.jsx';
import { bindBackKey, createBackDispatcher } from '../src/sdk/shortcuts.js';
import { setCapabilities } from '../src/sdk/capabilities.js';
import { motion } from '../src/sdk/motion.js';
import { KeyBridge } from '../src/hosts/nativescript/KeyBridge.js';
import { bindBrowserTV } from '../hosts/web-tv/input.mjs';
import { KeyTarget, flush, mount } from './contract-focus-helpers.js';
import { renderer } from './setup.js';

const savedSetActiveElement = lng.Config.setActiveElement;
const animationsEnabled = lng.Config.animationsEnabled;
const repeatingKeys = lng.Config.repeatingKeys;
let dispose: (() => void) | undefined;

v.beforeAll(() => {
  // Positions are not asserted; transitions are read off the node.
  lng.Config.animationsEnabled = false;
});

v.afterEach(() => {
  dispose?.();
  dispose = undefined;
  v.vi.restoreAllMocks();
  setCapabilities('web');
  lng.Config.repeatingKeys = repeatingKeys;
  lng.Config.keyUpReliable = true;
  lng.Config.preventDefaultOnHandledKeys = false;
  // The focus path and the active element are module state other files see.
  setFocusPath([]);
  setActiveElement(undefined);
});

v.afterAll(() => {
  lng.Config.animationsEnabled = animationsEnabled;
  lng.Config.setActiveElement = savedSetActiveElement;
  // Undo the key map entries this file adds.
  createRoot((done) => {
    useFocusManager({ a: null, d: null } as Partial<KeyMap>, new KeyTarget());
    done();
  });
});

/** Drives `performance.now()`: the focus manager and the lists read it. */
function clock(start = 1000) {
  let now = start;
  v.vi.spyOn(performance, 'now').mockImplementation(() => now);
  return {
    set(ms: number) {
      now = ms;
    },
  };
}

const focusedId = () => lng.activeElement()?.id;

v.describe('one press is one action', () => {
  v.it('a held Enter on a Button presses it once', async () => {
    const onPress = v.vi.fn();
    const m = await mount(() => (
      <Button autofocus onPress={onPress}>
        Play
      </Button>
    ));
    dispose = m.dispose;
    m.target.down('Enter', { keyCode: 13 });
    for (let i = 0; i < 5; i++)
      m.target.down('Enter', { keyCode: 13, repeat: true });
    m.target.up('Enter', { keyCode: 13 });
    v.expect(onPress).toHaveBeenCalledTimes(1);
  });

  v.it('a held Back on a Roku remote closes a dialog once', async () => {
    setCapabilities('roku');
    const [open, setOpen] = createSignal(true);
    const onRequestClose = v.vi.fn();
    let panel!: lng.ElementNode;
    const m = await mount(() => (
      <Modal
        visible={open}
        label="Confirm"
        initialFocus={() => panel}
        onRequestClose={onRequestClose}
      >
        <view ref={panel} width={320} height={200} />
      </Modal>
    ));
    dispose = () => {
      setOpen(false);
      m.dispose();
    };
    await flush();
    v.expect(lng.activeElement()).toBe(panel);
    m.target.down('Backspace', { keyCode: 8 });
    for (let i = 0; i < 4; i++)
      m.target.down('Backspace', { keyCode: 8, repeat: true });
    v.expect(onRequestClose).toHaveBeenCalledTimes(1);
  });

  v.it(
    'a consumed repeat counts as handled, and an unmapped key still repeats',
    async () => {
      lng.Config.preventDefaultOnHandledKeys = true;
      const onEnter = v.vi.fn(() => true);
      const onKeyPress = v.vi.fn(() => false);
      const m = await mount(() => (
        <view autofocus onEnter={onEnter} onKeyPress={onKeyPress} />
      ));
      dispose = m.dispose;
      m.target.down('Enter');
      const repeat = m.target.down('Enter', { repeat: true });
      v.expect(onEnter).toHaveBeenCalledTimes(1);
      v.expect(repeat.preventDefault).toHaveBeenCalledTimes(1);
      m.target.up('Enter');

      m.target.down('PageDown');
      m.target.down('PageDown', { repeat: true });
      m.target.down('PageDown', { repeat: true });
      v.expect(onKeyPress).toHaveBeenCalledTimes(3);
    },
  );

  v.it(
    'a keyboard Backspace repeats: it edits text, it is not Back',
    async () => {
      const onKeyPress = v.vi.fn(() => false);
      const m = await mount(() => <view autofocus onKeyPress={onKeyPress} />);
      dispose = m.dispose;
      m.target.down('Backspace', { keyCode: 8 });
      m.target.down('Backspace', { keyCode: 8, repeat: true });
      m.target.down('Backspace', { keyCode: 8, repeat: true });
      v.expect(onKeyPress).toHaveBeenCalledTimes(3);
    },
  );

  v.it('a held remote Back reaches onBack once per press', async () => {
    setCapabilities('roku');
    const onBack = v.vi.fn(() => true);
    const m = await mount(() => <view autofocus onBack={onBack} />);
    dispose = m.dispose;
    m.target.down('Backspace', { keyCode: 8 });
    for (let i = 0; i < 6; i++)
      m.target.down('Backspace', { keyCode: 8, repeat: true });
    m.target.up('Backspace', { keyCode: 8 });
    m.target.down('Backspace', { keyCode: 8 });
    v.expect(onBack).toHaveBeenCalledTimes(2);
  });

  v.it(
    'KeyBridge (Android TV, tvOS): a held OK presses once, a held Down keeps moving',
    async () => {
      const bridge = new KeyBridge();
      const onPress = v.vi.fn();
      dispose = renderer.render(() => {
        useFocusManager(undefined, bridge);
        return (
          <Column autofocus>
            <Button id="b0" onPress={onPress}>
              Play
            </Button>
            {Array.from({ length: 9 }, (_, i) => (
              <view id={`b${i + 1}`} width={400} height={100} />
            ))}
          </Column>
        );
      }) as unknown as () => void;
      await flush();
      v.expect(focusedId()).toBe('b0');
      v.vi.useFakeTimers();
      try {
        bridge.down('Enter');
        v.vi.advanceTimersByTime(2000);
        bridge.up('Enter');
        // The press, then a repeat at 400 ms and every 80 ms after.
        bridge.down('ArrowDown');
        v.vi.advanceTimersByTime(400 + 80 * 3);
        bridge.up('ArrowDown');
        v.expect(v.vi.getTimerCount()).toBe(0);
      } finally {
        v.vi.useRealTimers();
      }
      await flush();
      v.expect(onPress).toHaveBeenCalledTimes(1);
      v.expect(focusedId()).toBe('b5');
    },
  );

  v.it('Config.repeatingKeys lets a mapped key repeat', async () => {
    lng.Config.repeatingKeys = ['Up', 'Down', 'Left', 'Right', 'Enter'];
    const time = clock();
    const onEnter = v.vi.fn();
    const m = await mount(() => <view autofocus onEnter={onEnter} />);
    dispose = m.dispose;
    m.target.down('Enter');
    time.set(1400);
    m.target.down('Enter', { repeat: true });
    v.expect(onEnter).toHaveBeenCalledTimes(2);
  });

  v.it('bindBackKey: a held Back key is one Back', () => {
    const target = new EventTarget();
    const back = createBackDispatcher();
    const handle = v.vi.spyOn(back, 'handle');
    const release = bindBackKey(target, back);
    const events = [false, true, true, true].map(
      (repeat) =>
        new KeyboardEvent('keydown', {
          key: 'GoBack',
          repeat,
          cancelable: true,
        }),
    );
    for (const event of events) target.dispatchEvent(event);
    release();
    v.expect(handle).toHaveBeenCalledTimes(1);
    v.expect(events.map((e) => e.defaultPrevented)).toEqual([
      true,
      true,
      true,
      true,
    ]);
  });
});

v.describe('held keys', () => {
  v.it('isKeyHeld: until key-up while key-ups are reliable', async () => {
    const m = await mount(() => <view autofocus />);
    dispose = m.dispose;
    const press = m.target.down('Enter', { keyCode: 13 });
    v.expect(isKeyHeld(press)).toBe(true);
    v.expect(isKeyHeld(press, true)).toBe(false);
    m.target.down('Enter', { keyCode: 13, repeat: true });
    v.expect(isKeyHeld(press, true)).toBe(true);
    m.target.up('Enter', { keyCode: 13 });
    v.expect(isKeyHeld(press)).toBe(false);
  });

  v.it(
    'isKeyHeld: only once a repeat arrives where key-up can go missing',
    async () => {
      lng.Config.keyUpReliable = false;
      const m = await mount(() => <view autofocus />);
      dispose = m.dispose;
      const press = m.target.down('Enter', { keyCode: 13 });
      v.expect(isKeyHeld(press)).toBe(false);
      m.target.down('Enter', { keyCode: 13, repeat: true });
      v.expect(isKeyHeld(press)).toBe(true);
      // A fresh key-down with the key-up missing is a new press.
      m.target.down('Enter', { keyCode: 13 });
      v.expect(isKeyHeld(press)).toBe(false);
    },
  );

  v.it('isKeyHeld: no key is held once the focus manager is gone', async () => {
    const m = await mount(() => <view autofocus />);
    const press = m.target.down('Enter', { keyCode: 13 });
    v.expect(isKeyHeld(press)).toBe(true);
    m.dispose();
    v.expect(isKeyHeld(press)).toBe(false);
  });

  v.it('the webOS host does not rely on key-up', () => {
    const root = document.createElement('div');
    const tv = bindBrowserTV('webos', root, undefined, { pointer: false });
    v.expect(lng.Config.keyUpReliable).toBe(false);
    tv.dispose();
    v.expect(lng.Config.keyUpReliable).toBe(true);
  });
});

v.describe('a list tracks a held arrow', () => {
  const items = (n: number) =>
    Array.from({ length: n }, (_, i) => (
      <view id={`c${i}`} width={400} height={200} />
    ));

  v.it(
    'Column: the first press eases, each repeat is a linear leg half again as long as the time since the last step',
    async () => {
      const time = clock();
      let column!: lng.ElementNode;
      const m = await mount(() => (
        <view width={1920} height={600} clipping>
          <Column ref={column} autofocus>
            {items(10)}
          </Column>
        </view>
      ));
      dispose = m.dispose;
      v.expect(focusedId()).toBe('c0');

      m.target.down('ArrowDown', { keyCode: 40 });
      await flush();
      v.expect(focusedId()).toBe('c1');
      const transition = column.transition as Record<string, unknown>;
      v.expect(transition.y).toEqual(defaultTransitionDown.y);

      for (let i = 1; i <= 4; i++) {
        time.set(1000 + 80 * i);
        m.target.down('ArrowDown', { keyCode: 40, repeat: true });
        await flush();
        v.expect(column.transition).toBe(transition);
        // 1.5 x 80 ms: a repeat up to 40 ms late still finds the leg
        // running. The leg keeps the scroll role of the step it stands in
        // for, so Reduced Motion keeps it moving.
        v.expect(transition.y).toEqual({
          easing: 'linear',
          duration: 120,
          role: 'scroll',
        });
      }
      v.expect(focusedId()).toBe('c5');

      // Released and pressed again: the eased curve, not a leg.
      m.target.up('ArrowDown', { keyCode: 40 });
      time.set(3000);
      m.target.down('ArrowDown', { keyCode: 40 });
      await flush();
      v.expect(focusedId()).toBe('c6');
      v.expect(transition.y).toEqual(defaultTransitionDown.y);
    },
  );

  v.it('the first repeat lasts at most the configured duration', async () => {
    const time = clock();
    let column!: lng.ElementNode;
    const m = await mount(() => (
      <Column ref={column} autofocus>
        {items(4)}
      </Column>
    ));
    dispose = m.dispose;
    m.target.down('ArrowDown', { keyCode: 40 });
    time.set(1400);
    m.target.down('ArrowDown', { keyCode: 40, repeat: true });
    await flush();
    v.expect((column.transition as Record<string, unknown>).y).toEqual({
      easing: 'linear',
      duration: motion().scroll.duration,
      role: 'scroll',
    });
  });

  v.it(
    'repeats a stalled thread replays together move focus once',
    async () => {
      const time = clock();
      const m = await mount(() => <Column autofocus>{items(10)}</Column>);
      dispose = m.dispose;
      m.target.down('ArrowDown', { keyCode: 40 });
      await flush();
      v.expect(focusedId()).toBe('c1');
      time.set(1400);
      for (let i = 0; i < 3; i++)
        m.target.down('ArrowDown', { keyCode: 40, repeat: true });
      await flush();
      v.expect(focusedId()).toBe('c2');
      // The next frame's repeat moves again.
      time.set(1420);
      m.target.down('ArrowDown', { keyCode: 40, repeat: true });
      await flush();
      v.expect(focusedId()).toBe('c3');
    },
  );

  v.it(
    'a repeat replayed in the frame of its press does not move again',
    async () => {
      const time = clock();
      let column!: lng.ElementNode;
      const m = await mount(() => (
        <Column ref={column} autofocus>
          {items(10)}
        </Column>
      ));
      dispose = m.dispose;
      // A thread stalled past the repeat delay delivers both at once: the
      // press eases, and no zero-length leg jumps over it.
      m.target.down('ArrowDown', { keyCode: 40 });
      m.target.down('ArrowDown', { keyCode: 40, repeat: true });
      await flush();
      v.expect(focusedId()).toBe('c1');
      v.expect((column.transition as Record<string, unknown>).y).toBe(
        defaultTransitionDown.y,
      );
      time.set(1020);
      m.target.down('ArrowDown', { keyCode: 40, repeat: true });
      await flush();
      v.expect(focusedId()).toBe('c2');
    },
  );

  v.it(
    'a spring is left to track: retargeted, it keeps its speed',
    async () => {
      const time = clock();
      let column!: lng.ElementNode;
      const spring = { spring: { stiffness: 300, damping: 30 } };
      const m = await mount(() => (
        <Column ref={column} autofocus transition={{ y: spring }}>
          {items(10)}
        </Column>
      ));
      dispose = m.dispose;
      m.target.down('ArrowDown', { keyCode: 40 });
      time.set(1400);
      m.target.down('ArrowDown', { keyCode: 40, repeat: true });
      await flush();
      v.expect(focusedId()).toBe('c2');
      v.expect((column.transition as Record<string, unknown>).y).toBe(spring);
    },
  );

  v.it('a transition the app turned off stays off on repeats', async () => {
    const time = clock();
    let column!: lng.ElementNode;
    const m = await mount(() => (
      <Column ref={column} autofocus transition={{ y: false }}>
        {items(10)}
      </Column>
    ));
    dispose = m.dispose;
    m.target.down('ArrowDown', { keyCode: 40 });
    time.set(1400);
    m.target.down('ArrowDown', { keyCode: 40, repeat: true });
    await flush();
    v.expect((column.transition as Record<string, unknown>).y).toBe(false);
  });

  v.it('Row: a fresh Left after a held Right eases back', async () => {
    const time = clock();
    let row!: lng.ElementNode;
    const m = await mount(() => (
      <Row ref={row} autofocus>
        {items(10)}
      </Row>
    ));
    dispose = m.dispose;
    m.target.down('ArrowRight', { keyCode: 39 });
    for (let i = 1; i < 4; i++) {
      time.set(1400 + 80 * i);
      m.target.down('ArrowRight', { keyCode: 39, repeat: true });
    }
    m.target.up('ArrowRight', { keyCode: 39 });
    await flush();
    v.expect((row.transition as Record<string, unknown>).x).toEqual({
      easing: 'linear',
      duration: 120,
      role: 'scroll',
    });
    time.set(3000);
    m.target.down('ArrowLeft', { keyCode: 37 });
    await flush();
    v.expect((row.transition as Record<string, unknown>).x).toBe(
      defaultTransitionBack.x,
    );
  });

  v.it(
    'a transition the app changes mid-hold is the base of the next step',
    async () => {
      const time = clock();
      let column!: lng.ElementNode;
      const [transition, setTransition] = createSignal<
        Record<string, lng.AnimationSettings>
      >({ alpha: { duration: 100 } });
      const m = await mount(() => (
        <Column ref={column} autofocus transition={transition()}>
          {items(10)}
        </Column>
      ));
      dispose = m.dispose;
      m.target.down('ArrowDown', { keyCode: 40 });
      await flush();
      const applied = column.transition as Record<string, unknown>;
      v.expect(applied.alpha).toEqual({ duration: 100 });
      v.expect(applied.y).toBe(defaultTransitionDown.y);

      const y = { duration: 120, easing: 'ease-out' };
      setTransition({ y });
      await flush();
      time.set(1400);
      m.target.down('ArrowDown', { keyCode: 40, repeat: true });
      await flush();
      v.expect(applied.alpha).toBeUndefined();
      v.expect(applied.y).toEqual({ easing: 'linear', duration: 120 });

      m.target.up('ArrowDown', { keyCode: 40 });
      time.set(3000);
      m.target.down('ArrowDown', { keyCode: 40 });
      await flush();
      v.expect(applied.y).toBe(y);
    },
  );

  v.it('Grid: a held Down scrolls its rows in linear legs', async () => {
    const time = clock();
    let grid!: lng.ElementNode;
    const m = await mount(() => (
      <Grid
        ref={grid}
        autofocus
        items={Array.from({ length: 30 }, (_, i) => i)}
        columns={3}
        itemWidth={100}
        itemHeight={50}
      >
        {(p: GridItemProps<number>) => (
          <view id={`g${p.index}`} x={p.x} y={p.y} width={p.width} />
        )}
      </Grid>
    ));
    dispose = m.dispose;
    m.target.down('ArrowDown', { keyCode: 40 });
    await flush();
    v.expect(focusedId()).toBe('g3');
    v.expect((grid.transition as Record<string, unknown>).y).toBe(
      motion().scroll,
    );
    time.set(1090);
    m.target.down('ArrowDown', { keyCode: 40, repeat: true });
    await flush();
    v.expect(focusedId()).toBe('g6');
    v.expect((grid.transition as Record<string, unknown>).y).toEqual({
      easing: 'linear',
      duration: 135,
      role: 'scroll',
    });
  });
});

v.describe('navigation helpers follow the key map', () => {
  const keyMap = { Left: 'a', Right: 'd' } as Partial<KeyMap>;

  v.it('VirtualGrid: a key mapped to Left moves left', async () => {
    const Cell = (props: { item: number }) => (
      <view id={`g${props.item}`} item={props.item} width={200} height={100} />
    );
    const m = await mount(
      () => (
        <VirtualGrid
          autofocus
          width={700}
          columns={3}
          rows={2}
          each={Array.from({ length: 12 }, (_, i) => i)}
        >
          {(item) => <Cell item={item()} />}
        </VirtualGrid>
      ),
      keyMap,
    );
    dispose = m.dispose;
    v.expect(focusedId()).toBe('g0');
    m.target.down('d');
    await flush();
    v.expect(focusedId()).toBe('g1');
    m.target.down('a');
    await flush();
    v.expect(focusedId()).toBe('g0');
  });

  v.it('spatialHandleNavigation: a key mapped to Left moves left', async () => {
    let grid!: lng.ElementNode;
    const m = await mount(
      () => (
        <view
          ref={grid}
          autofocus
          display="flex"
          flexWrap="wrap"
          width={300}
          height={200}
          selected={0}
          forwardFocus={spatialForwardFocus}
          onLeft={spatialHandleNavigation}
          onRight={spatialHandleNavigation}
        >
          {Array.from({ length: 5 }, (_, i) => (
            <view id={`s${i}`} width={100} height={100} />
          ))}
        </view>
      ),
      keyMap,
    );
    dispose = m.dispose;
    v.expect(focusedId()).toBe('s0');
    m.target.down('d');
    await flush();
    v.expect(focusedId()).toBe('s1');
    m.target.down('a');
    await flush();
    v.expect(focusedId()).toBe('s0');
  });
});
