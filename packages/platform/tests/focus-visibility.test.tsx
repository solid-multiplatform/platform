// Focus visibility policy: focus always exists, but on a pointer-first host
// its ring is drawn only after a keyboard/D-pad interaction, as the web's
// `:focus-visible` behaves. A pointer press focuses without a ring.
import * as v from 'vitest';
import { createSignal } from 'solid-js';
import * as lng from '@solid-multiplatform/platform';
import { Button } from '../src/primitives/Button.jsx';
import { Select } from '../src/primitives/Select.jsx';
import { Grid, LazyRow } from '@solid-multiplatform/platform/primitives';
import {
  focusVisible,
  hideFocusVisible,
  useFocusManager,
} from '@solid-multiplatform/platform/focusManager';
import { createScenePointer } from '../src/sdk/input.js';
import { renderer } from './setup.js';
import { KeyTarget, flush } from './contract-focus-helpers.js';

v.describe('focusVisibility', () => {
  v.afterEach(() => lng.resetCapabilities());

  v.it(
    'auto: a pointer click focuses without a ring; a key turns it on',
    async () => {
      lng.setCapabilities('web');
      hideFocusVisible();
      let app!: lng.ElementNode;
      let first!: lng.ElementNode;
      let second!: lng.ElementNode;
      const key = new KeyTarget();
      const dispose = renderer.render(() => {
        useFocusManager(undefined, key);
        return (
          <view ref={app} width={200} height={100}>
            <view
              ref={first}
              x={0}
              width={100}
              height={100}
              onEnter={() => {}}
              style={{ color: 0x111111ff, $focus: { color: 0xff0000ff } }}
            />
            <view
              ref={second}
              x={100}
              width={100}
              height={100}
              onEnter={() => {}}
              style={{ color: 0x222222ff, $focus: { color: 0xff0000ff } }}
            />
          </view>
        );
      });
      await flush();
      const pointer = createScenePointer(app);
      pointer.down(1, { x: 50, y: 50 });
      pointer.up(1, { x: 50, y: 50 });
      await flush();
      v.expect(lng.activeElement()).toBe(first);
      v.expect(focusVisible()).toBe(false);
      v.expect(first.states.has(lng.Config.focusStateKey)).toBe(false);
      v.expect(first.color).toBe(0x111111ff);

      // A keyboard interaction draws the ring for the focus that is already
      // there, without moving it.
      key.down('ArrowLeft');
      key.up('ArrowLeft');
      await flush();
      v.expect(focusVisible()).toBe(true);
      v.expect(lng.activeElement()).toBe(first);
      v.expect(first.states.has(lng.Config.focusStateKey)).toBe(true);
      v.expect(first.color).toBe(0xff0000ff);

      // A pointer press hides it again and focuses what it clicked.
      pointer.down(1, { x: 150, y: 50 });
      pointer.up(1, { x: 150, y: 50 });
      await flush();
      v.expect(lng.activeElement()).toBe(second);
      v.expect(focusVisible()).toBe(false);
      v.expect(first.states.has(lng.Config.focusStateKey)).toBe(false);
      v.expect(second.states.has(lng.Config.focusStateKey)).toBe(false);
      pointer.dispose();
      dispose();
    },
  );

  v.it(
    'always: a TV target draws focus from launch and after a click',
    async () => {
      lng.setCapabilities('roku');
      let node!: lng.ElementNode;
      const key = new KeyTarget();
      const dispose = renderer.render(() => {
        useFocusManager(undefined, key);
        return (
          <view
            ref={node}
            width={100}
            height={100}
            style={{ color: 0x111111ff, $focus: { color: 0xff0000ff } }}
          />
        );
      });
      await flush();
      node.setFocus();
      await flush();
      v.expect(node.states.has(lng.Config.focusStateKey)).toBe(true);

      // The pointer modality does not hide it: a TV has no pointer.
      hideFocusVisible();
      v.expect(node.states.has(lng.Config.focusStateKey)).toBe(true);
      dispose();
    },
  );

  v.it('never: focus exists but is not drawn', async () => {
    lng.setCapabilities('web', { focusVisibility: 'never' });
    let node!: lng.ElementNode;
    const key = new KeyTarget();
    const dispose = renderer.render(() => {
      useFocusManager(undefined, key);
      return (
        <view
          ref={node}
          width={100}
          height={100}
          style={{ color: 0x111111ff, $focus: { color: 0xff0000ff } }}
        />
      );
    });
    await flush();
    node.setFocus();
    key.down('ArrowRight');
    key.up('ArrowRight');
    await flush();
    v.expect(lng.activeElement()).toBe(node);
    v.expect(node.states.has(lng.Config.focusStateKey)).toBe(false);
    v.expect(node.color).toBe(0x111111ff);
    dispose();
  });

  // The framework's controls draw focus only through `$focus`, so the policy
  // applies to them as it does to an app's own styles.
  const ringWidth = (node: lng.ElementNode) =>
    (node.border as { width: number } | undefined)?.width ?? 0;
  const findNode = (
    node: unknown,
    predicate: (node: lng.ElementNode) => boolean,
  ): lng.ElementNode | undefined => {
    if (!lng.isINode(node)) return undefined;
    if (lng.isElementNode(node) && predicate(node)) return node;
    for (const child of node.children) {
      const found = findNode(child, predicate);
      if (found) return found;
    }
    return undefined;
  };
  const tapOn = (
    pointer: ReturnType<typeof createScenePointer>,
    node: lng.ElementNode,
  ) => {
    const point = {
      x: (node.absX || 0) + node.width / 2,
      y: (node.absY || 0) + node.height / 2,
    };
    pointer.down(1, point);
    pointer.up(1, point);
  };

  v.it(
    'auto (a phone): a tapped Select draws no ring, before or after its menu',
    async () => {
      lng.setCapabilities('android');
      hideFocusVisible();
      const id = `Fruit-${Math.random()}`;
      const [value, setValue] = createSignal('a');
      let app!: lng.ElementNode;
      const key = new KeyTarget();
      const dispose = renderer.render(() => {
        useFocusManager(undefined, key);
        return (
          <view ref={app} width={390} height={844}>
            <Select
              x={20}
              y={100}
              label={id}
              value={value}
              onChange={(next) => setValue(next)}
              options={[
                { value: 'a', label: 'Apple' },
                { value: 'b', label: 'Banana' },
              ]}
            />
          </view>
        );
      });
      const pointer = createScenePointer(lng.rootNode);
      try {
        await flush();
        const trigger = findNode(
          app,
          (node) => node.ariaLabel === id && node.ariaExpanded !== undefined,
        )!;
        tapOn(pointer, trigger);
        await flush();
        await flush();
        v.expect(trigger.ariaExpanded).toBe(true);
        v.expect(ringWidth(trigger)).toBe(0);
        const banana = findNode(
          lng.rootNode,
          (node) => node.role === 'menuitem' && node.ariaLabel === 'Banana',
        )!;
        tapOn(pointer, banana);
        await flush();
        await flush();
        v.expect(value()).toBe('b');
        v.expect(trigger.ariaExpanded).toBe(false);
        // Focus came back to the trigger it was tapped on, without a ring.
        v.expect(lng.activeElement()).toBe(trigger);
        v.expect(ringWidth(trigger)).toBe(0);
        // A hardware key draws it, and moves on from the trigger.
        key.down('ArrowDown');
        key.up('ArrowDown');
        await flush();
        v.expect(ringWidth(trigger)).toBeGreaterThan(0);
      } finally {
        pointer.dispose();
        dispose();
      }
    },
  );

  v.it(
    'always (Roku): key focus on a Select trigger draws the ring',
    async () => {
      lng.setCapabilities('roku');
      const id = `Size-${Math.random()}`;
      let app!: lng.ElementNode;
      const key = new KeyTarget();
      const dispose = renderer.render(() => {
        useFocusManager(undefined, key);
        return (
          <view ref={app} width={1920} height={1080}>
            <Select
              x={20}
              y={100}
              label={id}
              value="s"
              options={[
                { value: 's', label: 'Small' },
                { value: 'l', label: 'Large' },
              ]}
            />
          </view>
        );
      });
      try {
        await flush();
        const trigger = findNode(
          app,
          (node) => node.ariaLabel === id && node.ariaExpanded !== undefined,
        )!;
        v.expect(ringWidth(trigger)).toBe(0);
        trigger.setFocus();
        await flush();
        v.expect(lng.activeElement()).toBe(trigger);
        v.expect(ringWidth(trigger)).toBeGreaterThan(0);
        app.setFocus();
        await flush();
        v.expect(ringWidth(trigger)).toBe(0);
      } finally {
        dispose();
      }
    },
  );

  v.it(
    'a focused Button draws its $focus ring only when focus is visible',
    async () => {
      lng.setCapabilities('desktop');
      hideFocusVisible();
      let button!: lng.ElementNode;
      const key = new KeyTarget();
      const dispose = renderer.render(() => {
        useFocusManager(undefined, key);
        return (
          <Button
            ref={(node) => {
              button = node as lng.ElementNode;
            }}
            onPress={() => {}}
          >
            Play
          </Button>
        );
      });
      await flush();
      button.setFocus();
      await flush();
      v.expect(lng.activeElement()).toBe(button);
      v.expect(button.states.has(lng.Config.focusStateKey)).toBe(false);

      key.down('ArrowDown');
      key.up('ArrowDown');
      await flush();
      v.expect(button.states.has(lng.Config.focusStateKey)).toBe(true);
      dispose();
    },
  );

  // Focus is membership of the focus path; `$focus` is only its drawing.
  // hasFocus() must answer the same whether or not the ring is shown, or the
  // primitives that ask it misbehave on every pointer-first host.
  v.describe('hasFocus with the ring hidden (web)', () => {
    v.it('a pointer-focused Grid cell and its grid have focus', async () => {
      lng.setCapabilities('web');
      hideFocusVisible();
      let app!: lng.ElementNode;
      let grid!: lng.ElementNode;
      const key = new KeyTarget();
      const dispose = renderer.render(() => {
        useFocusManager(undefined, key);
        return (
          <view ref={app} width={800} height={600}>
            <Grid
              ref={grid}
              items={[0, 1, 2, 3, 4, 5]}
              columns={3}
              itemWidth={100}
              itemHeight={100}
            >
              {(p) => (
                <view
                  id={`h${p.index}`}
                  x={p.x}
                  y={p.y}
                  width={p.width}
                  height={p.height}
                  onEnter={() => {}}
                  style={{ $focus: { color: 0xff0000ff } }}
                />
              )}
            </Grid>
          </view>
        );
      });
      await flush();
      const pointer = createScenePointer(app);
      pointer.down(1, { x: 150, y: 150 });
      pointer.up(1, { x: 150, y: 150 });
      await flush();
      const cell = lng.activeElement()!;
      v.expect(cell.id).toBe('h4');
      v.expect(cell.states.has(lng.Config.focusStateKey)).toBe(false);
      v.expect(lng.hasFocus(cell)).toBe(true);
      v.expect(lng.hasFocus(grid)).toBe(true);
      v.expect(lng.hasFocus(grid.children[0] as lng.ElementNode)).toBe(false);
      pointer.dispose();
      dispose();
    });

    v.it(
      'a Grid whose items arrive after autofocus focuses its first item',
      async () => {
        lng.setCapabilities('web');
        hideFocusVisible();
        const [items, setItems] = createSignal<number[]>([]);
        const key = new KeyTarget();
        const dispose = renderer.render(() => {
          useFocusManager(undefined, key);
          return (
            <Grid id="late" autofocus items={items()} columns={3}>
              {(p) => (
                <view
                  id={`late${p.index}`}
                  x={p.x}
                  y={p.y}
                  width={p.width}
                  height={p.height}
                />
              )}
            </Grid>
          );
        });
        await flush();
        v.expect(lng.activeElement()?.id).toBe('late');
        setItems([0, 1, 2]);
        await flush();
        v.expect(lng.activeElement()?.id).toBe('late0');
        dispose();
      },
    );

    v.it(
      'a LazyRow refocuses when its items shrink past the focused one',
      async () => {
        lng.setCapabilities('web');
        hideFocusVisible();
        const [items, setItems] = createSignal(
          Array.from({ length: 10 }, (_, i) => i),
        );
        const nodes = new Map<number, lng.ElementNode>();
        const key = new KeyTarget();
        const dispose = renderer.render(() => {
          useFocusManager(undefined, key);
          return (
            <LazyRow autofocus each={items()} upCount={10} sync>
              {(item) => (
                <view
                  id={`lz${item()}`}
                  ref={(n: lng.ElementNode) => nodes.set(item(), n)}
                  width={100}
                  height={100}
                />
              )}
            </LazyRow>
          );
        });
        await flush();
        nodes.get(7)!.setFocus();
        await flush();
        v.expect(lng.activeElement()?.id).toBe('lz7');
        v.expect(nodes.get(7)!.states.has(lng.Config.focusStateKey)).toBe(
          false,
        );
        setItems([0, 1, 2]);
        await flush();
        await flush();
        v.expect(lng.activeElement()?.id).toBe('lz2');
        dispose();
      },
    );
  });
});
