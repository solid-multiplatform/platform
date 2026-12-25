import { Route } from '@solidjs/router';
import { ElementNode } from '@solid-multiplatform/platform';
import {
  createScreenHistory,
  HashRouter,
  HostScope,
  Screen,
  ScreenTransition,
  type ScreenHistory,
} from '@solid-multiplatform/platform/app';
import { onCleanup } from 'solid-js';
import { expect, test, vi } from 'vitest';
import { createMemoryHistory } from '../../src/core/history';
import { frameCount, render, settle } from './setup';

// Distinct entrance and exit timings: the exit is the one a leaving screen runs.
const enter = { duration: 500, easing: 'ease-out' };
// The element reads its targets (core-engine-04); the backend, the run.
const live = (node: ElementNode) =>
  node.lng as unknown as { alpha: number; translateY: number };
const exit = { duration: 300, easing: 'ease-in' };

test('screen history traverses the router while outgoing scene motion finishes', async () => {
  const history = createMemoryHistory('/');
  const animate = vi.spyOn(ElementNode.prototype, 'animate');
  let screens!: ScreenHistory<string>;
  let frame!: ElementNode;
  let home!: ElementNode;
  let detail!: ElementNode;
  const homeExited = vi.fn();
  const restore = vi.fn();

  function Routes() {
    screens = createScreenHistory({
      capture: () => 'snapshot',
      restore,
      fallbackPath: '/',
    });
    onCleanup(screens.dispose);
    return (
      <HashRouter>
        <Route
          path="/"
          component={() => (
            <ScreenTransition
              ref={home}
              motion={{ enter, exit }}
              onDestroy={homeExited}
              width={600}
              height={400}
              color={0x3462a3ff}
            />
          )}
        />
        <Route
          path="/detail"
          component={() => (
            <Screen
              onCreate={(node: ElementNode) => {
                // The column, in the keyboard layer, in the transition's root.
                detail = node.parent!.parent!;
              }}
              motion={{ from: { alpha: 0, translateY: 24 }, enter, exit }}
            />
          )}
        />
      </HashRouter>
    );
  }
  const dispose = render(() => (
    <view ref={frame}>
      <HostScope.Provider value={{ history }}>
        <Routes />
      </HostScope.Provider>
    </view>
  ));

  try {
    await vi.waitFor(() => expect(live(home).alpha).toBe(1), { timeout: 3000 });
    const previous = home;
    animate.mockClear();
    screens.push('/detail');
    await vi.waitFor(() => expect(frame.children).toContain(detail));
    expect(screens.current().path).toBe('/detail');
    expect(frame.children).not.toContain(previous);
    expect(previous.destroyed).toBe(false);
    // The leaving screen fades out on its exit timing, the new one slides
    // in on its entrance timing, by its render offset.
    const leaving = animate.mock.contexts.indexOf(previous);
    expect(animate.mock.calls[leaving]).toEqual([{ alpha: 0 }, exit]);
    await vi.waitFor(() => {
      const entering = animate.mock.contexts.indexOf(detail);
      expect(animate.mock.calls[entering]).toEqual([
        { alpha: 1, translateY: 0 },
        enter,
      ]);
    });
    await vi.waitFor(
      () => {
        expect(previous.destroyed).toBe(true);
        expect([live(detail).alpha, live(detail).translateY, detail.y]).toEqual(
          [1, 0, 0],
        );
      },
      { timeout: 3000 },
    );
    expect(homeExited).toHaveBeenCalledTimes(1);

    screens.back();
    await vi.waitFor(() => expect(home).not.toBe(previous));
    expect(screens.current().path).toBe('/');
    expect(restore).toHaveBeenCalledWith(
      expect.objectContaining({ state: 'snapshot' }),
      expect.objectContaining({ reason: 'back' }),
    );
    expect(frame.children).not.toContain(detail);
    await vi.waitFor(
      () => {
        expect(detail.destroyed).toBe(true);
        expect(live(home).alpha).toBe(1);
      },
      { timeout: 3000 },
    );
    await settle();
    const frames = frameCount();
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
    expect(frameCount()).toBe(frames);
  } finally {
    dispose();
    animate.mockRestore();
  }
});
