// @vitest-environment node
//
// The shared code a Roku app runs, on the globals a Roku has. The firmware
// (RSG SDK 2.19, documentation/runtime-and-debugging/fetch-spec-deviations.md
// A1 and G1) defines no URL, URLSearchParams, TextDecoder, DOMException,
// Event, EventTarget or structuredClone, and its AbortController throws when
// constructed. These cases take those globals away, as on the TV, and run
// screen history's Back restore, deep links, the network deadline and the
// maps fallback: first without the web-standard globals, to show that this
// test sees the gap, then with them, installed by the function the Roku
// build's injected module calls (hosts/web-standard/install.ts). The module
// itself is not imported here: vitest's module loader needs a URL global to
// import anything once the globals are gone.
import { createComponent, createRoot } from 'solid-js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { HostScope } from '../../src/app/context.js';
import { createMemoryHistory } from '../../src/core/history.js';
import { installWebStandard } from '../../hosts/web-standard/index.js';
import {
  createScreenHistory,
  type ScreenEntry,
  type ScreenHistory,
  type ScreenRestoreContext,
  type ScreenRestoreResult,
} from '../../src/primitives/screenHistory.js';
import { openMap } from '../../src/sdk/maps.js';
import {
  bindDeepLinks,
  createNavigation,
  routeFromUrl,
  type Route,
} from '../../src/sdk/navigation.js';
import { createNetwork } from '../../src/sdk/network.js';
import { installServices } from '../../src/sdk/registry.js';

const scope = globalThis as Record<string, unknown>;

/** What the firmware does not define (G1, less the streams and Blob). */
const MISSING = [
  'URL',
  'URLSearchParams',
  'TextDecoder',
  'DOMException',
  'Event',
  'EventTarget',
  'structuredClone',
] as const;

/** The firmware's AbortController: declared, but it cannot be made (A1). */
class FirmwareAbortController {
  constructor() {
    throw new TypeError('AbortController is not a constructor');
  }
}

const TAKEN = [...MISSING, 'AbortController', 'AbortSignal'];
const saved = new Map(
  TAKEN.map((name) => [
    name,
    Object.getOwnPropertyDescriptor(globalThis, name),
  ]),
);
const nativeTextEncoder = globalThis.TextEncoder;

/** Takes the globals away as a Roku has them; `restore` puts Node's back. */
function asOnRoku(): void {
  for (const name of MISSING) delete scope[name];
  delete scope.AbortSignal;
  Object.defineProperty(globalThis, 'AbortController', {
    value: FirmwareAbortController,
    writable: true,
    configurable: true,
  });
}

function restore(): void {
  for (const [name, descriptor] of saved) {
    delete scope[name];
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
  }
}

const LINK = 'roku://deeplink?contentId=42&mediaType=movie';
const LATER = 'roku://deeplink?contentId=7&mediaType=episode&tab=cast%20list';

// What the shared code answers with Node's own globals, before any are taken.
const expected = {
  launch: routeFromUrl(LINK),
  later: routeFromUrl(LATER),
  map: '',
};

interface State {
  screen: string;
}

/** A screen history over a host's memory history, as the Roku host has one. */
function mountScreenHistory(
  restoreEntry: (
    entry: ScreenEntry<State>,
    context: ScreenRestoreContext,
  ) => ScreenRestoreResult | Promise<ScreenRestoreResult>,
) {
  const history = createMemoryHistory('/');
  let screens!: ScreenHistory<State>;
  const dispose = createRoot((dispose) => {
    createComponent(HostScope.Provider, {
      value: { history },
      get children() {
        screens = createScreenHistory<State>({
          capture: () => ({ screen: history.read().path }),
          restore: restoreEntry,
          fallbackPath: '/',
        });
        return undefined;
      },
    });
    return dispose;
  });
  return { history, screens, dispose };
}

/** A request that settles only when its signal aborts, as a slow server. */
const hanging = ((_input: unknown, init?: RequestInit) =>
  new Promise((_resolve, reject) => {
    const signal = init!.signal!;
    signal.addEventListener('abort', () => reject(signal.reason), {
      once: true,
    });
  })) as typeof fetch;

const opened: string[] = [];
let uninstall: () => void;

beforeAll(async () => {
  uninstall = installServices({
    openExternal: {
      open: (url: string) => {
        opened.push(url);
        return Promise.resolve();
      },
    },
  });
  await openMap({ center: { latitude: 51.5, longitude: -0.12 }, zoom: 12 });
  expected.map = opened.pop()!;
});

afterAll(() => {
  restore();
  uninstall();
});

describe('without the web-standard globals, the shared code fails on a Roku', () => {
  beforeAll(asOnRoku);

  it('screen history: Back to a known entry cannot make its abort signal', () => {
    const restoreEntry = vi.fn();
    const { screens, dispose } = mountScreenHistory(restoreEntry);
    screens.push('/shows');
    screens.push('/shows/42');
    expect(() => screens.back()).toThrow(
      'AbortController is not a constructor',
    );
    expect(restoreEntry).not.toHaveBeenCalled();
    dispose();
  });

  it('deep links: routeFromUrl has no URL', () => {
    expect(() => routeFromUrl(LINK)).toThrow(ReferenceError);
    const navigation = createNavigation({ path: '/' });
    const links = { initial: () => LINK, subscribe: () => () => {} };
    expect(() =>
      bindDeepLinks(navigation, links, { route: (link) => routeFromUrl(link) }),
    ).toThrow('URL is not defined');
  });

  it('network: a request cannot make its deadline signal', async () => {
    const send = createNetwork(hanging);
    await expect(send('https://api.example/items')).rejects.toThrow(
      'AbortController is not a constructor',
    );
  });

  it('maps: the fallback link has no URLSearchParams', async () => {
    await expect(
      openMap({ center: { latitude: 51.5, longitude: -0.12 }, zoom: 12 }),
    ).rejects.toThrow('URLSearchParams is not defined');
  });
});

describe('with the web-standard globals the Roku build installs first', () => {
  beforeAll(() => {
    asOnRoku();
    installWebStandard();
  });

  it('defines what is missing, replaces the abort pair and keeps the rest', () => {
    for (const name of MISSING.filter((n) => n !== 'structuredClone'))
      expect(typeof scope[name], name).toBe('function');
    expect(Object.keys(globalThis)).not.toContain('URL');
    expect(globalThis.AbortController).not.toBe(FirmwareAbortController);
    expect(new AbortController().signal).toBeInstanceOf(AbortSignal);
    expect(new AbortController().signal).toBeInstanceOf(EventTarget);
    // The firmware has its own TextEncoder; it stays.
    expect(globalThis.TextEncoder).toBe(nativeTextEncoder);
    // structuredClone stays missing: no shared code uses it.
    expect(scope.structuredClone).toBeUndefined();
  });

  it('screen history: Back restores with a signal, and a navigation aborts it', async () => {
    let finish!: (result: ScreenRestoreResult) => void;
    const contexts: ScreenRestoreContext[] = [];
    const { history, screens, dispose } = mountScreenHistory((_, context) => {
      contexts.push(context);
      return new Promise<ScreenRestoreResult>((done) => (finish = done));
    });
    screens.push('/shows', { screen: 'shows' });
    screens.push('/shows/42', { screen: 'show' });
    screens.back();
    expect(history.read().path).toBe('/shows');
    expect(contexts).toHaveLength(1);
    const [{ reason, signal }] = contexts as [ScreenRestoreContext];
    expect(reason).toBe('back');
    expect(signal.aborted).toBe(false);
    expect(screens.status()).toEqual({ phase: 'restoring' });
    const aborted = vi.fn();
    signal.addEventListener('abort', aborted);
    // The user moves on before the restore has finished.
    screens.push('/search');
    expect(signal.aborted).toBe(true);
    expect(aborted).toHaveBeenCalledTimes(1);
    expect((signal.reason as Error).name).toBe('AbortError');
    finish(undefined);
    await Promise.resolve();
    expect(screens.current().path).toBe('/search');
    expect(screens.status()).toEqual({ phase: 'ready' });

    // A restore that completes is not aborted afterwards.
    screens.back();
    const second = contexts[1]!;
    finish(undefined);
    await Promise.resolve();
    expect(screens.status()).toEqual({ phase: 'ready' });
    expect(screens.current().path).toBe('/shows');
    expect(second.signal.aborted).toBe(false);
    dispose();
  });

  it('deep links: the launch link resets, a later one pushes, as with a browser URL', () => {
    expect(routeFromUrl(LINK)).toEqual(expected.launch);
    expect(expected.launch).toEqual({
      path: '/',
      state: '?contentId=42&mediaType=movie',
    });
    const navigation = createNavigation({ path: '/home' });
    let deliver!: (link: string) => void;
    const links = {
      initial: () => LINK,
      subscribe(listener: (link: string) => void) {
        deliver = listener;
        return () => {};
      },
    };
    const routes: Route[] = [];
    navigation.subscribe((route) => routes.push(route));
    bindDeepLinks(navigation, links, { route: (link) => routeFromUrl(link) });
    expect(navigation.route()).toEqual(expected.launch);
    expect(navigation.canGoBack()).toBe(false);
    deliver(LATER);
    expect(navigation.route()).toEqual(expected.later);
    expect(navigation.canGoBack()).toBe(true);
    expect(routes).toEqual([expected.launch, expected.later]);
  });

  it('network: the caller aborts and the deadline passes', async () => {
    const send = createNetwork(hanging);
    const caller = new AbortController();
    const cancelled = send('https://api.example/items', {
      signal: caller.signal,
    });
    caller.abort(new Error('left the screen'));
    await expect(cancelled).rejects.toThrow('left the screen');

    vi.useFakeTimers();
    try {
      const late = send('https://api.example/items', { timeoutMs: 50 });
      const settled = expect(late).rejects.toThrow('Request deadline exceeded');
      vi.advanceTimersByTime(50);
      await settled;
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('maps: the fallback link is the one a browser builds', async () => {
    await openMap({ center: { latitude: 51.5, longitude: -0.12 }, zoom: 12 });
    expect(opened.pop()).toBe(expected.map);
    expect(expected.map).toBe(
      'https://www.google.com/maps/search/?api=1&query=51.5%2C-0.12&zoom=12',
    );
  });
});
