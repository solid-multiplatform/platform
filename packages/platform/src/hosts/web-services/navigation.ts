import { useContext } from 'solid-js';
import { HostScope } from '../../app/context.js';
import type { HistorySource } from '../../core/history.js';
import {
  createNavigation,
  routeFromUrl,
  type Route,
  type Navigation,
  type NavigationOptions,
} from '../../sdk/navigation.js';

/** The slice of `window` browser history binding needs. Injectable for tests. */
export interface BrowserHistoryTarget {
  location: { href: string };
  history: {
    pushState(state: unknown, unused: string, url?: string | null): void;
    replaceState(state: unknown, unused: string, url?: string | null): void;
  };
  addEventListener(type: 'popstate', listener: () => void): void;
  removeEventListener(type: 'popstate', listener: () => void): void;
}

export interface BrowserHistoryOptions {
  /** Prefix removed from/added to the URL, e.g. `/app`. */
  base?: string;
  /** Build the URL for a route. Defaults to `base + path`. */
  toUrl?(route: Route): string;
  /** Build a route from a URL. Defaults to the pathname plus search/hash. */
  fromUrl?(url: URL): Route;
  /** The window/history object, injectable for tests. */
  window?: BrowserHistoryTarget;
  /**
   * The host's history, used instead of `window`. Defaults to the host
   * context's history; `window` is the fallback only where there is one.
   */
  history?: HistorySource;
  /**
   * Adopt the URL the app was opened with when the stack is still at `/`.
   * Defaults to true, matching BrowserRouter/Expo Router deep-link handling.
   */
  adopt?: boolean;
}

const browserWindow = (): BrowserHistoryTarget | undefined =>
  typeof window === 'undefined'
    ? undefined
    : (window as unknown as BrowserHistoryTarget);

const defaultFromUrl =
  (base: string) =>
  (url: URL): Route =>
    routeFromUrl(url.href, base);

/** The path part of a URL the router wrote, for a host history. */
const pathOf = (url: string | null | undefined): string => {
  if (url === undefined || url === null || url === '') return '';
  try {
    const parsed = new URL(url, 'https://solid.local');
    return parsed.pathname + parsed.search + parsed.hash;
  } catch {
    return url;
  }
};

/**
 * A host history as the browser target `bindBrowserHistory` reads, so a
 * NativeScript or Roku stack follows Back exactly as a page's does.
 */
function historyTarget(history: HistorySource): BrowserHistoryTarget {
  const listeners = new Set<() => void>();
  let unsubscribe: (() => void) | undefined;
  const changed = () => {
    for (const listener of listeners) listener();
  };
  return {
    get location() {
      return { href: 'https://solid.local' + history.read().path };
    },
    history: {
      pushState(state, _unused, url) {
        history.push(pathOf(url), state);
      },
      replaceState(state, _unused, url) {
        (history.replace ?? history.push).call(history, pathOf(url), state);
      },
    },
    addEventListener(type, listener) {
      if (type !== 'popstate') return;
      listeners.add(listener);
      if (unsubscribe === undefined && history.subscribe !== undefined) {
        unsubscribe = history.subscribe(changed);
      }
    },
    removeEventListener(type, listener) {
      if (type !== 'popstate') return;
      listeners.delete(listener);
      if (listeners.size === 0) {
        unsubscribe?.();
        unsubscribe = undefined;
      }
    },
  };
}

/**
 * Keep a navigation stack in sync with the browser URL.
 *
 * - `push` adds a history entry with `pushState`;
 * - `replace` and an in-app `back()` call `replaceState` (the URL follows the
 *   stack without adding another entry);
 * - the browser's Back/Forward buttons reset the stack from `popstate`.
 *
 * This mirrors Expo Router / React Navigation on web: the URL is the source of
 * truth for entry, and the in-app stack is the source of truth while running.
 */
export function bindBrowserHistory(
  navigation: Navigation,
  options: BrowserHistoryOptions = {},
): () => void {
  const history = options.history ?? useContext(HostScope)?.history;
  const target =
    options.window ??
    (history !== undefined ? historyTarget(history) : browserWindow());
  if (!target?.history) return () => {};
  const base = options.base ?? '';
  const toUrl = options.toUrl
    ? (route: Route) => options.toUrl!(route)
    : (route: Route) => base + route.path;
  const fromUrl = options.fromUrl
    ? (url: URL) => options.fromUrl!(url)
    : defaultFromUrl(base);
  const read = () => fromUrl(new URL(target.location.href));

  const initialPath = navigation.route().path;
  if (options.adopt !== false && (initialPath === '/' || initialPath === '')) {
    navigation.reset(read());
  } else if (options.adopt === false) {
    const route = navigation.route();
    target.history.replaceState(route.state ?? null, '', toUrl(route));
  }

  let fromPopstate = false;
  const unsubscribe = navigation.subscribe((route, mode) => {
    if (fromPopstate) return;
    if (mode === 'push') {
      target.history.pushState(route.state ?? null, '', toUrl(route));
    } else {
      target.history.replaceState(route.state ?? null, '', toUrl(route));
    }
  });
  const onPopstate = () => {
    fromPopstate = true;
    try {
      navigation.reset(read());
    } finally {
      fromPopstate = false;
    }
  };
  target.addEventListener('popstate', onPopstate);
  return () => {
    unsubscribe();
    target.removeEventListener('popstate', onPopstate);
  };
}

/**
 * Create a stack already connected to browser history. The initial route is
 * read from the URL, so reloads and deep links land on the same screen.
 */
export function createBrowserNavigation(
  initial: Route = { path: '/' },
  options: BrowserHistoryOptions = {},
): Navigation & { dispose(): void } {
  const history = options.history ?? useContext(HostScope)?.history;
  const target =
    options.window ??
    (history !== undefined ? historyTarget(history) : browserWindow());
  const base = options.base ?? '';
  const fromUrl = options.fromUrl
    ? (url: URL) => options.fromUrl!(url)
    : defaultFromUrl(base);
  const start = target?.location
    ? fromUrl(new URL(target.location.href))
    : initial;
  const navigation = createNavigation(start);
  const disposeHistory = bindBrowserHistory(navigation, {
    ...options,
    history: undefined,
    window: target,
    adopt: false,
  });
  return Object.assign(navigation, {
    dispose: disposeHistory,
  });
}
