// The withoutTransitions() scope. Only `withoutTransitions` is public (the
// element module re-exports it); the rest is for the scene's own primitives.

// Depth of withoutTransitions() calls: while above zero no write starts a
// transition.
let suspended = 0;

/**
 * Runs `fn` with every transition off: a prop it writes, on any node, takes
 * its value at once, and an `animate()` it makes lands at `start()`, whatever
 * its motion role, as UIKit's `performWithoutAnimation`. Screen-history
 * restore puts a returning screen's lists in place with it, before their first
 * frame. An animation already running on a prop continues. Returns what `fn`
 * returns.
 */
export function withoutTransitions<T>(fn: () => T): T {
  suspended++;
  try {
    return fn();
  } finally {
    suspended--;
  }
}

/**
 * Whether a write or an `animate()` now lands at once (inside
 * withoutTransitions); the motion policy reads it.
 */
export function transitionsSuspended(): boolean {
  return suspended > 0;
}

/**
 * `queueMicrotask(fn)`, except that a microtask queued inside
 * withoutTransitions runs inside it too: a list that finishes a move a
 * microtask later (a virtual window shift) lands it as its caller asked.
 * Outside the scope it is a plain microtask and allocates nothing.
 */
export function queueInTransitionScope(fn: () => void): void {
  queueMicrotask(suspended > 0 ? () => withoutTransitions(fn) : fn);
}
