import * as v from 'vitest';
import { createSignal } from 'solid-js';
import * as lng from '@solid-multiplatform/platform';
import {
  Checkbox,
  Column,
  GestureAlternatives,
  ListState,
  RadioGroup,
} from '@solid-multiplatform/platform/primitives';
import { Button } from '@solid-multiplatform/platform/app';
import { hideFocusVisible } from '@solid-multiplatform/platform/focusManager';
import { createScenePointer, type ScenePointer } from '../src/sdk/input.js';
import { flush, mount } from './contract-focus-helpers.js';
import { renderer, waitForUpdate } from './setup.js';

const find = (
  node: unknown,
  predicate: (node: lng.ElementNode) => boolean,
): lng.ElementNode | undefined => {
  if (!lng.isINode(node)) return undefined;
  if (lng.isElementNode(node) && predicate(node)) return node;
  for (const child of node.children) {
    const found = find(child, predicate);
    if (found) return found;
  }
  return undefined;
};

const texts = (node: unknown): string[] => {
  const current = node as { text?: string; children?: readonly unknown[] };
  if (typeof current.text === 'string') return [current.text];
  return (current.children ?? []).flatMap((child) => texts(child));
};

const rowFor = (label: string) =>
  find(
    renderer.rootNode,
    (node) =>
      (node.role === 'checkbox' || node.role === 'radio') &&
      texts(node).includes(label),
  )!;

/** A finger down and up on the middle of `node`, as a host reports a tap. */
const tap = (pointer: ScenePointer, node: lng.ElementNode) => {
  const point = {
    x: (node.absX || 0) + node.width / 2,
    y: (node.absY || 0) + node.height / 2,
  };
  pointer.down(1, point);
  pointer.up(1, point);
};

// An empty box has to read as empty on any surface a form sits on: it is
// the theme's border colour, where it was the raised surface (the colour of
// a dialog's own panel).
v.describe('the box colours come from the theme', () => {
  const probe: lng.Theme = {
    ...lng.darkTheme,
    colors: {
      ...lng.darkTheme.colors,
      surface: 0x010101ff,
      surfaceRaised: 0x020202ff,
      primary: 0x050505ff,
      border: 0x070707ff,
    },
  };
  /** The drawn box or dot: the row's first child. */
  const boxOf = (label: string) =>
    rowFor(label).children.find((child) =>
      lng.isElementNode(child),
    ) as lng.ElementNode;

  v.it(
    'empty is the border colour, disabled the surface, set the primary',
    async () => {
      const id = Math.random();
      const dispose = renderer.render(() => (
        <lng.ThemeProvider theme={probe}>
          <view width={400} height={600}>
            <Checkbox label={`Empty-${id}`} checked={false} />
            <Checkbox label={`Off-${id}`} checked={false} disabled y={60} />
            <Checkbox label={`Set-${id}`} checked y={120} />
            <RadioGroup
              y={180}
              value="b"
              options={[
                { value: 'a', label: `A-${id}` },
                { value: 'b', label: `B-${id}` },
                { value: 'c', label: `C-${id}`, disabled: true },
              ]}
            />
          </view>
        </lng.ThemeProvider>
      ));
      await waitForUpdate();
      const c = probe.colors;
      v.expect(boxOf(`Empty-${id}`).color).toBe(c.border);
      v.expect(boxOf(`Off-${id}`).color).toBe(c.surface);
      v.expect(boxOf(`Set-${id}`).color).toBe(c.primary);
      v.expect(boxOf(`A-${id}`).color).toBe(c.border);
      v.expect(boxOf(`B-${id}`).color).toBe(c.primary);
      v.expect(boxOf(`C-${id}`).color).toBe(c.surface);
      dispose();
    },
  );
});

v.describe('Checkbox', () => {
  v.it('toggles through Enter and a tap', async () => {
    const label = `Wi-Fi-${Math.random()}`;
    const [checked, setChecked] = createSignal(false);
    const changes: boolean[] = [];
    let app!: lng.ElementNode;
    const { target, dispose } = await mount(() => (
      <view ref={app} width={400} height={300}>
        <Checkbox
          label={label}
          checked={checked}
          onChange={(next) => {
            changes.push(next);
            setChecked(next);
          }}
        />
      </view>
    ));
    const pointer = createScenePointer(app);
    try {
      // By label: the shared root can still hold another file's rows.
      const row = rowFor(label);
      tap(pointer, row);
      await flush();
      v.expect(lng.activeElement()).toBe(row);
      v.expect(changes).toEqual([true]);
      v.expect(checked()).toBe(true);
      target.down('Enter');
      target.up('Enter');
      await flush();
      v.expect(changes).toEqual([true, false]);
      v.expect(checked()).toBe(false);
    } finally {
      pointer.dispose();
      dispose();
    }
  });

  v.it(
    'a tap in a Column focuses the box, selects it there and toggles it once',
    async () => {
      const id = Math.random();
      const [checked, setChecked] = createSignal(false);
      const changes: boolean[] = [];
      let app!: lng.ElementNode;
      let column!: lng.ElementNode;
      const { target, dispose } = await mount(() => (
        <view ref={app} width={400} height={400}>
          <Column ref={column} autofocus width={300} gap={0}>
            <Checkbox label={`First-${id}`} checked={false} />
            <Checkbox
              label={`Tapped-${id}`}
              checked={checked}
              onChange={(next) => {
                changes.push(next);
                setChecked(next);
              }}
            />
            <Checkbox label={`Last-${id}`} checked={false} />
          </Column>
        </view>
      ));
      const pointer = createScenePointer(app);
      try {
        v.expect(lng.activeElement()).toBe(rowFor(`First-${id}`));
        const row = rowFor(`Tapped-${id}`);
        tap(pointer, row);
        await flush();
        v.expect(lng.activeElement()).toBe(row);
        v.expect(column.selected).toBe(1);
        v.expect(changes).toEqual([true]);
        // The next arrow moves on from the tapped box, not from the first.
        target.down('ArrowDown');
        target.up('ArrowDown');
        await flush();
        v.expect(lng.activeElement()).toBe(rowFor(`Last-${id}`));
        v.expect(changes).toEqual([true]);
      } finally {
        pointer.dispose();
        dispose();
      }
    },
  );

  v.it('ignores activation when disabled', async () => {
    const label = `Locked-${Math.random()}`;
    let changes = 0;
    const dispose = renderer.render(() => (
      <view width={400} height={300}>
        <Checkbox label={label} checked disabled onChange={() => changes++} />
      </view>
    ));
    await waitForUpdate();
    const row = rowFor(label);
    row.onEnter?.call(row, new KeyboardEvent('keydown'));
    v.expect(changes).toBe(0);
    dispose();
  });
});

v.describe('RadioGroup', () => {
  v.it(
    'reports the selected option and reflects controlled value',
    async () => {
      const [value, setValue] = createSignal('b');
      const changes: string[] = [];
      const id = Math.random();
      let app!: lng.ElementNode;
      let group!: lng.ElementNode;
      const { dispose } = await mount(() => (
        <view ref={app} width={400} height={300}>
          <RadioGroup
            value={value}
            options={[
              { value: 'a', label: `Alpha-${id}` },
              { value: 'b', label: `Beta-${id}` },
              { value: 'c', label: `Gamma-${id}`, disabled: true },
            ]}
            onChange={(next) => {
              changes.push(next);
              setValue(next);
            }}
          />
        </view>
      ));
      const pointer = createScenePointer(app);
      try {
        group = rowFor(`Alpha-${id}`).parent!;
        v.expect(group.selected).toBe(1);
        // A tap on an enabled row focuses it and updates the controlled
        // value, once.
        const alpha = rowFor(`Alpha-${id}`);
        tap(pointer, alpha);
        await flush();
        v.expect(lng.activeElement()).toBe(alpha);
        v.expect(group.selected).toBe(0);
        v.expect(changes).toEqual(['a']);
        v.expect(value()).toBe('a');
        // The disabled row does not.
        tap(pointer, rowFor(`Gamma-${id}`));
        await flush();
        v.expect(changes).toEqual(['a']);
        v.expect(lng.activeElement()).toBe(alpha);
      } finally {
        pointer.dispose();
        dispose();
      }
    },
  );
});

v.describe('focus looks are $focus states', () => {
  v.afterEach(() => lng.resetCapabilities());

  const border = (node: lng.ElementNode) =>
    (node.border as { width: number } | undefined)?.width ?? 0;

  v.it(
    'a phone draws no ring after a tap; a key draws it, on Checkbox and Radio',
    async () => {
      lng.setCapabilities('android');
      hideFocusVisible();
      const id = Math.random();
      let app!: lng.ElementNode;
      const { target, dispose } = await mount(() => (
        <view ref={app} width={400} height={400}>
          <Column autofocus width={300} gap={0}>
            <Checkbox label={`Box-${id}`} checked={false} />
            <RadioGroup
              value="a"
              options={[
                { value: 'a', label: `One-${id}` },
                { value: 'b', label: `Two-${id}` },
              ]}
            />
          </Column>
        </view>
      ));
      const pointer = createScenePointer(app);
      try {
        const box = rowFor(`Box-${id}`);
        const radio = rowFor(`Two-${id}`);
        // Programmatic focus (autofocus) on a phone draws nothing either.
        v.expect(lng.activeElement()).toBe(box);
        v.expect(border(box)).toBe(0);
        v.expect(box.color).toBe(0x00000000);
        tap(pointer, radio);
        await flush();
        v.expect(lng.activeElement()).toBe(radio);
        v.expect(border(radio)).toBe(0);
        v.expect(radio.color).toBe(0x00000000);
        target.down('ArrowUp');
        target.up('ArrowUp');
        await flush();
        v.expect(lng.activeElement()).toBe(rowFor(`One-${id}`));
        v.expect(border(rowFor(`One-${id}`))).toBeGreaterThan(0);
        v.expect(border(radio)).toBe(0);
      } finally {
        pointer.dispose();
        dispose();
      }
    },
  );
});

// A tap presses Enter on the focus path. The control handles it: Enter must
// not go on to a container's own Enter (a card that opens, a form that
// submits), or one tap would do two things.
v.describe('a control takes the Enter it handles', () => {
  v.it(
    'a tap or Enter on a Checkbox or a Radio does not reach an ancestor onEnter',
    async () => {
      const id = Math.random();
      let outer = 0;
      const changes: string[] = [];
      let app!: lng.ElementNode;
      const { target, dispose } = await mount(() => (
        <view
          ref={app}
          width={400}
          height={400}
          onEnter={() => {
            outer++;
            return true;
          }}
        >
          <Column autofocus width={300} gap={0}>
            <Checkbox
              label={`Box-${id}`}
              checked={false}
              onChange={() => changes.push('box')}
            />
            <RadioGroup
              value="a"
              onChange={(value) => changes.push(value)}
              options={[
                { value: 'a', label: `One-${id}` },
                { value: 'b', label: `Two-${id}` },
              ]}
            />
            <Checkbox label={`Off-${id}`} checked={false} disabled />
          </Column>
        </view>
      ));
      const pointer = createScenePointer(app);
      try {
        tap(pointer, rowFor(`Box-${id}`));
        await flush();
        tap(pointer, rowFor(`Two-${id}`));
        await flush();
        v.expect(changes).toEqual(['box', 'b']);
        v.expect(outer).toBe(0);
        target.down('Enter');
        target.up('Enter');
        await flush();
        v.expect(changes).toEqual(['box', 'b', 'b']);
        v.expect(outer).toBe(0);
        // A disabled box does nothing with its Enter, and keeps it too.
        rowFor(`Off-${id}`).setFocus();
        await flush();
        target.down('Enter');
        target.up('Enter');
        await flush();
        v.expect(changes).toEqual(['box', 'b', 'b']);
        v.expect(outer).toBe(0);
      } finally {
        pointer.dispose();
        dispose();
      }
    },
  );

  v.it(
    'a tap on a Button, a ListState action or a GestureAlternatives button does not reach an ancestor onEnter',
    async () => {
      const id = Math.random();
      let outer = 0;
      const ran: string[] = [];
      let app!: lng.ElementNode;
      const { dispose } = await mount(() => (
        <view
          ref={app}
          width={1280}
          height={720}
          onEnter={() => {
            outer++;
            return true;
          }}
        >
          <Button x={20} y={20} onPress={() => ran.push('button')}>
            {`Go-${id}`}
          </Button>
          <ListState
            x={0}
            y={120}
            width={600}
            height={400}
            status="error"
            actionLabel={`Retry-${id}`}
            onAction={() => ran.push('retry')}
          />
          <GestureAlternatives
            x={700}
            y={20}
            actions={[
              { id: 'next', label: `Next-${id}`, run: () => ran.push('next') },
            ]}
          />
        </view>
      ));
      const pointer = createScenePointer(app);
      try {
        const byLabel = (label: string) =>
          find(
            renderer.rootNode,
            (node) =>
              node !== app &&
              node.onEnter !== undefined &&
              (node.ariaLabel === label || texts(node).includes(label)),
          )!;
        for (const label of [`Go-${id}`, `Retry-${id}`, `Next-${id}`]) {
          tap(pointer, byLabel(label));
          await flush();
        }
        v.expect(ran).toEqual(['button', 'retry', 'next']);
        v.expect(outer).toBe(0);
      } finally {
        pointer.dispose();
        dispose();
      }
    },
  );
});
