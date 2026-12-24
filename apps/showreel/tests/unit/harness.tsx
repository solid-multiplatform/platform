/**
 * Mounting the shell in jsdom on the DOM backend. Vitest does not run the
 * CLI's variant selection, so a test imports the Chrome variant it means
 * and mounts it as the shell would. Each mount sets the target and the
 * viewport and puts them back when disposed.
 */
import { createComponent, type JSX } from 'solid-js';
import * as lng from '@solid-multiplatform/platform';
import { useFocusManager } from '@solid-multiplatform/platform/focusManager';
import type { PlatformTarget } from '@solid-multiplatform/platform/capabilities';
import { renderer } from '../../../../packages/platform/tests/setup';
import {
  AppScope,
  HostScope,
} from '../../../../packages/platform/src/app/context';
import { setCapabilities } from '../../../../packages/platform/src/sdk/capabilities';
import {
  updateViewport,
  zeroInsets,
} from '../../../../packages/platform/src/sdk/viewport';
import { createMemoryHistory } from '../../../../packages/platform/src/core/history';
import { ShellFrame } from '../../src/shell/Shell';
import type { ChromeVariant } from '../../src/shell/nav';
import type { RouteDef } from '../../src/routes';
import {
  snapshot,
  type Rect,
  type SnapNode,
} from '../../src/automation/snapshot';

export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface Profile {
  name: string;
  width: number;
  height: number;
  target: PlatformTarget;
  safeArea: Insets;
}

const none: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
const p = (
  name: string,
  width: number,
  height: number,
  target: PlatformTarget,
  safeArea: Insets = none,
): Profile => ({ name, width, height, target, safeArea });

/**
 * The sizes of design 4.3, local until app-u03 replaces them with verify's
 * PROFILES. Safe areas are the devices' own: iPhone SE (status bar), iPhone
 * 15 (Dynamic Island and home indicator, in both orientations), a Pixel's
 * status and gesture bars, an iPad's.
 */
export const profiles = {
  phoneSe: p('phone-se', 375, 667, 'ios', { ...none, top: 20 }),
  phone: p('phone', 390, 844, 'ios', {
    top: 47,
    right: 0,
    bottom: 34,
    left: 0,
  }),
  phoneLandscape: p('phone-landscape', 844, 390, 'ios', {
    top: 0,
    right: 47,
    bottom: 21,
    left: 47,
  }),
  tablet: p('tablet', 820, 1180, 'ios', { ...none, top: 24, bottom: 20 }),
  androidPhone: p('android-phone', 412, 915, 'android', {
    ...none,
    top: 24,
    bottom: 24,
  }),
  androidTablet: p('android-tablet', 800, 1280, 'android', {
    ...none,
    top: 24,
    bottom: 24,
  }),
  desktopSmall: p('desktop-small', 800, 600, 'desktop'),
  desktopNarrow: p('desktop-narrow', 480, 900, 'desktop'),
  desktopOdd: p('desktop-odd', 1003, 631, 'web'),
  desktop: p('desktop', 1280, 720, 'desktop'),
  desktopUltrawide: p('desktop-ultrawide', 3440, 1440, 'desktop'),
  tv720: p('tv-720', 1280, 720, 'roku'),
  tv1080: p('tv-1080', 1920, 1080, 'tizen'),
  tv4k: p('tv-4k', 3840, 2160, 'android-tv'),
  appleTv: p('apple-tv', 1920, 1080, 'apple-tv'),
} satisfies Record<string, Profile>;

/** TV variants draw in this design space (solid-platform.config.json). */
export const designSize = { width: 1920, height: 1080 };

export const settle = (ms = 10) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Waits until `check` holds (lazy routes load in a later task). */
export async function until(check: () => boolean, tries = 50): Promise<void> {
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

export function applyProfile(profile: Profile, keyboardInset = 0): void {
  setCapabilities(profile.target);
  updateViewport(
    {
      width: profile.width,
      height: profile.height,
      scale: 1,
      safeArea: profile.safeArea,
      keyboardInset,
      reducedMotion: false,
    },
    null,
  );
}

export function resetProfile(): void {
  setCapabilities('web');
  updateViewport(
    {
      width: 1920,
      height: 1080,
      scale: 1,
      safeArea: zeroInsets,
      keyboardInset: 0,
      reducedMotion: false,
    },
    null,
  );
}

/** Mounts `app` as a host would: focus manager, host scope and app scope. */
export function mount(
  app: () => JSX.Element,
  options: {
    profile: Profile;
    tv?: boolean;
    host?: Record<string, unknown>;
  },
): Mounted {
  applyProfile(options.profile);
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
            designSize: options.tv ? designSize : undefined,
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
      resetProfile();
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
    tv?: boolean;
    initial?: string;
    routes?: readonly RouteDef[];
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

/** The viewport less the safe area, in root units. */
export function safeRect(profile: Profile): Rect {
  const s = profile.safeArea;
  return [
    s.left,
    s.top,
    profile.width - s.left - s.right,
    profile.height - s.top - s.bottom,
  ];
}
