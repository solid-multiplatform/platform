import { Route } from '@solidjs/router';
import type { ElementNode } from '@solid-multiplatform/platform';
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

test('screen history traverses the router while outgoing scene motion finishes', async () => {
  const history = createMemoryHistory('/');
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
              motion={{ duration: 500 }}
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
              motion={{ type: 'slide-up', duration: 500 }}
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
    await vi.waitFor(() => expect(home.alpha).toBe(1), { timeout: 3000 });
    const previous = home;
    screens.push('/detail');
    await vi.waitFor(() => expect(frame.children).toContain(detail));
    expect(screens.current().path).toBe('/detail');
    expect(frame.children).not.toContain(previous);
    expect(previous.destroyed).toBe(false);
    await vi.waitFor(
      () => {
        expect(previous.destroyed).toBe(true);
        expect([detail.alpha, detail.y]).toEqual([1, 0]);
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
        expect(home.alpha).toBe(1);
      },
      { timeout: 3000 },
    );
    await settle();
    const frames = frameCount();
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
    expect(frameCount()).toBe(frames);
  } finally {
    dispose();
  }
});
