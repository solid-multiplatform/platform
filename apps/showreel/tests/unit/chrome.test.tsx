/**
 * Which navigation chrome each platform family shows at each size (design
 * 4.3), and that the chrome and the route stay inside the viewport less the
 * safe area. Each Chrome variant is imported directly: vitest does not run
 * the CLI's variant selection (`solid-platform explain <target> shell/Chrome`
 * shows it).
 */
import * as v from 'vitest';
import * as shared from '../../src/shell/Chrome';
import * as ios from '../../src/shell/Chrome.ios';
import * as desktop from '../../src/shell/Chrome.desktop';
import * as tv from '../../src/shell/Chrome.tv';
import * as appleTv from '../../src/shell/Chrome.apple-tv';
import type { ChromeVariant } from '../../src/shell/nav';
import { Button } from '@solid-multiplatform/platform/app';
import { lazy } from '@solid-multiplatform/platform/primitives';
import { RouteScroller } from '../../src/shell/RouteScroller';
import { useRouter, type Router } from '../../src/shell/router';
import type { RouteDef } from '../../src/routes';
import {
  findById,
  type Rect,
  type SnapNode,
} from '../../src/automation/snapshot';
import {
  applyProfile,
  safeAreaOf,
} from '../../../../packages/platform/tests/verify/profiles';
import {
  inside,
  mountShell,
  profile,
  safeRect,
  setKeyboard,
  settle,
  until,
  type Mounted,
  type Profile,
} from './harness';

type Kind =
  | { nav: 'tab-bar'; height: number }
  | { nav: 'rail'; width: number }
  | { nav: 'top-tabs'; height: number; top: number };

interface Case {
  variant: ChromeVariant;
  name: string;
  profile: Profile;
  expect: Kind;
}

/** A verify profile as another target of the same size would report it. */
const as = (id: Parameters<typeof profile>[0], over: Partial<Profile>) => ({
  ...profile(id),
  ...over,
});

const tabBar = (height: number): Kind => ({ nav: 'tab-bar', height });
const rail = (width: number): Kind => ({ nav: 'rail', width });

const cases: Case[] = [
  // iOS keeps the bottom tab bar in both orientations and on iPad (49 pt).
  ...(
    [
      'phone-se',
      'phone',
      'phone-max',
      'phone-landscape',
      'tablet',
      'tablet-air',
      'tablet-landscape',
    ] as const
  ).map((id) => ({
    variant: ios,
    name: 'ios',
    profile: profile(id),
    expect: tabBar(49),
  })),
  // Material 3: bar when compact, rail when medium, labelled rail when expanded.
  ...(['android-phone', 'android-phone-gesture'] as const).map((id) => ({
    variant: shared,
    name: 'shared',
    profile: profile(id),
    expect: tabBar(80),
  })),
  {
    variant: shared,
    name: 'shared',
    profile: as('tablet', {
      target: 'android',
      safe: safeAreaOf(profile('android-phone')),
    }),
    expect: rail(80),
  },
  ...(['desktop-odd', 'desktop-large'] as const).map((id) => ({
    variant: shared,
    name: 'shared',
    profile: profile(id),
    expect: rail(240),
  })),
  // Desktop: compact pane below the expanded width class, open pane at it;
  // desktop-small has the framework's title bar above the screen.
  ...(['desktop-narrow', 'desktop-small'] as const).map((id) => ({
    variant: desktop,
    name: 'desktop',
    profile: profile(id),
    expect: rail(48),
  })),
  {
    variant: desktop,
    name: 'desktop',
    profile: profile('desktop'),
    expect: rail(320),
  },
  {
    variant: desktop,
    name: 'desktop',
    profile: as('desktop-large', { target: 'desktop' }),
    expect: rail(320),
  },
  // TV: the icon rail at every size.
  ...(['tv-720', 'tv-1080', 'tv-1080-android', 'tv-4k'] as const).map((id) => ({
    variant: tv,
    name: 'tv',
    profile: profile(id),
    expect: rail(96),
  })),
  // tvOS: the top tab bar, with the safe area the host publishes for
  // overscan (60 pt top and bottom, 80 pt at the sides: HIG, Layout).
  {
    variant: appleTv,
    name: 'apple-tv',
    profile: profile('tv-1080-apple'),
    expect: { nav: 'top-tabs', height: 68, top: 46 },
  },
  {
    variant: appleTv,
    name: 'apple-tv',
    profile: as('tv-1080-apple', {
      safe: { top: 60, right: 80, bottom: 60, left: 80 },
    }),
    expect: { nav: 'top-tabs', height: 68, top: 46 },
  },
];

const remote = new Set<ChromeVariant>([tv, appleTv]);
const tabs = ['home', 'browse', 'search', 'library', 'settings'];

/**
 * The box the shell lays out in, in root units. Under a design scale the
 * DOM backend's positions ignore the scale (no `getWorldBounds` there), so
 * the check is made in the screen's own design space instead: relative to
 * the Screen's column, whose box the framework computes from the viewport
 * less the safe area.
 */
function frame(mounted: Mounted, profile: Profile, scaled: boolean) {
  if (!scaled) return { box: safeRect(profile), at: (r: Rect) => r };
  const screen = mounted.node('shell')!;
  const [x, y] = screen.rect;
  return {
    box: [0, 0, screen.rect[2], screen.rect[3]] as Rect,
    at: (r: Rect): Rect => [r[0] - x, r[1] - y, r[2], r[3]],
  };
}

const near = (a: number, b: number) => Math.abs(a - b) < 0.5;

v.describe('the chrome of each platform family at each size', () => {
  for (const c of cases) {
    v.test(
      `${c.name} at ${c.profile.id} (${c.profile.width}x${c.profile.height}, ${c.profile.target}, safe ${Object.values(c.profile.safe).join('/')})`,
      async () => {
        const mounted = mountShell(c.variant, { profile: c.profile });
        try {
          await until(() => mounted.node('screen:home') !== undefined);
          const snap = mounted.snap();
          const byId = (id: string) => snap.find((n) => n.id === id);
          const scaled = c.profile.family === 'tv' && c.profile.width !== 1920;
          const { box, at } = frame(mounted, c.profile, scaled);
          const nav = at(byId('nav')!.rect);
          const content = at(byId('screen:home')!.rect);

          // The expected component, where the platform reference puts it.
          if (c.expect.nav === 'tab-bar') {
            // Its surface reaches the bottom of the screen; its destinations
            // are the platform's height, above the home indicator.
            const below = safeAreaOf(c.profile).bottom;
            v.expect(near(nav[3], c.expect.height + below)).toBe(true);
            v.expect(near(nav[2], box[2])).toBe(true);
            v.expect(near(nav[1] + nav[3], c.profile.height)).toBe(true);
            const item = at(byId('nav.home')!.rect);
            v.expect(near(item[3], c.expect.height)).toBe(true);
            v.expect(near(item[1] + item[3], box[1] + box[3])).toBe(true);
            v.expect(content[1] + content[3]).toBeLessThanOrEqual(
              nav[1] + 0.01,
            );
          } else if (c.expect.nav === 'rail') {
            v.expect(near(nav[2], c.expect.width)).toBe(true);
            v.expect(near(nav[0], box[0])).toBe(true);
            v.expect(near(nav[3], box[3])).toBe(true);
            v.expect(content[0]).toBeGreaterThanOrEqual(nav[0] + nav[2] - 0.01);
          } else {
            // Where the system puts it: from the top of the screen, whatever
            // the top inset; the content starts below it and below the inset.
            v.expect(near(nav[3], c.expect.height)).toBe(true);
            v.expect(near(nav[1], c.expect.top)).toBe(true);
            v.expect(content[1]).toBeGreaterThanOrEqual(nav[1] + nav[3] - 0.01);
          }

          // Every destination and the route are inside the safe box.
          for (const tab of tabs)
            v.expect(byId('nav.' + tab), 'nav.' + tab).toBeDefined();
          const checked = snap.filter(
            (n: SnapNode) =>
              n.id.startsWith('nav.') || n.id.startsWith('screen:'),
          );
          v.expect(checked.length).toBeGreaterThanOrEqual(tabs.length + 1);
          // A top bar the system places inside the top inset is checked
          // against the other three edges.
          const navBox: Rect =
            c.expect.nav === 'top-tabs'
              ? [box[0], 0, box[2], box[1] + box[3]]
              : box;
          for (const n of checked)
            v.expect(
              inside(at(n.rect), n.id.startsWith('nav.') ? navBox : box),
              `${n.id} ${at(n.rect)} in ${box}`,
            ).toBe(true);
          v.expect(content[2]).toBeGreaterThan(0);
          v.expect(content[3]).toBeGreaterThan(0);

          // A remote has its own Back: no Back control on screen.
          if (remote.has(c.variant))
            v.expect(snap.filter((n) => n.id.endsWith('.back'))).toEqual([]);
        } finally {
          mounted.dispose();
        }
      },
    );
  }
});

// Where the bar then sits follows the Screen's box once a child's size
// follows its parent's (layout:constraints); its own height follows now.
v.test(
  'with the keyboard open the tab bar adds no inset of its own',
  async () => {
    const p = profile('phone');
    const mounted = mountShell(ios, { profile: p });
    try {
      await until(() => mounted.node('screen:home') !== undefined);
      setKeyboard(p, 336);
      await settle(20);
      v.expect(near(mounted.node('nav')!.rect[3], 49)).toBe(true);
      setKeyboard(p, 0);
      await settle(20);
      v.expect(near(mounted.node('nav')!.rect[3], 49 + p.safe.bottom)).toBe(
        true,
      );
    } finally {
      mounted.dispose();
    }
  },
);

/**
 * The shell follows the window: a phone turned to landscape keeps its tab
 * bar at the bottom of the screen, a desktop window made smaller keeps the
 * rail and the route inside it. A child's size is fixed when it is created
 * and no layout re-runs when the viewport changes (core-engine-v04, layout
 * track), so today the frame keeps its first size. These fail until that
 * lands; then they pass and must become plain tests.
 */
async function resized(
  variant: ChromeVariant,
  from: Profile,
  to: Profile,
): Promise<void> {
  const mounted = mountShell(variant, { profile: from });
  let restore: (() => void) | undefined;
  try {
    await until(() => mounted.node('screen:home') !== undefined);
    restore = applyProfile(to);
    await settle(30);
    const box = safeRect(to);
    const nav = mounted.node('nav')!.rect;
    for (const id of ['frame', 'screen:home', 'nav.home', 'nav.settings']) {
      const n = mounted.node(id)!;
      const bound: Rect = id === 'frame' ? [0, 0, to.width, to.height] : box;
      v.expect(inside(n.rect, bound), `${id} ${n.rect} in ${bound}`).toBe(true);
    }
    if (variant === ios)
      v.expect(near(nav[1] + nav[3], to.height), `nav ${nav}`).toBe(true);
    else {
      v.expect(near(nav[3], box[3]), `nav ${nav}`).toBe(true);
      const content = mounted.node('screen:home')!.rect;
      v.expect(near(content[0], nav[0] + nav[2]), `content ${content}`).toBe(
        true,
      );
    }
  } finally {
    restore?.();
    mounted.dispose();
  }
}

v.test.fails('core-engine-v04: a phone turned to landscape', () =>
  resized(ios, profile('phone'), profile('phone-landscape')),
);

// Narrower than the expanded class: the pane collapses to 48 in place, and
// the content, laid out beside the open pane, stays where it was.
v.test.fails('core-engine-v04: a desktop window narrowed past 960', () =>
  resized(desktop, profile('desktop'), profile('desktop-small')),
);

v.test.fails('core-engine-v04: a desktop window made smaller', () =>
  resized(
    desktop,
    { ...profile('desktop-large'), target: 'desktop' },
    profile('desktop'),
  ),
);

/**
 * The shared chrome is two trees (a rail beside the route, a tab bar under
 * it): crossing into the compact class mounts the route again in the other
 * one, and focus comes back to the control that had it.
 */
v.test('web: rail to tab bar keeps the focused control', async () => {
  const from = { ...profile('desktop'), target: 'web' as const };
  const mounted = mountShell(shared, {
    profile: from,
    initial: '/lab/input',
  });
  let restore: (() => void) | undefined;
  try {
    await until(() => mounted.node('input.trailer') !== undefined, 200);
    findById('input.trailer')!.setFocus();
    await until(() => mounted.node('input.trailer')?.focused === true);
    v.expect(mounted.node('nav')!.rect[3]).toBe(from.height);
    restore = applyProfile({ ...profile('phone'), target: 'web' });
    await until(() => mounted.node('nav')?.rect[2] === 390, 200);
    await until(() => mounted.node('input.trailer')?.focused === true, 200);
  } finally {
    restore?.();
    mounted.dispose();
  }
});

// The window crossing the breakpoint again and again, and while a route's
// module is still loading: there is one route in the scene, and focus on it.
v.test('web: swaps in a burst, and one while a route loads', async () => {
  let router: Router | undefined;
  const screen = (id: string) => () => {
    router = useRouter();
    return (
      <RouteScroller id={'screen:' + id}>
        <Button id={id + '.one'}>One</Button>
        <Button id={id + '.two'}>Two</Button>
      </RouteScroller>
    );
  };
  const routes: RouteDef[] = [
    {
      id: 'home',
      pattern: '/',
      tab: 'home',
      title: 'home',
      sample: '/',
      component: screen('home'),
    },
    {
      id: 'browse',
      pattern: '/browse',
      tab: 'browse',
      title: 'browse',
      sample: '/browse',
      component: lazy(
        () =>
          new Promise<{ default: ReturnType<typeof screen> }>((resolve) =>
            setTimeout(() => resolve({ default: screen('browse') }), 100),
          ),
      ),
    },
  ];
  const wide = { ...profile('desktop'), target: 'web' as const };
  const narrow = { ...profile('phone'), target: 'web' as const };
  const mounted = mountShell(shared, { profile: wide, routes });
  const restore: (() => void)[] = [];
  try {
    await until(() => mounted.node('home.one')?.focused === true);
    findById('home.two')!.setFocus();
    await until(() => mounted.node('home.two')?.focused === true);
    for (let i = 0; i < 7; i++) {
      restore.push(applyProfile(i % 2 === 0 ? narrow : wide));
      if (i > 3) await settle(1);
    }
    await until(() => mounted.node('home.two')?.focused === true, 100);
    v.expect(mounted.snap().filter((n) => n.id === 'screen:home')).toHaveLength(
      1,
    );

    // Chosen in the tab bar with a key, so focus stays there; then the bar
    // goes away before the route arrives.
    findById('nav.browse')!.setFocus();
    await until(() => mounted.node('nav.browse')?.focused === true);
    router!.tab('browse');
    await settle(5);
    restore.push(applyProfile(wide));
    await until(() => mounted.node('browse.one')?.focused === true, 200);
  } finally {
    while (restore.length > 0) restore.pop()!();
    mounted.dispose();
  }
});
