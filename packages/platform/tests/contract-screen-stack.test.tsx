// Contract tests: ScreenStack over screen history (motion-core-12).
//
// A push and a pop are the platform's, each the other's mirror; the screen
// that leaves keeps its timing apart from the one that arrives, is drawn on
// the right side of it, is out of focus and input at once and is unmounted
// when the motion ends. At most two screens are ever mounted.
import * as v from 'vitest';
import { createSignal, onCleanup, onMount, type JSX } from 'solid-js';
import {
  activeElement,
  Config,
  ElementNode,
  withoutTransitions,
} from '@solid-multiplatform/platform';
import {
  Column,
  createScreenHistory,
  ErrorBoundary,
  HostScope,
  Modal,
  Row,
  Screen,
  ScreenStack,
  type ScreenEntry,
  type ScreenHistory,
  type ScreenHistoryOptions,
  type ScreenStackProps,
} from '@solid-multiplatform/platform/app';
import { createMemoryHistory } from '../src/core/history.js';
import {
  motion,
  MOTION_FAMILIES,
  resetMotion,
  setMotion,
} from '../src/core/motion/tokens.js';
import {
  setCapabilities,
  type PlatformTarget,
} from '../src/sdk/capabilities.js';
import { setupI18n } from '../src/sdk/i18n.js';
import { sceneSemantics } from '../src/sdk/semantics.js';
import { useTheme } from '../src/sdk/theme.js';
import { viewport } from '../src/sdk/viewport.js';
import { flush, mountTestApp } from './contract-focus-helpers.js';
import { setSystemReducedMotion } from './fake-preferences.js';

const W = 1920;

/** Where the backend has a node now: the element reads its targets. */
const live = (node: ElementNode) =>
  node.lng as unknown as { alpha: number; translateX: number };

/** The post-mutation pass: layout, focus, then the runs start. */
const afterLayout = async () => {
  for (let i = 0; i < 4; i++) await Promise.resolve();
};
const frames = async (count: number) => {
  for (let i = 0; i < count; i++)
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => resolve()),
    );
};

interface Mounted {
  history: ScreenHistory<string>;
  host: ReturnType<typeof createMemoryHistory>;
  /** The mounted screens, bottom to top, by path. */
  screens(): string[];
  /** The stack's layer of the newest screen at `path`. */
  layer(path: string): ElementNode;
  /** The black over a screen, while there is one. */
  dim(path: string): ElementNode | undefined;
  /** How many times each path's screen was built, and unmounted. */
  built: Record<string, number>;
  gone: Record<string, number>;
  stack: ElementNode;
  app: Awaited<ReturnType<typeof mountTestApp>>;
}

const mounts: Mounted[] = [];

async function mountStack(
  options: {
    screen?: (entry: ScreenEntry<string>) => JSX.Element;
    motion?: ScreenStackProps<string>['motion'];
    restore?: ScreenHistoryOptions<string>['restore'];
    boundary?: (error: unknown) => JSX.Element;
    /** Only the first screen asks for focus itself. */
    passive?: boolean;
  } = {},
): Promise<Mounted> {
  const host = createMemoryHistory('/a');
  const layers = new Map<string, ElementNode>();
  const built: Record<string, number> = {};
  const gone: Record<string, number> = {};
  let history!: ScreenHistory<string>;
  let holder!: ElementNode;
  const screen = (entry: ScreenEntry<string>) => {
    const path = entry.path;
    built[path] = (built[path] ?? 0) + 1;
    onCleanup(() => (gone[path] = (gone[path] ?? 0) + 1));
    return (
      <view
        id={path}
        width={W}
        height={1080}
        color={0x203040ff}
        autofocus={!options.passive || path === '/a'}
        onCreate={(node: ElementNode) => {
          layers.set(path, node.parent!);
          node.parent!.id = `layer:${path}`;
        }}
      >
        {options.screen?.(entry)}
      </view>
    );
  };
  function App() {
    history = createScreenHistory<string>({
      capture: () => 'snapshot',
      restore: options.restore ?? (() => undefined),
      fallbackPath: '/fallback',
    });
    onCleanup(history.dispose);
    return (
      <view ref={holder} width={W} height={1080}>
        <ErrorBoundary
          fallback={(error) => {
            if (options.boundary) return options.boundary(error);
            throw error;
          }}
        >
          <ScreenStack history={history} motion={options.motion}>
            {screen}
          </ScreenStack>
        </ErrorBoundary>
      </view>
    );
  }
  const app = await mountTestApp(() => (
    <HostScope.Provider value={{ history: host }}>
      <App />
    </HostScope.Provider>
  ));
  await flush();
  const stack = holder.children[0] as ElementNode;
  const mounted: Mounted = {
    history,
    host,
    screens: () => {
      const layers = stack.children.map((c) => c.id as string);
      // The backend draws them in the same order. What was unmounted in this
      // task is still there until its microtask, before any frame.
      const drawn = [
        ...(stack.lng as unknown as { div: HTMLElement }).div.children,
      ].map((div) => (div as unknown as { element: ElementNode }).element);
      v.expect(
        drawn.filter((n) => stack.children.includes(n)).map((n) => n.id),
      ).toEqual(layers);
      const paths = layers.map((id) => id.slice('layer:'.length));
      return paths;
    },
    layer: (path) => layers.get(path)!,
    // After the screen; a placeholder text while there is none.
    dim: (path) => {
      const child = layers.get(path)!.children[1];
      return child instanceof ElementNode ? child : undefined;
    },
    built,
    gone,
    stack,
    app,
  };
  mounts.push(mounted);
  return mounted;
}

/** Every animate() since the last clear, as [layer or dim, props, spec]. */
let animate: v.MockInstance<ElementNode['animate']>;
const played = () =>
  animate.mock.calls.map(([props, spec], i) => {
    const node = animate.mock.contexts[i] as ElementNode;
    const name = (node.id ?? `dim:${node.parent!.id}`) as string;
    return [name, props, spec];
  });
/** Waits for the change under way to end: one screen left, at rest. */
const settled = (stack: Mounted) =>
  v.vi.waitFor(() => v.expect(stack.screens()).toHaveLength(1), 3000);

v.beforeEach(() => {
  animate = v.vi.spyOn(ElementNode.prototype, 'animate');
});
v.afterEach(() => {
  for (const mounted of mounts.splice(0)) mounted.app.dispose();
  v.vi.restoreAllMocks();
  resetMotion();
  setCapabilities('web');
  setupI18n({ locale: 'en' });
  Config.animationsEnabled = true;
  setSystemReducedMotion(false);
});

v.describe('the platform motion of a push and a pop', () => {
  v.it('ios: the pushed screen slides over, the pop slides back', async () => {
    setCapabilities('ios');
    const spec = { spring: { duration: 350, bounce: 0 } };
    const s = await mountStack();
    animate.mockClear();

    s.history.push('/b');
    // Before any frame: the new screen waits off the window, on top.
    v.expect(s.screens()).toEqual(['/a', '/b']);
    v.expect(live(s.layer('/b')).translateX).toBe(W);
    v.expect(live(s.layer('/b')).alpha).toBe(1);
    await afterLayout();
    v.expect(played()).toEqual([
      ['layer:/b', { translateX: 0 }, spec],
      ['layer:/a', { translateX: -0.3 * W }, spec],
      ['dim:layer:/a', { alpha: 0.1 }, spec],
    ]);
    v.expect(live(s.dim('/a')!).alpha).toBe(0);
    v.expect(s.dim('/b')).toBeUndefined();
    await settled(s);
    v.expect(s.screens()).toEqual(['/b']);
    v.expect(live(s.layer('/b')).translateX).toBe(0);
    v.expect(s.gone['/a']).toBe(1);

    animate.mockClear();
    s.history.back();
    // The screen that leaves stays on top; the one below comes back.
    v.expect(s.screens()).toEqual(['/a', '/b']);
    v.expect(live(s.layer('/a')).translateX).toBe(-0.3 * W);
    v.expect(live(s.dim('/a')!).alpha).toBeCloseTo(0.1, 5);
    await afterLayout();
    v.expect(played()).toEqual([
      ['layer:/a', { translateX: 0 }, spec],
      ['dim:layer:/a', { alpha: 0 }, spec],
      ['layer:/b', { translateX: W }, spec],
    ]);
    await settled(s);
    v.expect(s.screens()).toEqual(['/a']);
    v.expect(live(s.layer('/a')).translateX).toBe(0);
    // The black goes with the change: nothing lies over a screen at rest.
    v.expect(s.dim('/a')).toBeUndefined();
  });

  v.it('android: activity open and close, alpha on its own', async () => {
    setCapabilities('android');
    const slide = { duration: 450, easing: 'cubic-bezier(0.2, 0, 0, 1)' };
    const s = await mountStack();
    animate.mockClear();

    s.history.push('/b');
    v.expect(s.screens()).toEqual(['/a', '/b']);
    v.expect(live(s.layer('/b')).translateX).toBe(96);
    v.expect(live(s.layer('/b')).alpha).toBe(0);
    // The strip the 96 units uncover shows the theme's background.
    v.expect(s.stack.color).toBe(useTheme().colors.background);
    await afterLayout();
    v.expect(played()).toEqual([
      ['layer:/b', { alpha: 1 }, { duration: 83, easing: 'linear', delay: 50 }],
      ['layer:/b', { translateX: 0 }, slide],
      ['layer:/a', { translateX: -96 }, slide],
    ]);
    await settled(s);
    v.expect(s.screens()).toEqual(['/b']);
    v.expect(live(s.layer('/b'))).toMatchObject({ alpha: 1, translateX: 0 });
    v.expect(s.stack.color).toBe(0);

    animate.mockClear();
    s.history.back();
    v.expect(s.screens()).toEqual(['/a', '/b']);
    v.expect(live(s.layer('/a'))).toMatchObject({ alpha: 1, translateX: -96 });
    await afterLayout();
    v.expect(played()).toEqual([
      ['layer:/a', { translateX: 0 }, slide],
      ['layer:/b', { alpha: 0 }, { duration: 83, easing: 'linear', delay: 35 }],
      ['layer:/b', { translateX: 96 }, slide],
    ]);
    await settled(s);
    v.expect(s.screens()).toEqual(['/a']);
  });

  v.it.each([
    ['roku', { duration: 200, easing: 'ease-out-cubic' }],
    ['android-tv', { duration: 200, easing: 'ease-out-cubic' }],
    ['desktop', { duration: 200, easing: 'ease-out' }],
  ] satisfies [PlatformTarget, object][])(
    '%s: the arriving screen fades in over the other, both ways',
    async (target, spec) => {
      setCapabilities(target);
      const s = await mountStack();
      for (const [go, order, incoming] of [
        [() => s.history.push('/b'), ['/a', '/b'], '/b'],
        [() => s.history.back(), ['/b', '/a'], '/a'],
        [() => s.history.forward(), ['/a', '/b'], '/b'],
        [() => s.history.replace('/c'), ['/b', '/c'], '/c'],
      ] as [() => void, string[], string][]) {
        animate.mockClear();
        go();
        v.expect(s.screens()).toEqual(order);
        v.expect(live(s.layer(incoming)).alpha).toBe(0);
        await afterLayout();
        // One run of one prop: the leaving screen holds still under it.
        v.expect(played()).toEqual([[`layer:${incoming}`, { alpha: 1 }, spec]]);
        await settled(s);
        v.expect(s.screens()).toEqual([incoming]);
        v.expect(live(s.layer(incoming)).alpha).toBe(1);
      }
    },
  );

  v.it('a replace fades on ios and android', async () => {
    for (const [target, family] of [
      ['ios', 'apple'],
      ['android', 'material'],
    ] as const) {
      setCapabilities(target);
      const s = await mountStack();
      animate.mockClear();
      s.history.replace('/b');
      v.expect(s.screens()).toEqual(['/a', '/b']);
      await afterLayout();
      v.expect(played()).toEqual([
        ['layer:/b', { alpha: 1 }, MOTION_FAMILIES[family].fade],
      ]);
      await settled(s);
    }
  });

  v.it('a right-to-left locale mirrors the slide', async () => {
    setCapabilities('ios');
    setupI18n({ locale: 'ar' });
    const s = await mountStack();
    animate.mockClear();
    s.history.push('/b');
    v.expect(live(s.layer('/b')).translateX).toBe(-W);
    await afterLayout();
    v.expect(played()[1]!.slice(0, 2)).toEqual([
      'layer:/a',
      { translateX: 0.3 * W },
    ]);
  });

  v.it('setMotion and the motion prop replace a kind', async () => {
    const fast = { duration: 40, easing: 'linear' };
    const slide = {
      incoming: { from: { translateX: 10 }, spec: fast },
      outgoing: { to: { alpha: 0 }, spec: fast },
      incomingOnTop: false,
    };
    setMotion({ screen: { push: slide } });
    v.expect(motion().screen.pop).toBe(MOTION_FAMILIES.desktop.screen.pop);
    const s = await mountStack({
      motion: { pop: { ...slide, incomingOnTop: true } },
    });
    animate.mockClear();
    s.history.push('/b');
    v.expect(s.screens()).toEqual(['/b', '/a']);
    await afterLayout();
    v.expect(played()).toEqual([
      ['layer:/b', { translateX: 0 }, fast],
      ['layer:/a', { alpha: 0 }, fast],
    ]);
    await settled(s);
    s.history.back();
    v.expect(s.screens()).toEqual(['/b', '/a']);
    await settled(s);
  });
});

v.describe('focus and input move at once', () => {
  v.it(
    'the leaving screen is out of focus, input and the semantics',
    async () => {
      const clicked = v.vi.fn();
      const s = await mountStack({
        screen: (entry) => (
          <view
            id={`button:${entry.path}`}
            width={300}
            height={100}
            role="button"
            ariaLabel={entry.path}
            onMouseClick={() => (clicked(entry.path), true)}
          />
        ),
      });
      s.history.push('/b');
      await afterLayout();
      v.expect(s.screens()).toEqual(['/a', '/b']);
      v.expect(activeElement()?.id).toBe('/b');
      v.expect(s.layer('/a')._leaving).toBe(true);
      v.expect(s.layer('/b')._leaving).toBe(false);
      v.expect(sceneSemantics(s.stack).map((n) => n.label)).toEqual(['/b']);
      s.app.pointer.click(50, 50);
      v.expect(clicked.mock.calls).toEqual([['/b']]);

      // Back before it has ended: the first screen again, input included,
      // although the other is still drawn over it.
      s.history.back();
      await flush();
      v.expect(s.screens()).toEqual(['/a', '/b']);
      s.app.pointer.click(50, 50);
      v.expect(clicked.mock.calls).toEqual([['/b'], ['/a']]);
      v.expect(sceneSemantics(s.stack).map((n) => n.label)).toEqual(['/a']);
    },
  );

  v.it('a screen that is turned back to gets focus where it was', async () => {
    const s = await mountStack({
      screen: (entry) =>
        entry.path === '/a' && (
          <Row>
            <view id="one" />
            <view id="two" ref={(node: ElementNode) => (second = node)} />
          </Row>
        ),
    });
    var second!: ElementNode;
    second.setFocus();
    await flush();
    v.expect(activeElement()?.id).toBe('two');
    s.history.push('/b');
    await flush();
    v.expect(activeElement()?.id).toBe('/b');
    s.history.back();
    await flush();
    v.expect(activeElement()?.id).toBe('two');
    // There and back before anything was drawn: focus never left.
    s.history.push('/b');
    s.history.back();
    await flush();
    v.expect(activeElement()?.id).toBe('two');
  });

  v.it(
    'restores keyed focus in the arriving screen, not in the leaving one',
    async () => {
      // Both screens have a container with the same key, and on a Back during
      // the push the leaving screen's is the newer.
      const s = await mountStack({
        screen: (entry) => (
          <Column focusKey="list">
            <view id={`x${entry.path}`} focusKey="x" />
            <view id={`y${entry.path}`} focusKey="y" ref={nodes(entry.path)} />
          </Column>
        ),
      });
      s.layer('/a');
      held['/a']!.setFocus();
      await flush();
      s.history.push('/b');
      await flush();
      s.history.back();
      await flush();
      v.expect(s.screens()).toHaveLength(2);
      v.expect(activeElement()?.id).toBe('y/a');
    },
  );

  // A TV moves the lost focus to what is left around the dialog; a pointer
  // host leaves it on the removed element.
  v.it.each(['roku', 'web'] as const)(
    'a dialog left open goes with its screen (%s)',
    async (target) => {
      setCapabilities(target);
      // Open from the start, it has no focus to give back when it closes.
      const s = await mountStack({
        passive: true,
        screen: (entry) => (
          <Modal visible={entry.path === '/a'} label="Leave?">
            <view id="dialog" width={300} height={100} />
          </Modal>
        ),
      });
      await flush();
      v.expect(activeElement()?.id).toBe('dialog');
      s.history.push('/b');
      await flush();
      v.expect(s.screens()).toEqual(['/a', '/b']);
      v.expect(activeElement()?.id).toBe('/b');
      // And focus stays there when the leaving screen is unmounted.
      await settled(s);
      await flush();
      v.expect(activeElement()?.id).toBe('/b');
    },
  );

  v.it(
    'a menu that closes after it navigated gives focus to the new screen',
    async () => {
      const [open, setOpen] = createSignal(false);
      const s = await mountStack({
        passive: true,
        screen: (entry) =>
          entry.path === '/a' && (
            <Modal visible={open()} label="Menu">
              <view id="item" width={300} height={100} />
            </Modal>
          ),
      });
      setOpen(true);
      await flush();
      v.expect(activeElement()?.id).toBe('item');
      // Menu's order: the item's action, then onRequestClose.
      s.history.push('/b');
      setOpen(false);
      await flush();
      v.expect(activeElement()?.id).toBe('/b');
    },
  );

  v.it.each(
    (['roku', 'web'] as const).flatMap((target) =>
      (['a button', 'a dialog', 'a menu'] as const).map(
        (opener) => [target, opener] as const,
      ),
    ),
  )(
    '%s: a push from %s gives focus to what the new screen asks for',
    async (target, opener) => {
      setCapabilities(target);
      const [open, setOpen] = createSignal(false);
      const s = await mountStack({
        passive: true,
        screen: (entry) =>
          entry.path === '/a' ? (
            <Modal visible={open()} label="Menu">
              <view id="item" width={300} height={100} />
            </Modal>
          ) : (
            <>
              <view id="first" width={300} height={100} />
              <Row>
                <view id="other" width={300} height={100} />
                <view id="asks" width={300} height={100} autofocus />
              </Row>
            </>
          ),
      });
      if (opener !== 'a button') setOpen(true);
      await flush();
      v.expect(activeElement()?.id).toBe(opener === 'a button' ? '/a' : 'item');
      s.history.push('/b');
      if (opener === 'a menu') setOpen(false);
      await flush();
      await flush();
      v.expect(activeElement()?.id).toBe('asks');
      await settled(s);
      await flush();
      v.expect(activeElement()?.id).toBe('asks');
    },
  );

  v.it('focus given to the leaving screen ends in the new one', async () => {
    const s = await mountStack({ passive: true });
    const a = activeElement()!;
    v.expect(a.id).toBe('/a');
    s.history.push('/b');
    await flush();
    a.setFocus();
    await flush();
    v.expect(activeElement()?.id).toBe('/b');
    await settled(s);
    await flush();
    v.expect(activeElement()?.id).toBe('/b');
  });

  v.it('leaves focus outside the stack where it is', async () => {
    const s = await mountStack({ passive: true });
    const tab = new ElementNode('node');
    tab.id = 'tab';
    s.stack.parent!.insertChild(tab);
    tab.setFocus();
    await flush();
    s.history.push('/b');
    await settled(s);
    await flush();
    v.expect(activeElement()?.id).toBe('tab');
    // Moving into the stack goes to the screen, not to the stack's view.
    s.stack.setFocus();
    await flush();
    v.expect(activeElement()?.id).toBe('/b');
  });
});

v.describe('changes during a change', () => {
  v.it('Back during a push turns the same two screens round', async () => {
    setMotion({
      screen: {
        push: {
          incoming: {
            from: { translateX: '100%' },
            spec: { duration: 1000, easing: 'linear' },
          },
          outgoing: {
            to: { translateX: '-30%', dim: 0.1 },
            spec: { duration: 1000, easing: 'linear' },
          },
          incomingOnTop: true,
        },
      },
    });
    const s = await mountStack();
    s.history.push('/b');
    const [a, b] = [s.layer('/a'), s.layer('/b')];
    await v.vi.waitFor(() =>
      v.expect(live(b).translateX).toBeLessThan(0.95 * W),
    );
    const at = live(b).translateX;
    animate.mockClear();
    s.history.back();
    v.expect(s.screens()).toEqual(['/a', '/b']);
    v.expect(s.stack.children).toEqual([a, b]);
    await afterLayout();
    // Where they were, back the way they came, on the pop's timing.
    const fade = motion().screen.pop.incoming.spec;
    v.expect(played()).toEqual([
      ['layer:/a', { translateX: 0 }, fade],
      ['dim:layer:/a', { alpha: 0 }, fade],
      ['layer:/b', { translateX: W }, fade],
    ]);
    // Taken over with its speed: it goes on a moment before it turns.
    v.expect(live(b).translateX).toBeLessThanOrEqual(at);
    await frames(1);
    v.expect(live(b).translateX).toBeLessThan(W);
    await settled(s);
    v.expect(s.screens()).toEqual(['/a']);
    v.expect(live(a).translateX).toBe(0);
    v.expect(s.dim('/a')).toBeUndefined();
    v.expect(s.built).toEqual({ '/a': 1, '/b': 1 });
  });

  v.it('tv: Back during a push fades the new screen out again', async () => {
    setCapabilities('roku');
    const s = await mountStack();
    s.history.push('/b');
    await afterLayout();
    await frames(2);
    animate.mockClear();
    s.history.back();
    await afterLayout();
    v.expect(played()).toEqual([
      ['layer:/b', { alpha: 0 }, motion().screen.pop.outgoing.spec],
    ]);
    // Forward again, before that ends.
    s.history.forward();
    v.expect(s.screens()).toEqual(['/a', '/b']);
    await settled(s);
    v.expect(s.screens()).toEqual(['/b']);
    v.expect(live(s.layer('/b')).alpha).toBe(1);
    v.expect(s.built).toEqual({ '/a': 1, '/b': 1 });
  });

  v.it('a third screen unmounts the older of the two at once', async () => {
    setCapabilities('ios');
    const s = await mountStack();
    s.history.push('/b');
    await afterLayout();
    await frames(2);
    v.expect(s.screens()).toEqual(['/a', '/b']);
    s.history.push('/c');
    v.expect(s.screens()).toEqual(['/b', '/c']);
    v.expect(s.gone).toEqual({ '/a': 1 });
    // The window shows where '/a' was: not through, but the background.
    v.expect(s.stack.color).toBe(useTheme().colors.background);
    // Two Backs: '/c' leaves, then '/b' does; never three.
    await afterLayout();
    await frames(2);
    s.history.back();
    v.expect(s.screens()).toEqual(['/b', '/c']);
    await afterLayout();
    s.history.back();
    v.expect(s.screens()).toEqual(['/a', '/b']);
    await settled(s);
    v.expect(s.screens()).toEqual(['/a']);
    v.expect(live(s.layer('/a'))).toMatchObject({ alpha: 1, translateX: 0 });
    v.expect(s.stack.color).toBe(0);
  });

  v.it('changes in one task: only the last screen is shown', async () => {
    setCapabilities('ios');
    const s = await mountStack();
    animate.mockClear();
    s.history.push('/b');
    s.history.push('/c');
    v.expect(s.screens()).toEqual(['/a', '/c']);
    await afterLayout();
    v.expect(played().map(([name]) => name)).toEqual([
      'layer:/c',
      'layer:/a',
      'dim:layer:/a',
    ]);
    await settled(s);
    // There and back again: nothing was seen, so nothing moves.
    animate.mockClear();
    s.history.push('/d');
    s.history.back();
    v.expect(s.screens()).toEqual(['/c']);
    await afterLayout();
    v.expect(animate).not.toHaveBeenCalled();
    v.expect(s.layer('/c')._leaving).toBe(false);
    v.expect(s.built['/c']).toBe(1);
  });

  v.it('a screen that redirects as it mounts comes with the push', async () => {
    setCapabilities('ios');
    const s = await mountStack({
      screen: (entry) => {
        onMount(() => {
          if (entry.path === '/private') s.history.replace('/login');
        });
        return undefined;
      },
    });
    animate.mockClear();
    s.history.push('/private');
    v.expect(s.screens()).toEqual(['/a', '/login']);
    v.expect(s.host.read().path).toBe('/login');
    v.expect(live(s.layer('/login')).translateX).toBe(W);
    await afterLayout();
    // One change to the user, a push; Back plays its reverse.
    v.expect(played().map(([name, props]) => [name, props])).toEqual([
      ['layer:/login', { translateX: 0 }],
      ['layer:/a', { translateX: -0.3 * W }],
      ['dim:layer:/a', { alpha: 0.1 }],
    ]);
    await settled(s);
    // A replace of a screen that was seen is a replace.
    s.history.push('/b');
    await afterLayout();
    s.history.replace('/c');
    v.expect(live(s.layer('/c'))).toMatchObject({ alpha: 0, translateX: 0 });
    await settled(s);
    s.history.back();
    await settled(s);
    v.expect(s.screens()).toEqual(['/login']);
    s.history.back();
    v.expect(s.host.read().path).toBe('/a');
    await settled(s);
    v.expect(s.screens()).toEqual(['/a']);
  });

  v.it(
    'a screen that throws reaches the error boundary around the stack',
    async () => {
      const caught: unknown[] = [];
      const s = await mountStack({
        boundary: (error) => (caught.push(error), (<view id="failed" />)),
        screen: (entry) => {
          if (entry.path === '/bad') throw new Error('bad screen');
          return undefined;
        },
      });
      s.history.push('/b');
      await afterLayout();
      const holder = s.stack.parent!;
      s.history.push('/bad');
      v.expect(caught).toHaveLength(1);
      v.expect(holder.children.map((c) => c.id)).toEqual(['failed']);
      v.expect(s.gone).toEqual({ '/a': 1, '/b': 1, '/bad': 1 });
      s.history.push('/c');
      await flush();
      v.expect(holder.children.map((c) => c.id)).toEqual(['failed']);
    },
  );

  v.it.each(['now', 'later'])(
    "a restore that reports 'gone' %s is a replace",
    async (when) => {
      setCapabilities('ios');
      const s = await mountStack({
        restore: () =>
          when === 'now'
            ? 'gone'
            : Promise.resolve().then(() => 'gone' as const),
      });
      s.history.push('/b');
      await settled(s);
      animate.mockClear();
      s.history.back();
      await flush();
      const path = s.history.current().path;
      v.expect(path).toBe('/fallback');
      v.expect(s.screens().at(-1)).toBe('/fallback');
      v.expect(s.screens()).toHaveLength(2);
      v.expect(played()).toContainEqual([
        'layer:/fallback',
        { alpha: 1 },
        motion().screen.replace.incoming.spec,
      ]);
      await settled(s);
      v.expect(s.screens()).toEqual(['/fallback']);
    },
  );

  v.it.each(['ios', 'android', 'roku'] as const)(
    'any order of changes ends in one focused screen at rest (%s)',
    async (target) => {
      setCapabilities(target);
      // The same sequence each run.
      let seed = 7919;
      const random = (n: number) => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return Math.floor((seed / 2 ** 32) * n);
      };
      let restored = 0;
      const s = await mountStack({
        restore: () => (++restored % 6 === 0 ? 'gone' : Promise.resolve()),
      });
      const { history } = s;
      let next = 0;
      const changes = [
        () => history.push(`/${++next}`),
        () => history.push(`/${++next}`),
        () => history.canGoBack() && history.back(),
        () => history.canGoBack() && history.back(),
        () => history.forward(),
        () => history.replace(`/${++next}`),
      ];
      const count = (of: Record<string, number>) =>
        Object.values(of).reduce((sum, n) => sum + n, 0);
      for (let i = 0; i < 40; i++) {
        changes[random(changes.length)]!();
        const at = `change ${i}, at ${history.current().path}`;
        v.expect(s.screens().length, at).toBeLessThanOrEqual(2);
        v.expect(count(s.built) - count(s.gone), at).toBe(s.screens().length);
        // Some follow in the same task, some within the motion.
        if (random(4) === 0) continue;
        await flush();
        const { path } = history.current();
        v.expect(s.host.read().path, at).toBe(path);
        v.expect(activeElement()?.id, at).toBe(path);
        v.expect(s.layer(path)._leaving, at).toBe(false);
        await frames(random(5));
      }
      await settled(s);
      await flush();
      const { path } = history.current();
      v.expect(s.screens()).toEqual([path]);
      v.expect(live(s.layer(path))).toMatchObject({ alpha: 1, translateX: 0 });
      v.expect(s.dim(path)).toBeUndefined();
      v.expect(s.stack.color).toBe(0);
      v.expect(activeElement()?.id).toBe(path);
    },
  );
});

v.describe('changes without motion', () => {
  const swaps = async (s: Mounted, go: () => void, path: string) => {
    animate.mockClear();
    go();
    v.expect(s.screens()).toEqual([path]);
    await flush();
    v.expect(animate).not.toHaveBeenCalled();
    v.expect(live(s.layer(path))).toMatchObject({ alpha: 1, translateX: 0 });
    v.expect(activeElement()?.id).toBe(path);
    v.expect(s.stack.color).toBe(0);
  };

  v.it(
    'reset, motion={false}, animations off and withoutTransitions',
    async () => {
      setCapabilities('ios');
      const s = await mountStack();
      await swaps(s, () => s.history.reset('/b'), '/b');
      await swaps(
        s,
        () => withoutTransitions(() => s.history.push('/c')),
        '/c',
      );
      Config.animationsEnabled = false;
      await swaps(s, () => s.history.push('/d'), '/d');
      Config.animationsEnabled = true;
      const still = await mountStack({ motion: false });
      await swaps(still, () => still.history.push('/b'), '/b');
      await swaps(still, () => still.history.back(), '/a');
    },
  );

  v.it('a reset during a change leaves one screen', async () => {
    const s = await mountStack();
    s.history.push('/b');
    await afterLayout();
    await frames(1);
    s.history.reset('/c');
    v.expect(s.screens()).toEqual(['/c']);
    await flush();
    v.expect(s.screens()).toEqual(['/c']);
  });

  v.it('Reduced Motion crossfades on ios, and lands on android', async () => {
    setCapabilities('ios');
    setSystemReducedMotion(true);
    const s = await mountStack();
    animate.mockClear();
    s.history.push('/b');
    v.expect(s.screens()).toEqual(['/a', '/b']);
    v.expect(live(s.layer('/b'))).toMatchObject({ alpha: 0, translateX: 0 });
    await afterLayout();
    v.expect(played()).toEqual([
      ['layer:/b', { alpha: 1 }, motion().reducedFade],
    ]);
    await settled(s);
    v.expect(live(s.layer('/b')).alpha).toBe(1);

    setCapabilities('android');
    animate.mockClear();
    s.history.push('/c');
    await afterLayout();
    // Before any frame.
    v.expect(s.screens()).toEqual(['/c']);
    v.expect(live(s.layer('/c')).alpha).toBe(1);
    v.expect(animate).not.toHaveBeenCalled();
  });
});

v.it('Screen fills its layer', async () => {
  const s = await mountStack({ screen: () => <Screen id="screen" /> });
  s.history.push('/b');
  await settled(s);
  v.expect(s.layer('/b').width).toBe(viewport().width);
  v.expect(s.layer('/b').height).toBe(viewport().height);
});

/** Refs by path, for the screens of a test. */
const held: Record<string, ElementNode> = {};
const nodes = (path: string) => (node: ElementNode) => (held[path] = node);
