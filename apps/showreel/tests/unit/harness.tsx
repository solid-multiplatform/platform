/**
 * Mounting the shell in jsdom on the DOM backend. Vitest does not run the
 * CLI's variant selection, so a test imports the Chrome variant it means
 * and mounts it as the shell would. Each mount sets the target and the
 * viewport and puts them back when disposed.
 */
import * as v from 'vitest';
import { createComponent, type JSX } from 'solid-js';
import * as lng from '@solid-multiplatform/platform';
import { useFocusManager } from '@solid-multiplatform/platform/focusManager';
import { renderer } from '../../../../packages/platform/tests/setup';
import {
  AppScope,
  HostScope,
} from '../../../../packages/platform/src/app/context';
import { updateViewport } from '../../../../packages/platform/src/sdk/viewport';
import { createMemoryHistory } from '../../../../packages/platform/src/core/history';
import {
  applyProfile,
  profile,
  safeAreaOf,
  type Profile,
} from '../../../../packages/platform/tests/verify/profiles';
import { ShellFrame } from '../../src/shell/Shell';
import { Showreel } from '../../src/app';
import { parseLaunch } from '../../src/automation/launch';
import { readLines } from '../../src/automation/protocol';
import type { ChromeVariant } from '../../src/shell/nav';
import type { RouteDef } from '../../src/routes';
import {
  snapshot,
  type Rect,
  type SnapNode,
} from '../../src/automation/snapshot';

export { profile, type Profile };

/** TV variants draw in this design space (solid-platform.config.json). */
export const designSize = { width: 1920, height: 1080 };

export const settle = (ms = 10) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Waits until `check` holds (lazy routes load in a later task): at least 3 s,
 * which importing a route can take on a loaded machine.
 */
export async function until(check: () => boolean, tries = 600): Promise<void> {
  for (let i = 0; i < tries && !check(); i++) await settle(5);
  if (!check()) throw new Error('timed out waiting for the scene');
}

/** Waits until `read` returns the same value twice running (a scroll's transition ended). */
export async function still(read: () => unknown, tries = 200): Promise<void> {
  let last = JSON.stringify(read());
  for (let i = 0; i < tries; i++) {
    await settle(20);
    const next = JSON.stringify(read());
    if (next === last) return;
    last = next;
  }
  throw new Error('the scene never came to rest');
}

export interface Mounted {
  dispose(): void;
  snap(): SnapNode[];
  node(id: string): SnapNode | undefined;
}

/**
 * Opens (height > 0) or closes the software keyboard on the profile the
 * scene is shown at, as a host reports it.
 */
export function setKeyboard(p: Profile, height: number): void {
  updateViewport({
    width: p.width,
    height: p.height,
    scale: 1,
    safeArea: p.safe,
    insets: p.insets ?? {},
    keyboard: { height },
    reducedMotion: false,
  });
}

/** Mounts `app` as a host would: focus manager, host scope and app scope. */
export function mount(
  app: () => JSX.Element,
  options: {
    profile: Profile;
    host?: Record<string, unknown>;
  },
): Mounted {
  const restore = applyProfile(options.profile);
  const before = lng.rootNode.children.slice();
  const stop = renderer.render(() => {
    useFocusManager();
    return createComponent(HostScope.Provider, {
      value: {
        target: options.profile.target,
        history: createMemoryHistory('/'),
        ...options.host,
      },
      get children() {
        return createComponent(AppScope.Provider, {
          value: {
            plugins: {},
            designSize:
              options.profile.family === 'tv' ? designSize : undefined,
          },
          get children() {
            return app();
          },
        });
      },
    });
  });
  const snap = () => snapshot();
  return {
    dispose() {
      stop();
      for (const child of lng.rootNode.children.slice()) {
        if (before.includes(child)) continue;
        lng.rootNode.removeChild(child);
        if (lng.isElementNode(child)) child.destroy();
      }
      restore();
    },
    snap,
    node: (id) => snap().find((entry) => entry.id === id),
  };
}

/** Mounts the shell with one Chrome variant. */
export function mountShell(
  variant: ChromeVariant,
  options: {
    profile: Profile;
    initial?: string;
    routes?: readonly RouteDef[];
    host?: Record<string, unknown>;
  },
): Mounted {
  return mount(
    () =>
      createComponent(ShellFrame, {
        variant,
        initial: options.initial,
        routes: options.routes,
      }),
    options,
  );
}

/** `inner` lies within `outer` (to a hundredth of a unit). */
export function inside(inner: Rect, outer: Rect): boolean {
  const e = 0.01;
  return (
    inner[0] >= outer[0] - e &&
    inner[1] >= outer[1] - e &&
    inner[0] + inner[2] <= outer[0] + outer[2] + e &&
    inner[1] + inner[3] <= outer[1] + outer[3] + e
  );
}

/** The viewport less the safe area the profile publishes, in root units. */
export function safeRect(p: Profile): Rect {
  const s = safeAreaOf(p);
  return [
    s.left,
    s.top,
    p.width - s.left - s.right,
    p.height - s.top - s.bottom,
  ];
}

export interface Line {
  kind: string;
  body: Record<string, unknown>;
}

/**
 * Mounts the whole app with `query` as its launch (at `at`, the phone by
 * default) and collects its protocol lines.
 */
export function launch(query: string, at: Profile = profile('phone')) {
  const lines: string[] = [];
  const spy = v.vi
    .spyOn(console, 'log')
    .mockImplementation((...args: unknown[]) => {
      if (typeof args[0] === 'string' && args[0].startsWith('APP_'))
        lines.push(args[0]);
    });
  const mounted = mount(
    () => createComponent(Showreel, { launch: parseLaunch(query) }),
    { profile: at },
  );
  const read = (): Line[] =>
    readLines(lines).map((line) => {
      const space = line.indexOf(' ');
      return {
        kind: line.slice(0, space),
        body: JSON.parse(line.slice(space + 1)) as Record<string, unknown>,
      };
    });
  let mountedNow = true;
  /** Unmounts the app and keeps reading the console. */
  const unmount = () => {
    if (mountedNow) mounted.dispose();
    mountedNow = false;
  };
  return {
    read,
    done: () => read().find((line) => line.kind === 'APP_DONE'),
    unmount,
    mounted,
    dispose() {
      unmount();
      spy.mockRestore();
    },
  };
}
