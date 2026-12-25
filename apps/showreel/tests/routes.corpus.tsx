/**
 * Every state of the reference app a deep link or a driver can put it in:
 * each route's sample path, every lab (the placeholders too), the scrolled
 * end of each long screen (`?focus=` on its last item) and the overlays a
 * lab opens. Each entry mounts the whole shell, with the navigation chrome
 * its target builds with, the way a host does (design I1, 16).
 *
 * The shape is the verify corpus's (`tests/verify/corpus/index.ts`
 * `CorpusEntry`), so `runOverflowMatrix` runs it as it is, here
 * (tests/unit/overflow.test.tsx) and from verify's corpus (handoff). An entry
 * mounts on whatever profile `applyProfile` put on the scene: the target
 * picks the chrome, a TV target the design size the CLI passes
 * (solid-platform.config.json), and the entry's own focus manager listens
 * to its own key source, never `document`.
 */
import { createComponent, type JSX } from 'solid-js';
import {
  isElementNode,
  rootNode,
  useCapabilities,
  type ElementNode,
} from '@solid-multiplatform/platform';
import {
  focusPath,
  useFocusManager,
} from '@solid-multiplatform/platform/focusManager';
import { activateNode } from '@solid-multiplatform/platform/input';
import type { PlatformTarget } from '@solid-multiplatform/platform/capabilities';
import {
  AppScope,
  HostScope,
} from '../../../packages/platform/src/app/context';
import { createMemoryHistory } from '../../../packages/platform/src/core/history';
import { CorpusKeys } from '../../../packages/platform/tests/verify/corpus/index';
import * as shared from '../src/shell/Chrome';
import * as ios from '../src/shell/Chrome.ios';
import * as desktop from '../src/shell/Chrome.desktop';
import * as tv from '../src/shell/Chrome.tv';
import * as appleTv from '../src/shell/Chrome.apple-tv';
import type { ChromeVariant } from '../src/shell/nav';
import { ShellFrame } from '../src/shell/Shell';
import { routes } from '../src/routes';
import { labs } from '../src/labs/catalog';
import { serviceNames } from '../src/labs/services/table';

/** The Chrome each target builds with (`solid-platform explain <t> shell/Chrome`). */
export const chromeOf: Record<PlatformTarget, ChromeVariant> = {
  web: shared,
  android: shared,
  ios,
  desktop,
  roku: tv,
  'android-tv': tv,
  tizen: tv,
  webos: tv,
  vizio: tv,
  ps4: tv,
  'apple-tv': appleTv,
} as Record<PlatformTarget, ChromeVariant>;

/** TV variants draw in this design space (solid-platform.config.json). */
export const designSize = { width: 1920, height: 1080 };

export interface RouteEntry {
  /** `<path>` or `<path>#<state>`: the key's entry part. */
  id: string;
  owner: 'app';
  /** Every entry has text. */
  text: true;
  /** The path the shell opens. */
  path: string;
  /** The route id it opens. */
  route: string;
  mount(): JSX.Element;
  /** Waits for the route, then puts it in its state. */
  act(): Promise<void>;
}

const settle = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

const byId = (id: string): ElementNode | undefined =>
  rootNode.searchChildrenById(id);

/** Waits until `find()` gives a node (a route's chunk loads in a later task). */
async function until<T>(
  find: () => T | undefined,
  what: string,
  ms = 2000,
): Promise<T> {
  for (let waited = 0; waited < ms; waited += 5) {
    const found = find();
    if (found !== undefined) return found;
    await settle(5);
  }
  throw new Error(what);
}

/** Waits until a node with `id` is mounted. */
export const mounted = (id: string): Promise<ElementNode> =>
  until(() => byId(id), `${id} never mounted`);

/** The first node under the root whose role is `role`. */
function withRole(role: string): ElementNode | undefined {
  const walk = (node: ElementNode): ElementNode | undefined => {
    if ((node as { role?: unknown }).role === role) return node;
    for (const child of node.children)
      if (isElementNode(child)) {
        const found = walk(child);
        if (found !== undefined) return found;
      }
    return undefined;
  };
  return walk(rootNode);
}

/** Waits until `read()` gives the same value three times 10 ms apart, or `maxMs` passes. */
async function still(read: () => number, maxMs = 500): Promise<void> {
  let last = read();
  let same = 0;
  for (let t = 0; t < maxMs && same < 3; t += 10) {
    await settle(10);
    const value = read();
    same = value === last ? same + 1 : 0;
    last = value;
  }
}

/** The scene's laid-out size: how many nodes, and the sum of their boxes. */
function sceneExtent(): number {
  let sum = 0;
  const walk = (node: ElementNode) => {
    sum += 1 + (node.x ?? 0) + (node.y ?? 0) + (node.width ?? 0);
    for (const child of node.children) if (isElementNode(child)) walk(child);
  };
  walk(rootNode);
  return sum;
}

/** Mounts the shell at `path` as the current profile's target builds it. */
function mountShell(path: string): JSX.Element {
  const keys = new CorpusKeys();
  useFocusManager(undefined, keys);
  const target = useCapabilities().target;
  const variant = chromeOf[target] ?? shared;
  const tvFamily = variant === tv || variant === appleTv;
  return createComponent(HostScope.Provider, {
    value: { target, history: createMemoryHistory('/') },
    get children() {
      return createComponent(AppScope.Provider, {
        value: { plugins: {}, designSize: tvFamily ? designSize : undefined },
        get children() {
          return createComponent(ShellFrame, { variant, initial: path });
        },
      });
    },
  });
}

function entry(
  path: string,
  route: string,
  state?: { name: string; act(): Promise<void> },
): RouteEntry {
  return {
    id: state === undefined ? path : path + '#' + state.name,
    owner: 'app',
    text: true,
    path,
    route,
    mount: () => mountShell(path),
    async act() {
      await mounted('screen:' + route);
      // The route's own focus and the reveal it asks for land after it
      // mounts (RouteScroller); then the scene is still.
      await still(sceneExtent);
      // A state the entry names is reached, or the entry says so.
      const focus = new URLSearchParams(path.split('?')[1] ?? '').get('focus');
      if (focus !== null && focusPath()[0]?.id !== focus)
        throw new Error(`${path}: focus is on ${focusPath()[0]?.id}`);
      if (state !== undefined) {
        await state.act();
        await still(sceneExtent);
      }
    },
  };
}

// The last item of each long screen: `?focus=` on it scrolls to the end.
const lastLab = labs[labs.length - 1]!.id;
const lastService = serviceNames[serviceNames.length - 1]!;

export const routeCorpus: readonly RouteEntry[] = [
  // Every route's sample path.
  ...routes.map((def) => entry(def.sample, String(def.id))),
  // Every lab, built or not, and one that does not exist.
  ...labs
    .map((lab) => '/lab/' + lab.id)
    .filter((path) => !routes.some((def) => def.sample === path))
    .map((path) => entry(path, 'lab')),
  entry('/lab/nothing', 'lab'),
  // The end of each long screen.
  entry('/labs?focus=labs.' + lastLab, 'labs'),
  entry('/lab/diagnostics?focus=diagnostics.art.640.card', 'lab'),
  entry('/lab/services?focus=services.' + lastService, 'lab'),
  entry('/lab/input?focus=input.rows.0', 'lab'),
  // What a lab opens and fills in.
  entry('/lab/input', 'lab', {
    name: 'context-menu',
    async act() {
      activateNode(await mounted('input.context'));
      await until(() => withRole('menu'), 'the context menu never opened');
    },
  }),
  entry('/lab/services', 'lab', {
    name: 'probed',
    async act() {
      activateNode(await mounted('services.run'));
      // Every row has run: none still reads `not run`.
      await until(
        () =>
          serviceNames.every(
            (name) => !byId('services.' + name)?.ariaLabel?.endsWith('not run'),
          )
            ? true
            : undefined,
        'a row never ran',
      );
    },
  }),
];
