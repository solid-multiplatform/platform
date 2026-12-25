/**
 * DatePicker: laid out from the safe room at every size, never scaled; day
 * cells, steppers and month buttons stay touch-size on phones and tablets;
 * the type is the UI family's; a tap on a day focuses and selects it; the
 * keyboard model holds, without Intl too.
 */
import * as v from 'vitest';
import { createSignal } from 'solid-js';
import * as lng from '@solid-multiplatform/platform';
import { DatePicker } from '@solid-multiplatform/platform/primitives';
import {
  setCapabilities,
  type PlatformTarget,
} from '../src/sdk/capabilities.js';
import { setTextScale } from '../src/sdk/i18n.js';
import { createScenePointer, type ScenePointer } from '../src/sdk/input.js';
import { useTheme, type Theme } from '../src/sdk/theme.jsx';
import {
  updateViewport,
  zeroInsets,
  type Insets,
} from '../src/sdk/viewport.js';
import { flush, mount, type KeyTarget } from './contract-focus-helpers.js';
import { renderer, waitForUpdate } from './setup.js';

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Size {
  name: string;
  target: PlatformTarget;
  width: number;
  height: number;
  safeArea: Insets;
}

const edges = (top: number, right: number, bottom: number, left: number) => ({
  top,
  right,
  bottom,
  left,
});

const SIZES: Size[] = [
  {
    name: '320x568 iPhone SE',
    target: 'ios',
    width: 320,
    height: 568,
    safeArea: edges(20, 0, 0, 0),
  },
  {
    name: '390x844 iPhone',
    target: 'ios',
    width: 390,
    height: 844,
    safeArea: edges(59, 0, 34, 0),
  },
  {
    name: '360x800 Android phone',
    target: 'android',
    width: 360,
    height: 800,
    safeArea: edges(24, 0, 48, 0),
  },
  {
    name: '844x390 iPhone landscape',
    target: 'ios',
    width: 844,
    height: 390,
    safeArea: edges(0, 47, 21, 47),
  },
  {
    name: '915x412 Android landscape',
    target: 'android',
    width: 915,
    height: 412,
    safeArea: edges(24, 0, 16, 0),
  },
  {
    name: '1280x800 Android tablet',
    target: 'android',
    width: 1280,
    height: 800,
    safeArea: zeroInsets,
  },
  {
    name: '1280x800 desktop',
    target: 'web',
    width: 1280,
    height: 800,
    safeArea: zeroInsets,
  },
  {
    name: '1280x720 Android TV',
    target: 'android-tv',
    width: 1280,
    height: 720,
    safeArea: zeroInsets,
  },
  {
    name: '1920x1080 Roku',
    target: 'roku',
    width: 1920,
    height: 1080,
    safeArea: zeroInsets,
  },
];

const FHD: Size = {
  name: '1920x1080',
  target: 'web',
  width: 1920,
  height: 1080,
  safeArea: zeroInsets,
};

function useSize(size: Size) {
  setCapabilities(size.target);
  updateViewport({
    width: size.width,
    height: size.height,
    scale: 1,
    safeArea: size.safeArea,
    keyboardInset: 0,
    reducedMotion: false,
  });
}

/** The room an overlay may use, worked out here independently of the code. */
const roomOf = (size: Size): Box => ({
  x: size.safeArea.left,
  y: size.safeArea.top,
  width: size.width - size.safeArea.left - size.safeArea.right,
  height: size.height - size.safeArea.top - size.safeArea.bottom,
});

let restore: (() => void) | undefined;
v.afterEach(() => {
  restore?.();
  restore = undefined;
  setTextScale(1);
  useSize(FHD);
});

const texts = (node: unknown): string[] => {
  const current = node as { text?: string; children?: readonly unknown[] };
  if (typeof current.text === 'string') return [current.text];
  return (current.children ?? []).flatMap((child) => texts(child));
};

const findAll = (
  node: unknown,
  predicate: (node: lng.ElementNode) => boolean,
  found: lng.ElementNode[] = [],
): lng.ElementNode[] => {
  if (!lng.isINode(node)) return found;
  if (lng.isElementNode(node) && predicate(node)) found.push(node);
  for (const child of node.children) findAll(child, predicate, found);
  return found;
};

/** Where a node is drawn: its box at its absolute position. */
const boxOf = (node: lng.ElementNode): Box => ({
  x: node.absX ?? 0,
  y: node.absY ?? 0,
  width: node.width,
  height: node.height,
});

function expectInside(inner: Box, outer: Box, what: string) {
  v.expect(inner.x, `${what} left`).toBeGreaterThanOrEqual(outer.x - 0.001);
  v.expect(inner.y, `${what} top`).toBeGreaterThanOrEqual(outer.y - 0.001);
  v.expect(inner.x + inner.width, `${what} right`).toBeLessThanOrEqual(
    outer.x + outer.width + 0.001,
  );
  v.expect(inner.y + inner.height, `${what} bottom`).toBeLessThanOrEqual(
    outer.y + outer.height + 0.001,
  );
}

/** The picker's panel: the dialog's content box holds it. */
const panelNode = (): lng.ElementNode => {
  const dialogs = findAll(
    renderer.rootNode,
    (node) => node.role === 'dialog' && node.ariaLabel === 'Pick a date',
  );
  v.expect(dialogs, 'one open picker').toHaveLength(1);
  return dialogs[0]!.children[0]!.children[0] as lng.ElementNode;
};

/** The day cells, in day order. */
const dayCells = () =>
  findAll(panelNode(), (node) => typeof node.ariaSelected === 'boolean');

const dayCell = (day: number) =>
  dayCells().find((node) => texts(node).join('') === String(day))!;

const button = (label: string) =>
  findAll(
    panelNode(),
    (node) => node.role === 'button' && node.ariaLabel === label,
  )[0]!;

/** A finger down and up on the middle of `node`, as a host reports a tap. */
const tap = (pointer: ScenePointer, node: lng.ElementNode) => {
  const box = boxOf(node);
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  pointer.down(1, point);
  pointer.up(1, point);
};

/** The text drawn in the focused element. */
const focusedText = () => texts(lng.activeElement()).join(' ');

async function press(target: KeyTarget, ...keys: string[]) {
  for (const key of keys) {
    target.down(key);
    target.up(key);
    await flush();
  }
}

v.describe('DatePicker is laid out from the safe room', () => {
  for (const size of SIZES)
    for (const withTime of [false, true])
      v.it(`${size.name}${withTime ? ', with time' : ''}`, async () => {
        useSize(size);
        let theme!: Theme;
        // August 2026 starts on a Saturday: six weeks, the tallest month.
        const dispose = renderer.render(() => {
          theme = useTheme();
          return (
            <DatePicker
              visible
              withTime={withTime}
              title="Pick a date"
              value={new Date(2026, 7, 15)}
            />
          );
        });
        restore = dispose;
        await waitForUpdate();
        const panel = panelNode();

        // Inside the room, centred in it, in window coordinates.
        const room = roomOf(size);
        expectInside(boxOf(panel), room, 'panel');

        // Nothing under the panel is scaled.
        for (const node of findAll(panel, () => true)) {
          v.expect(node.scale ?? 1, 'scale').toBe(1);
          v.expect(node.scaleX ?? 1, 'scaleX').toBe(1);
          v.expect(node.scaleY ?? 1, 'scaleY').toBe(1);
        }

        // Every day of the month, in a six-week grid.
        const days = dayCells();
        v.expect(days).toHaveLength(31);

        // Touch targets: every day, stepper and month button.
        const targets = [
          ...days,
          ...findAll(panel, (node) => node.role === 'button'),
        ];
        v.expect(targets.length).toBeGreaterThanOrEqual(
          31 + 4 + (withTime ? 2 : 0),
        );
        const min = theme.metrics.minTarget;
        if (size.target === 'ios') v.expect(min).toBe(44);
        if (size.target === 'android') v.expect(min).toBe(48);
        for (const node of targets) {
          const box = boxOf(node);
          const what = `${node.ariaLabel ?? texts(node).join('')}`;
          v.expect(box.width, `${what} width`).toBeGreaterThanOrEqual(min);
          v.expect(box.height, `${what} height`).toBeGreaterThanOrEqual(min);
        }

        // The day type is the family's body type.
        const dayText = days[0]!.children[0] as unknown as {
          fontSize: number;
        };
        v.expect(dayText.fontSize).toBe(theme.typography.body);

        // Without a keyboard, everything is in sight: the content is not
        // clipped, and the actions are inside the panel.
        v.expect(panel.clipping ?? false, 'clipping').toBe(false);
        expectInside(boxOf(button('Done')), boxOf(panel), 'Done');
        expectInside(boxOf(days.at(-1)!), boxOf(panel), 'the 31st');
      });

  v.it('a TV panel is tv-sized: wider than a phone, with TV type', async () => {
    useSize(SIZES.find((size) => size.target === 'roku')!);
    let theme!: Theme;
    const dispose = renderer.render(() => {
      theme = useTheme();
      return (
        <DatePicker visible title="Pick a date" value={new Date(2026, 7, 15)} />
      );
    });
    restore = dispose;
    await waitForUpdate();
    v.expect(theme.family).toBe('tv');
    v.expect(theme.typography.body).toBe(29);
    const panel = panelNode();
    v.expect(panel.width).toBe(theme.metrics.dialogWidth);
    // Centred in the room.
    v.expect(panel.x * 2 + panel.width).toBe(1920);
  });

  v.it(
    'in compact height the title, month, time and actions stand beside the calendar',
    async () => {
      useSize(SIZES.find((size) => size.name.includes('iPhone landscape'))!);
      const dispose = renderer.render(() => (
        <DatePicker
          visible
          withTime
          title="Pick a date"
          value={new Date(2026, 7, 15)}
        />
      ));
      restore = dispose;
      await waitForUpdate();
      const days = dayCells();
      const right = Math.max(...days.map((day) => boxOf(day).x + day.width));
      for (const label of ['Done', 'Cancel', 'Next month', 'Add an hour'])
        v.expect(boxOf(button(label)).x, label).toBeGreaterThanOrEqual(right);
    },
  );

  v.it(
    'on a 720 TV the side column is reached with Up and Down and left with Left',
    async () => {
      useSize(SIZES.find((size) => size.target === 'android-tv')!);
      const { target, dispose } = await mount(() => (
        <DatePicker
          visible
          withTime
          title="Pick a date"
          value={new Date(2026, 7, 15)}
        />
      ));
      restore = dispose;
      await flush();
      await flush();
      const days = dayCells();
      const right = Math.max(...days.map((day) => boxOf(day).x + day.width));
      v.expect(boxOf(button('Done')).x).toBeGreaterThanOrEqual(right);
      v.expect(focusedText()).toBe('15');
      // Past the last week: the time row, then the actions, beside the days.
      await press(target, 'ArrowDown', 'ArrowDown', 'ArrowDown');
      v.expect(lng.activeElement()!.ariaLabel).toBe('Add an hour');
      await press(target, 'ArrowDown');
      v.expect(focusedText()).toBe('Done');
      await press(target, 'ArrowLeft');
      v.expect(focusedText()).toBe('Cancel');
      // Left again goes back to the days, on the chosen one.
      await press(target, 'ArrowLeft');
      v.expect(focusedText()).toBe('15');
      // Above the first week is the month row.
      await press(target, 'ArrowUp', 'ArrowUp', 'ArrowUp');
      v.expect(lng.activeElement()!.ariaLabel).toBe('Previous month');
      // The side column is a column: Down and Up move along it, to what is
      // drawn below and above, not back across to the days.
      await press(target, 'ArrowDown');
      v.expect(lng.activeElement()!.ariaLabel).toBe('Add an hour');
      // The actions keep the one last focused.
      await press(target, 'ArrowDown');
      v.expect(focusedText()).toBe('Cancel');
      await press(target, 'ArrowUp', 'ArrowUp');
      v.expect(lng.activeElement()!.ariaLabel).toBe('Previous month');
      // Left on the month row goes back to the days, which are to its
      // left; it does not turn the month.
      await press(target, 'ArrowLeft');
      v.expect(focusedText()).toBe('15');
      v.expect(texts(panelNode()).join('|')).toContain('August 2026');
    },
  );

  v.it(
    'beside the calendar without a time, the month row and the actions are one column',
    async () => {
      useSize(SIZES.find((size) => size.target === 'android-tv')!);
      const { target, dispose } = await mount(() => (
        <DatePicker visible title="Pick a date" value={new Date(2026, 7, 15)} />
      ));
      restore = dispose;
      await flush();
      await flush();
      const days = dayCells();
      const right = Math.max(...days.map((day) => boxOf(day).x + day.width));
      v.expect(boxOf(button('Done')).x).toBeGreaterThanOrEqual(right);
      await press(target, 'ArrowUp', 'ArrowUp', 'ArrowUp');
      v.expect(lng.activeElement()!.ariaLabel).toBe('Previous month');
      await press(target, 'ArrowDown');
      v.expect(focusedText()).toBe('Done');
      await press(target, 'ArrowUp');
      v.expect(lng.activeElement()!.ariaLabel).toBe('Previous month');
      // From the days, Down past the last week still reaches the actions.
      await press(target, 'ArrowLeft');
      v.expect(focusedText()).toBe('15');
      await press(target, 'ArrowDown', 'ArrowDown', 'ArrowDown');
      v.expect(focusedText()).toBe('Done');
    },
  );

  v.it(
    'an over-tall panel clips, and keyboard focus brings what it reaches into sight',
    async () => {
      // Large text on a phone on its side: six weeks of 48-high days do not
      // fit beside or under anything.
      const size: Size = {
        name: '800x360 Android landscape',
        target: 'android',
        width: 800,
        height: 360,
        safeArea: edges(24, 48, 0, 0),
      };
      useSize(size);
      setTextScale(2);
      const { target, dispose } = await mount(() => (
        <DatePicker
          visible
          withTime
          title="Pick a date"
          value={new Date(2026, 7, 15)}
        />
      ));
      restore = dispose;
      await flush();
      await flush();
      const panel = panelNode();
      const room = roomOf(size);
      const window = boxOf(panel);
      expectInside(window, room, 'panel');
      v.expect(panel.clipping).toBe(true);
      v.expect(window.height).toBe(room.height);

      v.expect(focusedText()).toBe('15');
      expectInside(boxOf(lng.activeElement()!), window, 'the 15th');
      // Down to the last week, then the time row and the actions.
      await press(target, 'ArrowDown', 'ArrowDown');
      v.expect(focusedText()).toBe('29');
      expectInside(boxOf(lng.activeElement()!), window, 'the 29th');
      await press(target, 'ArrowDown', 'ArrowDown');
      v.expect(focusedText()).toBe('Done');
      expectInside(boxOf(button('Done')), window, 'Done');
      // Back up to the month buttons.
      await press(target, 'ArrowUp', 'ArrowUp');
      for (let i = 0; i < 6 && lng.activeElement()?.role !== 'button'; i++)
        await press(target, 'ArrowUp');
      v.expect(lng.activeElement()!.ariaLabel).toMatch(/month/);
      expectInside(boxOf(lng.activeElement()!), window, 'month button');
    },
  );

  // Large text sizes (iOS accessibility sizes, Android's 200 % font scale):
  // the type grows and the cells are fitted to it, but nothing shrinks
  // under a touch target and the panel never leaves the room.
  for (const size of SIZES.filter(
    (size) => size.target === 'ios' || size.target === 'android',
  ))
    v.it(`${size.name} at large text sizes`, async () => {
      for (const scale of [1.5, 2, 3]) {
        useSize(size);
        setTextScale(scale);
        let theme!: Theme;
        const dispose = renderer.render(() => {
          theme = useTheme();
          return (
            <DatePicker
              visible
              withTime
              title="Pick a date"
              value={new Date(2026, 7, 15)}
            />
          );
        });
        try {
          await waitForUpdate();
          const panel = panelNode();
          expectInside(boxOf(panel), roomOf(size), `x${scale} panel`);
          const min = theme.metrics.minTarget;
          for (const node of [
            ...dayCells(),
            ...findAll(panel, (node) => node.role === 'button'),
          ]) {
            const what = `x${scale} ${node.ariaLabel ?? texts(node).join('')}`;
            v.expect(node.width, `${what} width`).toBeGreaterThanOrEqual(min);
            v.expect(node.height, `${what} height`).toBeGreaterThanOrEqual(min);
            v.expect(node.scale ?? 1, `${what} scale`).toBe(1);
          }
        } finally {
          dispose();
        }
      }
    });

  v.it(
    'a keyboard that rises while it is open shrinks the room; focus stays in sight',
    async () => {
      const size = SIZES.find((size) => size.name.includes('Android phone'))!;
      useSize(size);
      const { target, dispose } = await mount(() => (
        <DatePicker
          visible
          withTime
          title="Pick a date"
          value={new Date(2026, 7, 29)}
        />
      ));
      restore = dispose;
      await flush();
      await flush();
      v.expect(focusedText()).toBe('29');
      updateViewport({
        width: size.width,
        height: size.height,
        scale: 1,
        safeArea: size.safeArea,
        keyboardInset: 400,
        reducedMotion: false,
      });
      await flush();
      const panel = panelNode();
      const window = boxOf(panel);
      expectInside(window, { ...roomOf(size), height: 400 - 24 }, 'panel');
      v.expect(panel.clipping).toBe(true);
      expectInside(boxOf(lng.activeElement()!), window, 'the 29th');
      await press(target, 'ArrowDown', 'ArrowDown');
      v.expect(focusedText()).toBe('Done');
      expectInside(boxOf(lng.activeElement()!), window, 'Done');
    },
  );

  v.it(
    'a rotation while it is open lays it out again and keeps focus in sight',
    async () => {
      // An over-tall panel on a phone at 3x text, turned on its side.
      const portrait = SIZES.find((size) => size.name === '390x844 iPhone')!;
      const landscape = SIZES.find((size) => size.name.includes('landscape'))!;
      useSize(portrait);
      setTextScale(3);
      const { target, dispose } = await mount(() => (
        <DatePicker
          visible
          withTime
          title="Pick a date"
          value={new Date(2026, 7, 29)}
        />
      ));
      restore = dispose;
      await flush();
      await flush();
      await press(target, 'ArrowDown');
      v.expect(lng.activeElement()!.ariaLabel).toBe('Add an hour');
      useSize(landscape);
      await flush();
      const panel = panelNode();
      expectInside(boxOf(panel), roomOf(landscape), 'panel');
      v.expect(panel.clipping).toBe(true);
      expectInside(boxOf(lng.activeElement()!), boxOf(panel), 'the stepper');
    },
  );
});

v.describe('DatePicker', () => {
  v.it(
    'a tap on a day focuses and selects it; a tap on Done commits',
    async () => {
      useSize(SIZES[1]!);
      const [open, setOpen] = createSignal(true);
      const selected: Date[] = [];
      const { dispose } = await mount(() => (
        <DatePicker
          visible={open}
          title="Pick a date"
          value={new Date(2026, 0, 15)}
          onChange={(date) => selected.push(date)}
          onRequestClose={() => setOpen(false)}
        />
      ));
      const pointer = createScenePointer(lng.rootNode);
      restore = () => {
        pointer.dispose();
        dispose();
      };
      await flush();
      await flush();
      v.expect(texts(renderer.rootNode).join('|')).toContain('January 2026');

      const day = dayCell(20);
      tap(pointer, day);
      await flush();
      v.expect(lng.activeElement()).toBe(day);
      v.expect(day.ariaSelected).toBe(true);
      v.expect(dayCell(15).ariaSelected).toBe(false);
      v.expect(selected).toEqual([]);

      tap(pointer, button('Done'));
      await flush();
      v.expect(selected).toHaveLength(1);
      v.expect([
        selected[0]!.getFullYear(),
        selected[0]!.getMonth(),
        selected[0]!.getDate(),
      ]).toEqual([2026, 0, 20]);
      v.expect(open()).toBe(false);
    },
  );

  v.it('a tap on a disabled day does nothing', async () => {
    useSize(SIZES[1]!);
    const { dispose } = await mount(() => (
      <DatePicker
        visible
        title="Pick a date"
        value={new Date(2026, 0, 15)}
        min={new Date(2026, 0, 10)}
      />
    ));
    const pointer = createScenePointer(lng.rootNode);
    restore = () => {
      pointer.dispose();
      dispose();
    };
    await flush();
    await flush();
    const day = dayCell(5);
    v.expect(day.ariaDisabled).toBe(true);
    tap(pointer, day);
    await flush();
    v.expect(day.ariaSelected).toBe(false);
    v.expect(dayCell(15).ariaSelected).toBe(true);
  });

  v.it('navigates months and edits time', async () => {
    const selected: Date[] = [];
    const dispose = renderer.render(() => (
      <DatePicker
        visible
        withTime
        title="Pick a date"
        value={new Date(2026, 0, 15, 10, 30)}
        onChange={(date) => selected.push(date)}
      />
    ));
    restore = dispose;
    await waitForUpdate();

    const enter = (node: lng.ElementNode) =>
      node.onEnter?.call(node, new KeyboardEvent('keydown'), node, node);
    enter(button('Next month'));
    await waitForUpdate();
    v.expect(texts(renderer.rootNode).join('|')).toContain('February 2026');
    // February 2026 has 28 days.
    v.expect(dayCells()).toHaveLength(28);

    enter(button('Add an hour'));
    enter(button('Add 5 minutes'));
    await waitForUpdate();

    enter(button('Done'));
    v.expect(selected[0]!.getHours()).toBe(11);
    v.expect(selected[0]!.getMinutes()).toBe(35);
  });

  v.it(
    'opens and keeps the keyboard alive on a host without Intl',
    async () => {
      // The desktop runtime embeds Hermes without `Intl`: formatDate throws for
      // the locale and again for its own 'en' fallback, which used to abort the
      // panel's render — the picker never opened and every key but Back was
      // dead. The labels fall back to English instead.
      const globalIntl = (globalThis as { Intl?: unknown }).Intl;
      delete (globalThis as { Intl?: unknown }).Intl;
      const selected: Date[] = [];
      try {
        const { target, dispose } = await mount(() => (
          <DatePicker
            visible
            title="Pick a date"
            value={new Date(2026, 0, 15)}
            onChange={(date) => selected.push(date)}
          />
        ));
        restore = dispose;
        await flush();
        await flush();
        // The panel rendered: the month label exists, in the fallback language.
        v.expect(texts(renderer.rootNode).join('|')).toContain('January 2026');
        // Focus opened on the chosen day, not on the bare panel.
        v.expect(focusedText()).toBe('15');

        // The keyboard is alive: arrows move, Enter picks, Done commits.
        await press(target, 'ArrowRight');
        v.expect(focusedText()).toBe('16');
        await press(target, 'Enter', 'ArrowRight');
        v.expect(focusedText()).toBe('17');

        await press(target, 'ArrowDown', 'ArrowDown', 'ArrowDown');
        v.expect(focusedText()).toBe('Done');
        await press(target, 'Enter');
        // Done commits the day Enter chose (16), not the one focus moved to.
        v.expect(selected).toHaveLength(1);
        v.expect(selected[0]!.getDate()).toBe(16);
      } finally {
        (globalThis as { Intl?: unknown }).Intl = globalIntl;
      }
    },
  );

  v.it('navigates and picks a date with the keyboard only', async () => {
    const selected: Date[] = [];
    const { target, dispose } = await mount(() => (
      <DatePicker
        visible
        title="Pick a date"
        value={new Date(2026, 0, 15)}
        onChange={(date) => selected.push(date)}
      />
    ));
    restore = dispose;
    await flush();
    await flush();
    v.expect(focusedText()).toBe('15');

    // Move to the 16th and pick it: navigation must keep working afterwards
    // (the picker stays open; Done commits).
    await press(target, 'ArrowRight');
    v.expect(focusedText()).toBe('16');
    await press(target, 'Enter', 'ArrowRight');
    v.expect(focusedText()).toBe('17');

    // Focus on the grid container itself (its days were not inserted when
    // the dialog took focus): every arrow used to be rejected because the
    // grid is not one of its own children. It now starts from the chosen day.
    const grid = dayCell(1).parent!;
    lng.setActiveElementCore(grid);
    await flush();
    v.expect(lng.activeElement()).toBe(grid);
    await press(target, 'ArrowRight');
    v.expect(focusedText()).toBe('17');
    v.expect(selected).toEqual([]);
  });
});
