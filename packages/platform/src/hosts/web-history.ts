/**
 * The browser's history as a {@link HistorySource}: the hash the router
 * routes on, the browser stack behind it, and `popstate`/`hashchange`
 * listeners that exist only while a router is subscribed.
 *
 * The router keeps a depth on each entry (`_depth`) so that a Back the
 * before-leave guard blocks can be undone; this module maintains that depth
 * itself instead of `@solidjs/router`'s `saveCurrentDepth`.
 */
import type { HistorySource } from '../core/history.js';

type DepthState = { _depth?: number } | null | undefined;

const depthOf = (): number | undefined => {
  const state = window.history.state as DepthState;
  return state?._depth;
};

/** Puts the current entry's depth in its state, as the router reads it. */
const rememberDepth = (): number | undefined => {
  // `state` is null on a fresh entry and undefined after `pushState` without
  // one (and in some embedders): either way there is no depth to read.
  const state = window.history.state as Record<string, unknown> | null;
  if (state == null || state._depth == null) {
    window.history.replaceState(
      { ...state, _depth: window.history.length - 1 },
      '',
    );
  }
  return depthOf();
};

/**
 * Calls `listener` once for every move of the page's location the page did
 * not make itself with `pushState` or `replaceState`: Back, Forward, `go()`,
 * a link to a `#fragment`, a hash typed in the address bar. Returns the
 * function that removes both listeners.
 *
 * Browsers raise `popstate` for each of these, and `hashchange` as well when
 * the fragment changed, as a later task; that `hashchange` is the same move
 * and is dropped. Back between two entries with the same hash raises no
 * `hashchange`, so `popstate` is needed; an engine that raises no `popstate`
 * for a fragment change still gets its `hashchange`.
 *
 * Two moves in quick succession (two `back()` in one task) can raise both
 * `popstate` events before either `hashchange` (Chromium and Firefox do). The
 * first `hashchange` then names a location the page has already left: a later
 * move has happened, and has its own event, so it is dropped too.
 */
export function subscribeLocationMoves(listener: () => void): () => void {
  // Where the last `popstate` landed, until the `hashchange` of that move.
  let landed: string | undefined;
  const onPopState = () => {
    landed = window.location.href;
    listener();
  };
  const onHashChange = (event: Event) => {
    const to = (event as HashChangeEvent).newURL ?? window.location.href;
    if (to !== window.location.href) return;
    const sameMove = to === landed;
    landed = undefined;
    if (!sameMove) listener();
  };
  window.addEventListener('popstate', onPopState);
  window.addEventListener('hashchange', onHashChange);
  return () => {
    window.removeEventListener('popstate', onPopState);
    window.removeEventListener('hashchange', onHashChange);
  };
}

/** A history over the page's hash and `window.history`. */
export function createBrowserHistory(): HistorySource {
  let depth = rememberDepth();
  const listeners = new Set<(delta: number) => void>();

  return {
    read: () => ({
      path: window.location.hash.slice(1),
      state: window.history.state,
    }),
    push(to, state) {
      window.history.pushState(state, '', '#' + to);
      depth = rememberDepth();
    },
    replace(to, state) {
      window.history.replaceState(
        { ...(state as Record<string, unknown> | null), _depth: depth },
        '',
        '#' + to,
      );
      depth = rememberDepth();
    },
    go(delta) {
      window.history.go(delta);
    },
    subscribe(listener) {
      depth = rememberDepth();
      listeners.add(listener);
      const stop = subscribeLocationMoves(() => {
        const previous = depth;
        depth = rememberDepth();
        listener(
          previous === undefined || depth === undefined ? 0 : depth - previous,
        );
      });
      return () => {
        listeners.delete(listener);
        stop();
      };
    },
    emit() {
      // Navigation around the router used `pushState`, which raises no
      // `popstate`; tell subscribers the location they read has changed.
      for (const listener of listeners) listener(0);
    },
  };
}
