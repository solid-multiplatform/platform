// Contract tests: keyed focus capture and restore.
//
// Focus is recorded as a path of keys, outermost first, and restored by
// walking that path against the freshly mounted screen. Data lists resolve
// item keys against their current data, so reordering never moves focus to
// the same index. No test asserts or persists an index.
import * as v from 'vitest';
import { createSignal, For, Show } from 'solid-js';
import {
  activeElement,
  Config,
  ElementNode,
} from '@solid-multiplatform/platform';
import {
  Column,
  Grid,
  Modal,
  Row,
  VirtualColumn,
  VirtualGrid,
  VirtualRow,
  type GridItemProps,
} from '@solid-multiplatform/platform/primitives';
import { List } from '@solid-multiplatform/platform/app';
import { AppShell } from '../src/app/ExitConfirm.jsx';
import { HostScope } from '../src/app/context.js';
import { createMemoryHistory } from '../src/core/history.js';
import { createBackDispatcher } from '../src/sdk/shortcuts.js';
import {
  captureFocusKeys,
  cancelExitConfirmation,
  confirmExitConfirmation,
  createScreenHistory,
  pendingExitConfirmation,
  restoreFocusKeys,
  type ScreenHistory,
} from '../src/primitives/screenHistory.js';
import { flush, mount } from './contract-focus-helpers.js';

interface Card {
  id: string;
}

const card = (id: string): Card => ({ id });

v.afterEach(() => {
  // A failed assertion before dispose() must not leave the shared exit
  // confirmation mounted for the next test.
  cancelExitConfirmation();
});

v.describe('keyed focus restore', () => {
  v.it('captures and restores a nested key path, never an index', async () => {
    const nodes = new Map<string, ElementNode>();
    const first = await mount(() => (
      <Column focusKey="rail">
        <Row focusKey="cards">
          <view
            id="a"
            focusKey="a"
            ref={(n: ElementNode) => nodes.set('a', n)}
          />
          <view
            id="b"
            focusKey="b"
            ref={(n: ElementNode) => nodes.set('b', n)}
          />
        </Row>
      </Column>
    ));
    nodes.get('b')!.setFocus();
    await flush();
    const keys = captureFocusKeys();
    v.expect(keys).toEqual(['rail', 'cards', 'b']);
    first.dispose();

    const reordered = new Map<string, ElementNode>();
    const second = await mount(() => (
      <Column focusKey="rail">
        <Row focusKey="cards">
          <view
            id="b"
            focusKey="b"
            ref={(n: ElementNode) => reordered.set('b', n)}
          />
          <view
            id="a"
            focusKey="a"
            ref={(n: ElementNode) => reordered.set('a', n)}
          />
        </Row>
      </Column>
    ));
    v.expect(restoreFocusKeys(keys!)).toBe(true);
    await flush();
    v.expect(activeElement()?.id).toBe('b');
    v.expect(reordered.get('b')).toBe(activeElement());
    second.dispose();
  });

  v.it('restores a reordered List by itemKey, not by position', async () => {
    const [items, setItems] = createSignal<Card[]>([
      card('a'),
      card('b'),
      card('c'),
    ]);
    const nodes = new Map<string, ElementNode>();
    const first = await mount(() => (
      <List focusKey="cards" each={items()} itemKey={(item: Card) => item.id}>
        {(item: Card) => (
          <view id={item.id} ref={(n: ElementNode) => nodes.set(item.id, n)} />
        )}
      </List>
    ));
    nodes.get('b')!.setFocus();
    await flush();
    const keys = captureFocusKeys();
    v.expect(keys).toEqual(['cards', 'b']);
    first.dispose();

    // The source data is reordered before the screen is rebuilt.
    setItems([card('c'), card('a'), card('b')]);
    const rebuilt = new Map<string, ElementNode>();
    const second = await mount(() => (
      <List focusKey="cards" each={items()} itemKey={(item: Card) => item.id}>
        {(item: Card) => (
          <view
            id={item.id}
            ref={(n: ElementNode) => rebuilt.set(item.id, n)}
          />
        )}
      </List>
    ));
    v.expect(restoreFocusKeys(keys!)).toBe(true);
    await flush();
    v.expect(activeElement()?.id).toBe('b');
    v.expect(rebuilt.get('b')).toBe(activeElement());
    second.dispose();
  });

  v.it('mounts and focuses an off-window virtual item by key', async () => {
    const items = Array.from({ length: 100 }, (_, i) => card('i' + i));
    const first = await mount(() => (
      <VirtualRow
        focusKey="virtual"
        each={items}
        displaySize={3}
        itemKey={(item: Card) => item.id}
      >
        {(item) => <view id={item().id} />}
      </VirtualRow>
    ));
    // Simulate a captured path from the same screen before it was rebuilt.
    v.expect(restoreFocusKeys(['virtual', 'i50'])).toBe(true);
    await flush();
    await flush();
    v.expect(activeElement()?.id).toBe('i50');
    first.dispose();
  });

  v.it(
    'falls back to the declared initial focus when a key is gone',
    async () => {
      let initial!: ElementNode;
      const handle = await mount(() => (
        <Column focusKey="cards">
          <view
            id="initial"
            focusKey="initial"
            autofocus
            ref={(n: ElementNode) => (initial = n)}
          />
          <view id="other" focusKey="other" />
        </Column>
      ));
      await flush();
      v.expect(activeElement()).toBe(initial);
      v.expect(restoreFocusKeys(['cards', 'missing'])).toBe(false);
      v.expect(activeElement()).toBe(initial);
      handle.dispose();
    },
  );

  v.it('captures nothing when no keyed element is focused', async () => {
    let plain!: ElementNode;
    const handle = await mount(() => (
      <view id="plain" ref={(n: ElementNode) => (plain = n)} />
    ));
    plain.setFocus();
    await flush();
    v.expect(captureFocusKeys()).toBeUndefined();
    handle.dispose();
  });

  v.it('Back runs the precedence chain with exactly one consumer', async () => {
    const dispatcher = createBackDispatcher();
    const navigation = v.vi.fn(() => true);
    dispatcher.onBack(navigation);
    const [open, setOpen] = createSignal(true);
    const closed = v.vi.fn();
    const scene = await mount(() => (
      <Modal
        visible={open()}
        label="Back"
        onRequestClose={() => {
          closed();
          setOpen(false);
        }}
      >
        <view width={300} height={100} />
      </Modal>
    ));
    // The modal takes the press: navigation never runs.
    v.expect(dispatcher.handle()).toBe(true);
    v.expect(closed).toHaveBeenCalledTimes(1);
    v.expect(navigation).not.toHaveBeenCalled();
    await flush();
    v.expect(open()).toBe(false);
    // The same press count after it: one traversal, one consumer.
    v.expect(dispatcher.handle()).toBe(true);
    v.expect(closed).toHaveBeenCalledTimes(1);
    v.expect(navigation).toHaveBeenCalledTimes(1);
    scene.dispose();
  });

  v.it(
    'a beforeFocus handler consumes Back while a modal is open',
    async () => {
      const dispatcher = createBackDispatcher();
      const cancelled = v.vi.fn(() => true);
      dispatcher.push(cancelled, { beforeFocus: true });
      const navigation = v.vi.fn(() => true);
      dispatcher.onBack(navigation);
      const [open] = createSignal(true);
      const closed = v.vi.fn();
      const scene = await mount(() => (
        <Modal visible={open()} label="Back" onRequestClose={closed}>
          <view width={300} height={100} />
        </Modal>
      ));
      v.expect(dispatcher.handle()).toBe(true);
      v.expect(cancelled).toHaveBeenCalledTimes(1);
      v.expect(closed).not.toHaveBeenCalled();
      v.expect(navigation).not.toHaveBeenCalled();
      scene.dispose();
    },
  );

  v.it(
    "the shell's exit confirmation takes Back before the root exit",
    async () => {
      const exit = v.vi.fn();
      const dispatcher = createBackDispatcher({ onExit: exit });
      const history = createMemoryHistory('/');
      let screen!: ScreenHistory<Record<string, never>>;
      const Shell = () => {
        screen = createScreenHistory<Record<string, never>>({
          capture: () => ({}),
          restore: () => undefined,
          fallbackPath: '/',
          onBackEmpty: 'confirm-exit',
        });
        return (
          <AppShell>
            <view width={100} height={40} autofocus />
          </AppShell>
        );
      };
      const scene = await mount(() => (
        <HostScope.Provider value={{ history, back: dispatcher, exit }}>
          <Shell />
        </HostScope.Provider>
      ));
      await flush();
      // Back at the root opens the shared Alert, not the exit.
      screen.back();
      await flush();
      v.expect(exit).not.toHaveBeenCalled();
      v.expect(pendingExitConfirmation()).toBeTypeOf('function');
      // Back while it is open is the Alert's own: it cancels and consumes.
      v.expect(dispatcher.handle()).toBe(true);
      await flush();
      v.expect(pendingExitConfirmation()).toBeUndefined();
      v.expect(exit).not.toHaveBeenCalled();
      v.expect(screen.current().path).toBe('/');
      // Open it again and confirm: the exit runs, once.
      screen.back();
      await flush();
      confirmExitConfirmation();
      v.expect(exit).toHaveBeenCalledTimes(1);
      scene.dispose();
    },
  );

  v.it('a traversal remounts the route, never reusing a node', async () => {
    const history = createMemoryHistory('/');
    const nodes: ElementNode[] = [];
    const reasons: string[] = [];
    let screen!: ScreenHistory<Record<string, never>>;
    const Route = () => (
      <view
        width={100}
        height={40}
        autofocus
        ref={(node: ElementNode) => nodes.push(node)}
      />
    );
    const Inner = () => {
      screen = createScreenHistory<Record<string, never>>({
        capture: () => ({}),
        restore: (_entry, context) => {
          reasons.push(context.reason);
        },
        fallbackPath: '/',
      });
      return (
        <Show when={screen.current().path === '/detail'} fallback={<Route />}>
          <Route />
        </Show>
      );
    };
    const scene = await mount(() => (
      <HostScope.Provider value={{ history }}>
        <Inner />
      </HostScope.Provider>
    ));
    v.expect(nodes).toHaveLength(1);
    screen.push('/detail');
    await flush();
    v.expect(nodes).toHaveLength(2);
    screen.back();
    await flush();
    // Every traversal rebuilt the route: three mounts, three distinct nodes.
    v.expect(nodes).toHaveLength(3);
    v.expect(new Set(nodes).size).toBe(3);
    v.expect(reasons).toEqual(['back']);
    scene.dispose();
  });

  v.it('a late restore cannot focus a newer screen', async () => {
    const history = createMemoryHistory('/');
    const nodes = new Map<string, ElementNode>();
    let release!: () => void;
    let screen!: ScreenHistory<Record<string, never>>;
    const Inner = () => {
      screen = createScreenHistory<Record<string, never>>({
        capture: () => ({}),
        restore: () =>
          new Promise<void>((resolve) => {
            release = resolve;
          }),
        fallbackPath: '/',
      });
      return (
        <Show
          when={screen.current().path === '/away'}
          fallback={
            <view
              focusKey="late"
              width={100}
              height={40}
              ref={(node: ElementNode) => nodes.set('home', node)}
            />
          }
        >
          <Column>
            <view
              focusKey="late"
              width={100}
              height={40}
              ref={(node: ElementNode) => nodes.set('away-late', node)}
            />
            <view
              width={100}
              height={40}
              autofocus
              ref={(node: ElementNode) => nodes.set('away-initial', node)}
            />
          </Column>
        </Show>
      );
    };
    const scene = await mount(() => (
      <HostScope.Provider value={{ history }}>
        <Inner />
      </HostScope.Provider>
    ));
    nodes.get('home')!.setFocus();
    await flush();
    v.expect(captureFocusKeys()).toEqual(['late']);
    screen.push('/away');
    await flush();
    // Back starts a restore that is still in flight when the user leaves
    // again; its late resolution must not focus anything.
    screen.back();
    await flush();
    screen.push('/away');
    await flush();
    v.expect(activeElement()).toBe(nodes.get('away-initial'));
    release();
    await flush();
    await flush();
    v.expect(activeElement()).toBe(nodes.get('away-initial'));
    v.expect(screen.current().path).toBe('/away');
    scene.dispose();
  });
});

v.describe('restore lands in place', () => {
  interface WallRefs {
    column?: ElementNode;
    rows: ElementNode[];
    /** `<node>.<prop>` for every transition that started. */
    animated: string[];
  }
  const tens = Array.from({ length: 10 }, (_, i) => i);

  /** A poster wall: 10 rows of 10 cards, keyed rail > r<row> > c<card>. */
  const Wall = (props: { refs: WallRefs }) => (
    <Column
      focusKey="rail"
      autofocus
      ref={(n: ElementNode) => (props.refs.column = n)}
      transition={{ y: { duration: 300 } }}
      onAnimation={{
        animating: (name: string) => props.refs.animated.push(`rail.${name}`),
      }}
    >
      <For each={tens}>
        {(r) => (
          <Row
            focusKey={`r${r}`}
            height={200}
            ref={(n: ElementNode) => (props.refs.rows[r] = n)}
            transition={{ x: { duration: 300 } }}
            onAnimation={{
              animating: (name: string) =>
                props.refs.animated.push(`r${r}.${name}`),
            }}
          >
            <For each={tens}>
              {(c) => (
                <view
                  id={`r${r}c${c}`}
                  focusKey={`c${c}`}
                  width={300}
                  height={200}
                  onEnter={() => {}}
                />
              )}
            </For>
          </Row>
        )}
      </For>
    </Column>
  );

  const animations = Config.animationsEnabled;
  v.afterEach(() => {
    Config.animationsEnabled = animations;
  });

  v.it(
    'a Row/Column path restores selection and scroll where a D-pad walk leaves them, with no transition',
    async () => {
      // The walk: Down to row 8, Right to card 5. Transitions off, so the
      // positions are final at once.
      Config.animationsEnabled = false;
      const walked: WallRefs = { rows: [], animated: [] };
      const walk = await mount(() => <Wall refs={walked} />);
      for (let i = 0; i < 8; i++) {
        walk.target.down('ArrowDown');
        await flush();
      }
      for (let i = 0; i < 5; i++) {
        walk.target.down('ArrowRight');
        await flush();
      }
      v.expect(activeElement()?.id).toBe('r8c5');
      const keys = captureFocusKeys();
      v.expect(keys).toEqual(['rail', 'r8', 'c5']);
      const walkedY = walked.column!.y;
      const walkedX = walked.rows[8]!.x;
      // Both lists scrolled, so landing is more than staying at the top.
      v.expect(walkedY).toBeLessThan(0);
      v.expect(walkedX).toBeLessThan(0);
      walk.dispose();

      // The screen comes back with transitions on: restore must not use them.
      Config.animationsEnabled = true;
      const refs: WallRefs = { rows: [], animated: [] };
      const back = await mount(() => <Wall refs={refs} />);
      v.expect(activeElement()?.id).toBe('r0c0');
      v.expect(restoreFocusKeys(keys!)).toBe(true);
      // In place before focus applies, so before the screen's first frame.
      v.expect(refs.column!.selected).toBe(8);
      v.expect(refs.rows[8]!.selected).toBe(5);
      v.expect(refs.column!.y).toBe(walkedY);
      v.expect(refs.rows[8]!.x).toBe(walkedX);
      await flush();
      v.expect(activeElement()?.id).toBe('r8c5');
      v.expect(refs.column!.y).toBe(walkedY);
      v.expect(refs.rows[8]!.x).toBe(walkedX);
      v.expect(refs.animated).toEqual([]);

      // The first arrows move on from the restored card, and a step that
      // scrolls animates (the row is at its end: Right does not scroll).
      back.target.down('ArrowRight');
      await flush();
      v.expect(activeElement()?.id).toBe('r8c6');
      back.target.down('ArrowUp');
      await flush();
      v.expect(activeElement()?.parent).toBe(refs.rows[7]);
      v.expect(refs.column!.selected).toBe(7);
      v.expect(refs.animated).toEqual(['rail.y']);
      back.dispose();
    },
  );

  v.it('a touch list is revealed at once, not with a glide', async () => {
    const tall = Array.from({ length: 12 }, (_, i) => i);
    let feed!: ElementNode;
    const screen = await mount(() => (
      <view width={800} height={600} clipping>
        <Column
          focusKey="feed"
          scroll="touch"
          autofocus
          ref={(n: ElementNode) => (feed = n)}
        >
          <For each={tall}>
            {(r) => (
              <view
                id={`t${r}`}
                focusKey={`t${r}`}
                width={800}
                height={200}
                onEnter={() => {}}
              />
            )}
          </For>
        </Column>
      </view>
    ));
    v.expect(feed.y).toBe(0);
    v.expect(restoreFocusKeys(['feed', 't8'])).toBe(true);
    const landed = feed.y;
    // Row 8 ends at 8 * 230 + 200 = 2040: the least scroll that shows it.
    v.expect(landed).toBe(-(2040 - 600));
    await new Promise((resolve) => setTimeout(resolve, 250));
    v.expect(activeElement()?.id).toBe('t8');
    v.expect(feed.y).toBe(landed);
    screen.dispose();
  });

  v.it('a restore near the top lands unclamped, as the walk does', async () => {
    Config.animationsEnabled = false;
    const walked: WallRefs = { rows: [], animated: [] };
    const walk = await mount(() => <Wall refs={walked} />);
    for (let i = 0; i < 2; i++) {
      walk.target.down('ArrowDown');
      await flush();
    }
    walk.target.down('ArrowRight');
    await flush();
    const walkedY = walked.column!.y;
    const walkedX = walked.rows[2]!.x;
    walk.dispose();

    const refs: WallRefs = { rows: [], animated: [] };
    const back = await mount(() => <Wall refs={refs} />);
    v.expect(restoreFocusKeys(['rail', 'r2', 'c1'])).toBe(true);
    await flush();
    v.expect(activeElement()?.id).toBe('r2c1');
    v.expect(refs.column!.y).toBe(walkedY);
    v.expect(refs.rows[2]!.x).toBe(walkedX);
    back.dispose();
  });
});

v.describe('restore lands in place: scroll modes and other lists', () => {
  const animations = Config.animationsEnabled;
  v.afterEach(() => {
    Config.animationsEnabled = animations;
  });
  const twelve = Array.from({ length: 12 }, (_, i) => i);

  /** A Column of 12 items of 200 (gap 30) on a 1080 screen. */
  const Feed = (props: {
    scroll?: 'auto' | 'center' | 'always';
    scrollIndex?: number;
  }) => (
    <Column
      id="feed"
      focusKey="feed"
      autofocus
      scroll={props.scroll}
      scrollIndex={props.scrollIndex}
      transition={{ y: { duration: 300 } }}
    >
      <For each={twelve}>
        {(i) => (
          <view
            id={`f${i}`}
            focusKey={`f${i}`}
            width={400}
            height={200}
            onEnter={() => {}}
          />
        )}
      </For>
    </Column>
  );
  const feedNode = () => activeElement()!.parent!;

  // 'edge' is left out: its walk scrolls when the next item is off screen,
  // which a restore before the first frame cannot know; it shows the item.
  for (const [label, props, target] of [
    ['auto, to the last item', {}, 11],
    ['auto, to the one before it', {}, 10],
    ['auto with scrollIndex 2', { scrollIndex: 2 }, 6],
    ['center', { scroll: 'center' as const }, 6],
    ['always', { scroll: 'always' as const }, 7],
  ] as const) {
    v.it(`${label}: the Column lands where the walk left it`, async () => {
      Config.animationsEnabled = false;
      const walk = await mount(() => <Feed {...props} />);
      for (let i = 0; i < target; i++) {
        walk.target.down('ArrowDown');
        await flush();
      }
      v.expect(activeElement()?.id).toBe(`f${target}`);
      const walked = feedNode().y;
      walk.dispose();

      Config.animationsEnabled = true;
      const back = await mount(() => <Feed {...props} />);
      v.expect(restoreFocusKeys(['feed', `f${target}`])).toBe(true);
      await flush();
      v.expect(activeElement()?.id).toBe(`f${target}`);
      v.expect(feedNode().selected).toBe(target);
      v.expect(feedNode().y).toBe(walked);
      back.dispose();
    });
  }

  v.it('a Grid cell keyed by focusKey is restored on screen', async () => {
    const Cell = (p: GridItemProps<number>) => (
      <view
        id={`g${p.index}`}
        focusKey={`g${p.index}`}
        x={p.x}
        y={p.y}
        width={p.width}
        height={p.height}
        onEnter={() => {}}
      />
    );
    let grid!: ElementNode;
    const changes: number[] = [];
    const screen = await mount(() => (
      <Grid
        ref={grid}
        focusKey="grid"
        autofocus
        items={Array.from({ length: 60 }, (_, i) => i)}
        columns={4}
        itemWidth={150}
        itemHeight={300}
        onSelectedChanged={(index) => changes.push(index)}
      >
        {Cell}
      </Grid>
    ));
    changes.length = 0;
    v.expect(restoreFocusKeys(['grid', 'g41'])).toBe(true);
    await flush();
    const cell = activeElement()!;
    v.expect(cell.id).toBe('g41');
    v.expect(grid.selected).toBe(41);
    v.expect(changes).toEqual([41]);
    // Its row is at the top, as Down x10 would have left it.
    v.expect(cell.absY).toBe(0);
    screen.target.down('ArrowRight');
    await flush();
    v.expect(activeElement()?.id).toBe('g42');
    screen.dispose();
  });

  const keyed = Array.from({ length: 40 }, (_, i) => ({ id: `k${i}` }));
  const Keyed = (props: { started: string[] }) => (
    <VirtualColumn
      focusKey="vc"
      each={keyed}
      itemKey={(it) => it.id}
      displaySize={4}
      autofocus
      onAnimation={{ animating: (name: string) => props.started.push(name) }}
    >
      {(item) => (
        <view id={item().id} width={400} height={200} onEnter={() => {}} />
      )}
    </VirtualColumn>
  );

  v.it('a VirtualColumn restore runs no animation', async () => {
    Config.animationsEnabled = true;
    const started: string[] = [];
    const screen = await mount(() => <Keyed started={started} />);
    const animate = ElementNode.prototype.animate;
    const animated: string[] = [];
    ElementNode.prototype.animate = function (
      this: ElementNode,
      ...args: Parameters<typeof animate>
    ) {
      animated.push(String(this.id));
      return animate.apply(this, args);
    };
    try {
      v.expect(restoreFocusKeys(['vc', 'k20'])).toBe(true);
      await flush();
      await flush();
      v.expect(activeElement()?.id).toBe('k20');
      v.expect(animated).toEqual([]);
      v.expect(started).toEqual([]);
    } finally {
      ElementNode.prototype.animate = animate;
      screen.dispose();
    }
  });

  v.it(
    'a VirtualColumn item inside the first window: the cursor follows',
    async () => {
      Config.animationsEnabled = false;
      const screen = await mount(() => <Keyed started={[]} />);
      v.expect(restoreFocusKeys(['vc', 'k2'])).toBe(true);
      await flush();
      await flush();
      v.expect(activeElement()?.id).toBe('k2');
      v.expect(activeElement()?.parent?.cursor).toBe(2);
      screen.target.down('ArrowDown');
      await flush();
      v.expect(activeElement()?.id).toBe('k3');
      v.expect(activeElement()?.parent?.cursor).toBe(3);
      screen.dispose();
    },
  );

  const posters = Array.from({ length: 100 }, (_, i) => ({ id: `p${i}` }));
  const Wall = (props: {
    started: string[];
    grid: (n: ElementNode) => void;
  }) => (
    <VirtualGrid
      ref={props.grid}
      focusKey="wall"
      each={posters}
      itemKey={(it) => it.id}
      columns={5}
      rows={2}
      width={1500}
      autofocus
      onAnimation={{ animating: (name: string) => props.started.push(name) }}
    >
      {(item) => (
        <view
          id={item().id}
          item={item()}
          width={300}
          height={400}
          onEnter={() => {}}
        />
      )}
    </VirtualGrid>
  );

  v.it(
    'a VirtualGrid lands where the walk left it, with no transition',
    async () => {
      Config.animationsEnabled = false;
      let walked!: ElementNode;
      const walk = await mount(() => (
        <Wall started={[]} grid={(n) => (walked = n)} />
      ));
      for (const key of [
        ...Array(8).fill('ArrowDown'),
        'ArrowRight',
        'ArrowRight',
      ]) {
        walk.target.down(key);
        await flush();
      }
      v.expect(activeElement()?.id).toBe('p42');
      const walkedY = walked.y;
      v.expect(walkedY).toBeLessThan(0);
      v.expect(activeElement()!.absY).toBe(0);
      walk.dispose();

      Config.animationsEnabled = true;
      const started: string[] = [];
      let grid!: ElementNode;
      const back = await mount(() => (
        <Wall started={started} grid={(n) => (grid = n)} />
      ));
      v.expect(restoreFocusKeys(['wall', 'p42'])).toBe(true);
      await flush();
      await flush();
      v.expect(activeElement()?.id).toBe('p42');
      v.expect(grid.cursor).toBe(42);
      v.expect(grid.y).toBe(walkedY);
      v.expect(activeElement()!.absY).toBe(0);
      v.expect(started).toEqual([]);
      back.target.down('ArrowRight');
      await flush();
      v.expect(activeElement()?.id).toBe('p43');
      back.target.down('ArrowDown');
      await flush();
      v.expect(activeElement()?.id).toBe('p48');
      back.dispose();
    },
  );
});
