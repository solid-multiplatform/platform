// Contract tests: screen history over a host history.
//
// The host history owns location and traversal; screen history owns a
// session map and runs restore on every Back/Forward. These cases drive a
// real `createMemoryHistory` and assert capture counts, forward truncation,
// stale/gone/error handling and sequence fencing. No timers are involved.
import * as v from 'vitest';
import {
  createComponent,
  createRenderEffect,
  createRoot,
  untrack,
} from 'solid-js';
import { setFocusPath } from '../src/core/focusManager.js';
import { HostScope } from '../src/app/context.js';
import { createMemoryHistory } from '../src/core/history.js';
import {
  createBackDispatcher,
  type BackDispatcher,
} from '../src/sdk/shortcuts.js';
import {
  cancelExitConfirmation,
  confirmExitConfirmation,
  pendingExitConfirmation,
} from '../src/primitives/screenHistory.js';
import {
  createScreenHistory,
  type ScreenEntry,
  type ScreenHistory,
  type ScreenHistoryOptions,
} from '../src/primitives/screenHistory.js';

interface State {
  value: number;
}

interface SetupOptions extends Partial<ScreenHistoryOptions<State>> {
  path?: string;
  exit?: () => void;
}

function setup(overrides: SetupOptions = {}) {
  const history = createMemoryHistory(overrides.path ?? '/');
  const restore = v.vi.fn(
    overrides.restore ?? ((_entry: ScreenEntry<State>) => undefined),
  );
  const capture = v.vi.fn(overrides.capture ?? (() => ({ value: 0 })));
  let screenHistory!: ScreenHistory<State>;
  const stops: (() => void)[] = [];
  createRoot((dispose) => {
    stops.push(dispose);
    createComponent(HostScope.Provider, {
      value: { history, exit: overrides.exit } as never,
      get children() {
        screenHistory = createScreenHistory<State>({
          capture,
          restore,
          fallbackPath: overrides.fallbackPath ?? '/',
          onBackEmpty: overrides.onBackEmpty,
        });
        return undefined as never;
      },
    });
  });
  return {
    history,
    screenHistory,
    restore,
    capture,
    dispose() {
      while (stops.length > 0) stops.pop()!();
    },
  };
}

v.afterEach(() => {
  cancelExitConfirmation();
});

v.describe('createScreenHistory', () => {
  v.it('pushes, captures once and records the keyed entry', () => {
    const { history, screenHistory, capture, restore } = setup();
    screenHistory.push('/library', { value: 1 });
    v.expect(capture).toHaveBeenCalledTimes(1);
    v.expect(history.read().path).toBe('/library');
    v.expect(screenHistory.current().path).toBe('/library');
    v.expect(screenHistory.current().state).toEqual({ value: 1 });
    v.expect(restore).not.toHaveBeenCalled();
    v.expect(screenHistory.canGoBack()).toBe(true);
  });

  v.it('replace discards the replaced snapshot and does not capture', () => {
    const { history, screenHistory, capture } = setup();
    screenHistory.replace('/b', { value: 2 });
    v.expect(capture).not.toHaveBeenCalled();
    v.expect(history.read().path).toBe('/b');
    v.expect(screenHistory.current().state).toEqual({ value: 2 });
    v.expect(screenHistory.canGoBack()).toBe(false);
    // A pushed entry replaced in place keeps the earlier one behind it.
    screenHistory.push('/c', { value: 3 });
    v.expect(screenHistory.canGoBack()).toBe(true);
    screenHistory.replace('/d', { value: 4 });
    v.expect(history.read().path).toBe('/d');
    v.expect(screenHistory.canGoBack()).toBe(true);
    screenHistory.back();
    v.expect(history.read().path).toBe('/b');
  });

  v.it('back captures for Forward, moves the host once and restores', () => {
    const { history, screenHistory, capture, restore } = setup();
    screenHistory.push('/a', { value: 1 });
    capture.mockClear();
    screenHistory.back();
    v.expect(capture).toHaveBeenCalledTimes(1);
    v.expect(history.read().path).toBe('/');
    v.expect(restore).toHaveBeenCalledTimes(1);
    v.expect(restore.mock.calls[0]![1].reason).toBe('back');
    v.expect(screenHistory.current().path).toBe('/');

    screenHistory.forward();
    v.expect(restore).toHaveBeenCalledTimes(2);
    v.expect(restore.mock.calls[1]![1].reason).toBe('forward');
    v.expect(history.read().path).toBe('/a');
  });

  v.it('push truncates forward metadata', () => {
    const { history, screenHistory, restore } = setup();
    screenHistory.push('/a', { value: 1 });
    screenHistory.push('/b', { value: 2 });
    screenHistory.back();
    screenHistory.push('/c', { value: 3 });
    v.expect(screenHistory.canGoBack()).toBe(true);
    // Forward has nothing: no traversal, no restore.
    const before = restore.mock.calls.length;
    screenHistory.forward();
    v.expect(restore.mock.calls.length).toBe(before);
    v.expect(history.read().path).toBe('/c');
  });

  v.it('says how the current entry came to be current', () => {
    const { history, screenHistory: screens } = setup();
    const seen: string[] = [];
    let paired = true;
    const stop = createRoot((dispose) => {
      createRenderEffect(() => {
        const { kind, from, to } = screens.change();
        // Never a change without its entry, nor an entry without its change.
        paired &&= to === untrack(screens.current).id;
        seen.push(kind);
        v.expect(from === undefined).toBe(kind === 'initial');
        v.expect(from).not.toBe(to);
      });
      return dispose;
    });
    const home = screens.change().to;
    screens.push('/a');
    v.expect(screens.change()).toEqual({
      kind: 'push',
      from: home,
      to: screens.current().id,
    });
    const a = screens.current().id;
    screens.back();
    v.expect(screens.change()).toEqual({ kind: 'pop', from: a, to: home });
    screens.forward();
    v.expect(screens.change()).toEqual({ kind: 'forward', from: home, to: a });
    screens.replace('/b');
    screens.reset('/c');
    // The host moved around the history: a location it does not know.
    history.push('/typed');
    history.emit?.();
    v.expect(screens.current().path).toBe('/typed');
    v.expect(seen).toEqual([
      'initial',
      'push',
      'pop',
      'forward',
      'replace',
      'reset',
      'reset',
    ]);
    // The same entry again is not a change.
    const last = screens.change();
    screens.invalidate();
    v.expect(screens.current().stale).toBe(true);
    v.expect(screens.change()).toBe(last);
    v.expect(paired).toBe(true);
    stop();
  });

  v.it(
    "a restore that reports 'gone' is a replace, a retry no change",
    async () => {
      let result: () => Promise<void | 'gone'> = () =>
        Promise.reject(new Error('offline'));
      const { screenHistory: screens } = setup({
        restore: () => result(),
        fallbackPath: '/fallback',
      });
      screens.push('/a');
      screens.back();
      await v.vi.waitFor(() => v.expect(screens.status().phase).toBe('error'));
      const pop = screens.change();
      v.expect(pop.kind).toBe('pop');
      result = () => Promise.resolve('gone');
      screens.retry();
      v.expect(screens.change()).toBe(pop);
      await v.vi.waitFor(() =>
        v.expect(screens.current().path).toBe('/fallback'),
      );
      v.expect(screens.change()).toEqual({
        kind: 'replace',
        from: pop.to,
        to: screens.current().id,
      });
    },
  );

  v.it('peekBack is the entry Back returns to, and moves nothing', () => {
    const {
      history,
      screenHistory: screens,
      capture,
      restore,
    } = setup({
      capture: () => ({ value: 7 }),
    });
    v.expect(screens.peekBack()).toBeUndefined();
    const home = screens.current().id;
    screens.push('/a');
    capture.mockClear();
    v.expect(screens.peekBack()).toMatchObject({
      id: home,
      path: '/',
      state: { value: 7 },
    });
    v.expect(screens.current().path).toBe('/a');
    v.expect(history.read().path).toBe('/a');
    v.expect(capture).not.toHaveBeenCalled();
    v.expect(restore).not.toHaveBeenCalled();
    screens.back();
    v.expect(screens.current().id).toBe(home);
    v.expect(screens.peekBack()).toBeUndefined();
  });

  v.it(
    'a screen that navigates as it is shown comes after it in the host',
    () => {
      const { history, screenHistory: screens, restore } = setup();
      let redirect: Record<string, string> = { '/private': '/login' };
      const stop = createRoot((dispose) => {
        createRenderEffect(() => {
          const to = redirect[screens.current().path];
          if (to !== undefined) screens.replace(to);
        });
        return dispose;
      });
      screens.push('/private');
      v.expect(screens.current().path).toBe('/login');
      v.expect(history.read().path).toBe('/login');
      v.expect(screens.status().phase).toBe('ready');
      // One entry above home, in the host too, and home redirects as well.
      redirect = { '/': '/welcome' };
      screens.back();
      v.expect(screens.current().path).toBe('/welcome');
      v.expect(history.read().path).toBe('/welcome');
      v.expect(history.canGoBack?.()).toBe(false);
      v.expect(screens.status().phase).toBe('ready');
      // The entry it left was never asked for.
      v.expect(restore).not.toHaveBeenCalled();
      stop();
    },
  );

  v.it('runs the root policy when Back has nowhere to go', () => {
    const exit = v.vi.fn();
    const { screenHistory } = setup({ exit });
    screenHistory.back();
    v.expect(exit).toHaveBeenCalledTimes(1);
  });

  v.it('confirm-exit opens the shared Alert, and Back again cancels it', () => {
    const exit = v.vi.fn();
    const { screenHistory } = setup({ exit, onBackEmpty: 'confirm-exit' });
    screenHistory.back();
    v.expect(exit).not.toHaveBeenCalled();
    v.expect(pendingExitConfirmation()).toBeTypeOf('function');
    // The Alert's own Back/cancel path.
    cancelExitConfirmation();
    v.expect(pendingExitConfirmation()).toBeUndefined();
    screenHistory.back();
    v.expect(pendingExitConfirmation()).toBeTypeOf('function');
    confirmExitConfirmation();
    v.expect(exit).toHaveBeenCalledTimes(1);
  });

  v.it('a custom root action runs instead of exit', () => {
    const custom = v.vi.fn();
    const exit = v.vi.fn();
    const { screenHistory } = setup({ exit, onBackEmpty: custom });
    screenHistory.back();
    v.expect(custom).toHaveBeenCalledTimes(1);
    v.expect(exit).not.toHaveBeenCalled();
  });

  v.it('invalidate writes flags and starts no work', () => {
    const { screenHistory, restore } = setup();
    screenHistory.push('/a', { value: 1 });
    screenHistory.invalidate();
    v.expect(restore).not.toHaveBeenCalled();
    v.expect(screenHistory.current().stale).toBe(true);
  });

  v.it('a stale entry revalidates once, then reads fresh', () => {
    let stale: boolean | undefined;
    const { screenHistory, restore } = setup({
      restore: (entry) => {
        stale = entry.stale;
      },
    });
    screenHistory.push('/a', { value: 1 });
    screenHistory.back();
    restore.mockClear();
    screenHistory.invalidate();
    screenHistory.forward();
    v.expect(restore).toHaveBeenCalledTimes(1);
    v.expect(stale).toBe(true);
    screenHistory.back();
    screenHistory.forward();
    v.expect(stale).toBe(false);
  });

  v.it(
    "'gone' clears the stack, resets to fallbackPath and fences old entries",
    () => {
      const { history, screenHistory, restore } = setup({
        fallbackPath: '/fallback',
        restore: () => 'gone',
      });
      screenHistory.push('/detail', { value: 1 });
      screenHistory.back();
      v.expect(history.read().path).toBe('/fallback');
      v.expect(screenHistory.current().path).toBe('/fallback');
      v.expect(screenHistory.canGoBack()).toBe(false);
      const calls = restore.mock.calls.length;
      // A browser entry from the old epoch is not restored.
      history.go?.(1);
      v.expect(restore.mock.calls.length).toBe(calls);
      // It may show the old location as a new, untracked entry, but it must
      // not restore the old session's screen state or stack.
      v.expect(screenHistory.canGoBack()).toBe(false);
    },
  );

  v.it(
    'a rejected restore keeps the destination, marks it stale and allows Back',
    async () => {
      const error = new Error('offline');
      let attempt = 0;
      const { screenHistory } = setup({
        restore: () => {
          attempt++;
          if (attempt === 1) return Promise.reject(error);
          return undefined;
        },
      });
      screenHistory.push('/a', { value: 1 });
      screenHistory.back();
      await v.vi.waitFor(() => {
        v.expect(screenHistory.status().phase).toBe('error');
      });
      v.expect(screenHistory.current().path).toBe('/');
      v.expect(screenHistory.current().stale).toBe(true);
      // Retry is input-driven; Back may abandon the error.
      screenHistory.retry();
      v.expect(screenHistory.status().phase).toBe('ready');
      v.expect(attempt).toBe(2);

      const again = setup({
        restore: () => Promise.reject(new Error('offline')),
      });
      again.screenHistory.push('/a', { value: 1 });
      again.screenHistory.back();
      await v.vi.waitFor(() => {
        v.expect(again.screenHistory.status().phase).toBe('error');
      });
      // Back abandons the restore at the destination and does not throw.
      again.screenHistory.push('/b', { value: 2 });
      v.expect(again.screenHistory.current().path).toBe('/b');
      again.dispose();
    },
  );

  v.it('retry is manual and only runs after an error', async () => {
    let attempt = 0;
    const { screenHistory, restore } = setup({
      restore: () => {
        attempt++;
        if (attempt === 1) return Promise.reject(new Error('once'));
      },
    });
    screenHistory.push('/a', { value: 1 });
    screenHistory.back();
    await v.vi.waitFor(() => {
      v.expect(screenHistory.status().phase).toBe('error');
    });
    restore.mockClear();
    screenHistory.retry();
    v.expect(restore).toHaveBeenCalledTimes(1);
    v.expect(screenHistory.status().phase).toBe('ready');
    screenHistory.retry();
    v.expect(restore).toHaveBeenCalledTimes(1);
  });

  v.it(
    'aborts a restore when another navigation starts; late resolution is fenced',
    async () => {
      let resolveFirst!: () => void;
      let firstSignal!: AbortSignal;
      let attempt = 0;
      const { screenHistory } = setup({
        restore: (_entry, context) => {
          attempt++;
          firstSignal = context.signal;
          return new Promise<void>((resolve) => {
            resolveFirst = resolve;
          });
        },
      });
      screenHistory.push('/a', { value: 1 });
      screenHistory.back();
      v.expect(screenHistory.status().phase).toBe('restoring');
      // Another navigation fences the late promise.
      screenHistory.push('/c', { value: 3 });
      v.expect(firstSignal.aborted).toBe(true);
      resolveFirst();
      await Promise.resolve();
      v.expect(attempt).toBe(1);
      v.expect(screenHistory.current().path).toBe('/c');
      v.expect(screenHistory.status().phase).toBe('ready');
    },
  );

  v.it('dispose aborts work and detaches the host subscription', async () => {
    let signal!: AbortSignal;
    const { history, screenHistory, restore } = setup({
      restore: (_entry, context) => {
        signal = context.signal;
        return new Promise<void>(() => {});
      },
    });
    screenHistory.push('/a', { value: 1 });
    screenHistory.back();
    screenHistory.dispose();
    v.expect(signal.aborted).toBe(true);
    restore.mockClear();
    history.go?.(-1);
    await Promise.resolve();
    v.expect(restore).not.toHaveBeenCalled();
    v.expect(screenHistory.status().phase).toBe('restoring');
  });

  v.it(
    'reset starts a new epoch at fallback and stops restoring old entries',
    () => {
      const { history, screenHistory, restore } = setup();
      screenHistory.push('/a', { value: 1 });
      screenHistory.reset('/home', { value: 9 });
      v.expect(history.read().path).toBe('/home');
      v.expect(screenHistory.current().path).toBe('/home');
      v.expect(screenHistory.canGoBack()).toBe(false);
      restore.mockClear();
      history.push('/legacy', { __smpScreen: 'old' });
      history.go?.(-1);
      v.expect(restore).not.toHaveBeenCalled();
      v.expect(screenHistory.current().path).toBe('/home');
    },
  );

  v.it('leaves no timers or work behind when idle', async () => {
    v.vi.useFakeTimers();
    const { screenHistory, dispose } = setup();
    screenHistory.push('/a', { value: 1 });
    screenHistory.back();
    await Promise.resolve();
    v.expect(v.vi.getTimerCount()).toBe(0);
    dispose();
    v.expect(v.vi.getTimerCount()).toBe(0);
    v.vi.useRealTimers();
  });

  v.it('a dispatcher runs Back precedence with exactly one consumer', () => {
    const order: string[] = [];
    const dispatcher: BackDispatcher = createBackDispatcher();
    dispatcher.push(() => {
      order.push('normal');
    });
    dispatcher.push(
      () => {
        order.push('pending');
        return true;
      },
      { beforeFocus: true },
    );
    dispatcher.onBack(() => {
      order.push('navigation');
      return true;
    });
    v.expect(dispatcher.handle()).toBe(true);
    v.expect(order).toEqual(['pending']);
  });

  v.it('a traversal runs focus handlers but not navigation', () => {
    const order: string[] = [];
    const dispatcher = createBackDispatcher();
    dispatcher.push(
      () => {
        order.push('pending');
        return true;
      },
      { beforeFocus: true },
    );
    dispatcher.onBack(() => {
      order.push('navigation');
      return true;
    });
    v.expect(dispatcher.handle({ traversal: true, delta: -1 })).toBe(true);
    v.expect(order).toEqual(['pending']);
  });
});

// Android's predictive back asks before the press whether the app takes it:
// the dispatcher answers with `wants()`, a signal a host follows.
v.describe('BackDispatcher.wants', () => {
  function withDispatcher(
    onBackEmpty?: ScreenHistoryOptions<State>['onBackEmpty'],
  ) {
    const back = createBackDispatcher({ onExit: () => {} });
    const seen: boolean[] = [];
    let screenHistory!: ScreenHistory<State>;
    let stop!: () => void;
    createRoot((dispose) => {
      stop = dispose;
      createComponent(HostScope.Provider, {
        value: { history: createMemoryHistory('/'), back } as never,
        get children() {
          screenHistory = createScreenHistory<State>({
            capture: () => ({ value: 0 }),
            restore: () => undefined,
            fallbackPath: '/',
            onBackEmpty,
          });
          return undefined as never;
        },
      });
      // Transitions only: a restore re-runs it with the same answer.
      createRenderEffect(() => {
        const wants = back.wants();
        if (seen.at(-1) !== wants) seen.push(wants);
      });
    });
    return { back, seen, screenHistory, stop };
  }

  v.afterEach(() => setFocusPath([]));

  v.it('follows the screen history: not at the root, it wants Back', () => {
    const { back, seen, screenHistory, stop } = withDispatcher();
    v.expect(seen).toEqual([false]);
    screenHistory.push('/detail');
    v.expect(seen).toEqual([false, true]);
    v.expect(back.handle()).toBe(true);
    v.expect(screenHistory.current().path).toBe('/');
    v.expect(seen).toEqual([false, true, false]);
    stop();
  });

  v.it('a root policy other than exit wants Back at the root', () => {
    const { back, stop } = withDispatcher('confirm-exit');
    v.expect(back.wants()).toBe(true);
    stop();
  });

  v.it('a registered handler wants Back until it is removed', () => {
    const { back, seen, stop } = withDispatcher();
    const remove = back.push(() => true, { beforeFocus: true });
    remove();
    v.expect(seen).toEqual([false, true, false]);
    stop();
  });

  v.it('an onBack handler on the focus path wants Back', () => {
    const { seen, stop } = withDispatcher();
    setFocusPath([{ onBack: () => true }, {}] as never);
    setFocusPath([{ onKeyPress: () => true }] as never);
    v.expect(seen).toEqual([false, true, false]);
    stop();
  });

  v.it(
    'an existing navigation callback receives Back without a predicate',
    () => {
      const back = createBackDispatcher({ onExit: () => {} });
      const remove = back.onBack(() => true);
      v.expect(back.wants()).toBe(true);
      v.expect(back.handle()).toBe(true);
      remove();
      v.expect(back.wants()).toBe(false);
    },
  );

  v.it('without a navigation fallback nothing is wanted at the root', () => {
    const back = createBackDispatcher({ onExit: () => {} });
    v.expect(back.wants()).toBe(false);
    const remove = back.onBack(
      () => true,
      () => true,
    );
    v.expect(back.wants()).toBe(true);
    remove();
    v.expect(back.wants()).toBe(false);
  });
});
