// The in-memory history a native host gives the router. It is the plain-JS
// twin of `createMemoryHistory` in `src/core/history.ts`, kept here so the
// bootstrap can make one without loading the platform host module (and the
// renderer it pulls in) before the app starts.
//
// A path is what the router routes on. `push` and `replace` do not notify; a
// host that moves the stack itself calls `go`, which does.
//
// `save()` gives the stack's paths and position as one string, which the
// Android host keeps in the activity's saved state; `saved` is that string,
// and the history starts with that stack (a fresh one when the string is
// missing or unreadable). Entry state is the app's and is not kept.

export function createMemoryHistory(initial = '', saved) {
  const restored = restore(saved);
  const entries = restored?.entries ?? [{ path: initial, state: undefined }];
  let index = restored?.index ?? 0;
  const listeners = new Set();

  return {
    read: () => entries[index],
    push(to, state) {
      entries.splice(index + 1, entries.length);
      entries.push({ path: to, state });
      index = entries.length - 1;
    },
    replace(to, state) {
      entries[index] = { path: to, state };
    },
    go(delta) {
      const next = Math.min(Math.max(index + delta, 0), entries.length - 1);
      if (next === index) return;
      const moved = next - index;
      index = next;
      for (const listener of listeners) listener(moved);
    },
    canGoBack: () => index > 0,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    save: () =>
      JSON.stringify({ paths: entries.map((entry) => entry.path), index }),
  };
}

function restore(saved) {
  if (typeof saved !== 'string') return undefined;
  try {
    const { paths, index } = JSON.parse(saved);
    if (
      !Array.isArray(paths) ||
      paths.length === 0 ||
      !paths.every((path) => typeof path === 'string') ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= paths.length
    )
      return undefined;
    return {
      entries: paths.map((path) => ({ path, state: undefined })),
      index,
    };
  } catch {
    return undefined;
  }
}
