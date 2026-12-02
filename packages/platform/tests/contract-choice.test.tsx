import * as v from 'vitest';
import { createSignal } from 'solid-js';
import * as lng from '@solid-multiplatform/platform';
import { Checkbox, RadioGroup } from '@solid-multiplatform/platform/primitives';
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
      typeof node.onMouseClick === 'function' && texts(node).includes(label),
  )!;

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

  v.it('empty is the border colour, disabled the surface, set the primary', async () => {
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
  });
});

v.describe('Checkbox', () => {
  v.it('toggles through Enter and pointer activation', async () => {
    const label = `Wi-Fi-${Math.random()}`;
    const [checked, setChecked] = createSignal(false);
    const changes: boolean[] = [];
    const dispose = renderer.render(() => (
      <view width={400} height={300}>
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
    await waitForUpdate();
    // By label: the shared root can still hold another file's rows.
    const row = rowFor(label);
    row.onEnter?.call(row, new KeyboardEvent('keydown'));
    v.expect(changes).toEqual([true]);
    v.expect(checked()).toBe(true);
    row.onMouseClick?.(new MouseEvent('click'), row);
    v.expect(changes).toEqual([true, false]);
    v.expect(checked()).toBe(false);
    dispose();
  });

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
      const dispose = renderer.render(() => (
        <view width={400} height={300}>
          <RadioGroup
            value={value}
            options={[
              { value: 'a', label: 'Alpha' },
              { value: 'b', label: 'Beta' },
              { value: 'c', label: 'Gamma', disabled: true },
            ]}
            onChange={(next) => setValue(next)}
          />
        </view>
      ));
      await waitForUpdate();
      // Selecting an enabled row updates the controlled value.
      const alpha = rowFor('Alpha');
      alpha.onMouseClick?.(new MouseEvent('click'), alpha);
      v.expect(value()).toBe('a');
      // The disabled row does not.
      const gamma = rowFor('Gamma');
      gamma.onMouseClick?.(new MouseEvent('click'), gamma);
      v.expect(value()).toBe('a');
      dispose();
    },
  );
});
