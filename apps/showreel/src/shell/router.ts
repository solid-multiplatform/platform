/**
 * The app's navigation over the framework's screen history (design 6): the
 * host's history stays the source of truth, Back restores focus by key, and
 * the route is the state. `go` pushes, `setQuery` replaces, a tab switch
 * replaces the stack with that tab's remembered path and focused id (a
 * documented simplification of per-tab stacks until the framework has a
 * navigation stack). `?focus=<id>` focuses that id once the route mounts.
 */
import {
  createComponent,
  createContext,
  createEffect,
  createMemo,
  onCleanup,
  untrack,
  useContext,
  type Accessor,
  type JSX,
} from 'solid-js';
import {
  HostScope,
  createScreenHistory,
} from '@solid-multiplatform/platform/app';
import { createMemoryHistory } from '@solid-multiplatform/platform/host';
import { focusPath } from '@solid-multiplatform/platform/focusManager';
import { matchRoute } from '@solid-multiplatform/platform/routes';
import type { ElementNode } from '@solid-multiplatform/platform';
import { routes as appRoutes, type RouteDef, type TabId } from '../routes';

export interface RouteMatch {
  def: RouteDef;
  /** The full path, query included. */
  path: string;
  params: Readonly<Record<string, string>>;
  query: Readonly<Record<string, string>>;
}

export interface Router {
  current: Accessor<RouteMatch>;
  /** How many entries are below the current one. */
  depth(): number;
  status(): 'ready' | 'restoring' | 'error';
  /** The tab the current route belongs to. */
  activeTab(): TabId | undefined;
  go(path: string): void;
  replace(path: string): void;
  back(): void;
  /**
   * Switch tab: to the tab's remembered path and focus, or to its root when
   * it has none or `root` is set.
   */
  tab(id: TabId, root?: boolean): void;
  /** Change the query in place (`undefined` removes a key). */
  setQuery(patch: Readonly<Record<string, string | undefined>>): void;
  /**
   * Called by the route's scroller once it is mounted: focuses the id the
   * route asked for (`?focus=`, or the tab's remembered focus), else the
   * content, unless the route was chosen in the chrome with a key: focus
   * then stays on the chrome, as on a TV's rail or tab bar.
   */
  mounted(root: ElementNode): void;
  /**
   * Called by the outlet when it goes away with its chrome (the window
   * crossed into or out of the compact class): the route mounts again in
   * the new chrome, focused where it was.
   */
  unmounted(): void;
  /**
   * Resolves once the current route's content is in the scene and has its
   * focus: at once when it is, later while its module loads or the chrome
   * is being swapped. Also when the app goes away.
   */
  whenMounted(): Promise<void>;
}

export interface RouterOptions {
  routes?: readonly RouteDef[];
  /** The path to start on; the host's location when omitted. */
  initial?: string;
  /** What Back does at the root: `confirm-exit` on a remote. */
  onBackEmpty?: 'exit' | 'confirm-exit';
}

const RouterContext = createContext<Router>();

export function useRouter(): Router {
  const router = useContext(RouterContext);
  if (router === undefined) throw new Error('useRouter needs <RouterProvider>');
  return router;
}

/** Splits `/a/b?one=1&two=2` into its path and decoded query. */
export function splitPath(path: string): {
  pathname: string;
  query: Record<string, string>;
} {
  const at = path.indexOf('?');
  const pathname = (at < 0 ? path : path.slice(0, at)) || '/';
  const query: Record<string, string> = {};
  if (at >= 0) {
    for (const part of path.slice(at + 1).split('&')) {
      if (part === '') continue;
      const eq = part.indexOf('=');
      const key = decodeURIComponent(eq < 0 ? part : part.slice(0, eq));
      query[key] = eq < 0 ? '' : decodeURIComponent(part.slice(eq + 1));
    }
  }
  return { pathname, query };
}

export function joinPath(
  pathname: string,
  query: Readonly<Record<string, string>>,
): string {
  const parts = Object.keys(query).map(
    (key) => encodeURIComponent(key) + '=' + encodeURIComponent(query[key]!),
  );
  return parts.length === 0 ? pathname : pathname + '?' + parts.join('&');
}

/** The route a path opens, or the first route (Home) for an unknown path. */
export function matchPath(
  path: string,
  table: readonly RouteDef[] = appRoutes,
): RouteMatch {
  const { pathname, query } = splitPath(path);
  for (const def of table) {
    const params = matchRoute(def.pattern, pathname);
    if (params !== null)
      return {
        def,
        path,
        params: params as Record<string, string>,
        query,
      };
  }
  return { def: table[0]!, path: table[0]!.sample, params: {}, query: {} };
}

/**
 * Provides the router to the shell. A host without a history of its own
 * (a test, a host that has not wired one) gets an in-memory one here, so Back
 * works the same everywhere.
 */
export function RouterProvider(
  props: RouterOptions & { children: JSX.Element },
): JSX.Element {
  const host = useContext(HostScope);
  const history = host?.history ?? createMemoryHistory(props.initial ?? '/');
  return createComponent(HostScope.Provider, {
    value: { ...host, history },
    get children() {
      // Untracked: the provider resolves its children in a computation, and
      // the router reads and resets the history as it starts. Tracked, the
      // reset of a deep link would build the whole shell a second time.
      const router = untrack(() => createRouter(props));
      return createComponent(RouterContext.Provider, {
        value: router,
        get children() {
          return props.children;
        },
      });
    },
  });
}

/**
 * Selects `node` in each container from it up to `root`, as focus arriving
 * there would (each Row or Column scrolls to its new selection), without
 * moving focus. It stops at `root`: the frame above it keeps the selection
 * of the chrome that has focus.
 */
function selectWithin(root: ElementNode, node: ElementNode): void {
  let child = node;
  for (let at = node.parent; at !== undefined; at = at.parent) {
    const last = at.selected;
    const index = at.children.indexOf(child);
    if (typeof last === 'number' && index >= 0 && index !== last) {
      at.selected = index;
      const changed = (at as { onSelectedChanged?: unknown }).onSelectedChanged;
      if (typeof changed === 'function')
        changed.call(at, index, at, child, last);
    }
    if (at === root) return;
    child = at;
  }
}

function createRouter(options: RouterOptions): Router {
  const table = options.routes ?? appRoutes;
  const history = createScreenHistory<undefined>({
    capture: () => undefined,
    restore: () => undefined,
    fallbackPath: '/',
    onBackEmpty: options.onBackEmpty ?? 'exit',
  });
  onCleanup(() => history.dispose());

  // The id to focus when the next route mounts, and each tab's last place.
  let focusTarget: string | undefined;
  let keepChromeFocus = false;
  const memory = new Map<TabId, { path: string; focus?: string }>();
  // The mounted route's root, and the id that last had focus inside it: a
  // tab switch made in the chrome (a tap or Enter on a destination moves
  // focus there first) must remember the place in the content, not the
  // destination. Updated when focus moves, never otherwise.
  let routeRoot: ElementNode | undefined;
  // The match whose content is mounted, and who waits for the current one's.
  let shown: RouteMatch | undefined;
  let waiting: (() => void)[] = [];
  const arrived = () => {
    const resolve = waiting;
    waiting = [];
    for (const done of resolve) done();
  };
  onCleanup(arrived);
  let contentFocus: string | undefined;
  createEffect(() => {
    const path = focusPath();
    if (routeRoot === undefined) return;
    const at = path.indexOf(routeRoot);
    for (let i = 0; i <= at; i++) {
      const id = path[i]!.id;
      if (typeof id === 'string' && id !== '') {
        contentFocus = id;
        return;
      }
    }
  });

  const current = createMemo(() => matchPath(history.current().path, table));
  // Each entry's depth by its id: the host can move the stack itself (a
  // browser Back, a remote's Back through the dispatcher), so the depth is
  // looked up from the entry that is current. An entry this router did not
  // make (the host navigated around it) is a root.
  const levels = new Map<string, number>([[history.current().id, 0]]);
  const depth = () => levels.get(history.current().id) ?? 0;
  const arm = (path: string) => {
    focusTarget = splitPath(path).query['focus'];
    keepChromeFocus = false;
  };
  const level = (value: number) => {
    levels.set(history.current().id, value);
  };
  if (
    options.initial !== undefined &&
    options.initial !== history.current().path
  ) {
    history.reset(options.initial);
    levels.clear();
    level(0);
  }
  arm(history.current().path);

  return {
    current,
    depth,
    status: () => history.status().phase,
    activeTab: () => current().def.tab,
    go(path) {
      arm(path);
      const below = depth() + 1;
      history.push(path);
      level(below);
    },
    replace(path) {
      arm(path);
      const at = depth();
      history.replace(path);
      level(at);
    },
    back() {
      if (history.canGoBack()) history.back();
    },
    tab(id, toRoot) {
      const from = current().def.tab;
      if (from !== undefined)
        memory.set(from, { path: current().path, focus: contentFocus });
      if (toRoot) memory.delete(id);
      const remembered = memory.get(id);
      keepChromeFocus = focusPath().some((node) => node.id === 'nav');
      const root = table.find(
        (def) => def.tab === id && !def.pattern.includes(':'),
      );
      const path = remembered?.path ?? root?.sample ?? '/';
      history.reset(path);
      levels.clear();
      level(0);
      focusTarget = remembered?.focus ?? splitPath(path).query['focus'];
    },
    setQuery(patch) {
      const { pathname, query } = splitPath(current().path);
      const next: Record<string, string> = { ...query };
      for (const key of Object.keys(patch)) {
        const value = patch[key];
        if (value === undefined) delete next[key];
        else next[key] = value;
      }
      const at = depth();
      history.replace(joinPath(pathname, next));
      level(at);
    },
    mounted(root) {
      const id = focusTarget;
      const stay = keepChromeFocus;
      focusTarget = undefined;
      keepChromeFocus = false;
      routeRoot = root;
      contentFocus = undefined;
      shown = current();
      arrived();
      const node =
        id === undefined
          ? undefined
          : root.id === id
            ? root
            : root.searchChildrenById(id);
      if (stay) {
        // Focus stays on the chrome; the content shows its place, and
        // moving into it lands there.
        if (node !== undefined) selectWithin(root, node);
        return;
      }
      if (node !== undefined) node.setFocus();
      else root.setFocus();
    },
    unmounted() {
      focusTarget ??= contentFocus;
      // Focus kept on the chrome goes away with it: the content takes it.
      keepChromeFocus = false;
      shown = undefined;
    },
    whenMounted: () =>
      shown === current()
        ? Promise.resolve()
        : new Promise<void>((resolve) => waiting.push(resolve)),
  };
}
