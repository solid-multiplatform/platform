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
import type { Rect, SnapNode } from '../../src/automation/snapshot';
import {
  applyProfile,
  inside,
  mountShell,
  profiles,
  safeRect,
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
  tv?: boolean;
}

const cases: Case[] = [
  // iOS keeps the bottom tab bar in both orientations and on iPad (49 pt).
  {
    variant: ios,
    name: 'ios',
    profile: profiles.phoneSe,
    expect: { nav: 'tab-bar', height: 49 },
  },
  {
    variant: ios,
    name: 'ios',
    profile: profiles.phone,
    expect: { nav: 'tab-bar', height: 49 },
  },
  {
    variant: ios,
    name: 'ios',
    profile: profiles.phoneLandscape,
    expect: { nav: 'tab-bar', height: 49 },
  },
  {
    variant: ios,
    name: 'ios',
    profile: profiles.tablet,
    expect: { nav: 'tab-bar', height: 49 },
  },
  // Material 3: bar when compact, rail when medium, labelled rail when expanded.
  {
    variant: shared,
    name: 'shared',
    profile: profiles.androidPhone,
    expect: { nav: 'tab-bar', height: 80 },
  },
  {
    variant: shared,
    name: 'shared',
    profile: profiles.androidTablet,
    expect: { nav: 'rail', width: 80 },
  },
  {
    variant: shared,
    name: 'shared',
    profile: profiles.desktopOdd,
    expect: { nav: 'rail', width: 240 },
  },
  // Desktop: compact pane below the expanded width class, open pane at it.
  {
    variant: desktop,
    name: 'desktop',
    profile: profiles.desktopNarrow,
    expect: { nav: 'rail', width: 48 },
  },
  {
    variant: desktop,
    name: 'desktop',
    profile: profiles.desktopSmall,
    expect: { nav: 'rail', width: 48 },
  },
  {
    variant: desktop,
    name: 'desktop',
    profile: profiles.desktop,
    expect: { nav: 'rail', width: 320 },
  },
  {
    variant: desktop,
    name: 'desktop',
    profile: profiles.desktopUltrawide,
    expect: { nav: 'rail', width: 320 },
  },
  // TV: the icon rail at every size; tvOS: the top tab bar.
  {
    variant: tv,
    name: 'tv',
    profile: profiles.tv720,
    expect: { nav: 'rail', width: 96 },
    tv: true,
  },
  {
    variant: tv,
    name: 'tv',
    profile: profiles.tv1080,
    expect: { nav: 'rail', width: 96 },
    tv: true,
  },
  {
    variant: tv,
    name: 'tv',
    profile: profiles.tv4k,
    expect: { nav: 'rail', width: 96 },
    tv: true,
  },
  {
    variant: appleTv,
    name: 'apple-tv',
    profile: profiles.appleTv,
    expect: { nav: 'top-tabs', height: 68, top: 46 },
    tv: true,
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
      `${c.name} at ${c.profile.name} (${c.profile.width}x${c.profile.height})`,
      async () => {
        const mounted = mountShell(c.variant, { profile: c.profile, tv: c.tv });
        try {
          await until(() => mounted.node('screen:home') !== undefined);
          const snap = mounted.snap();
          const byId = (id: string) => snap.find((n) => n.id === id);
          const scaled = c.tv === true && c.profile.width !== 1920;
          const { box, at } = frame(mounted, c.profile, scaled);
          const nav = at(byId('nav')!.rect);
          const content = at(byId('screen:home')!.rect);

          // The expected component, where the platform reference puts it.
          if (c.expect.nav === 'tab-bar') {
            // Its surface reaches the bottom of the screen; its destinations
            // are the platform's height, above the home indicator.
            const below = c.profile.safeArea.bottom;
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
            v.expect(near(nav[3], c.expect.height)).toBe(true);
            v.expect(near(nav[1], box[1] + c.expect.top)).toBe(true);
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
          for (const n of checked)
            if (n.id !== 'nav.scrim' && n.id !== 'nav.labels')
              v.expect(
                inside(at(n.rect), box),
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
    const profile = profiles.phone;
    const mounted = mountShell(ios, { profile });
    try {
      await until(() => mounted.node('screen:home') !== undefined);
      applyProfile(profile, 336);
      await settle(20);
      v.expect(near(mounted.node('nav')!.rect[3], 49)).toBe(true);
      applyProfile(profile);
      await settle(20);
      v.expect(
        near(mounted.node('nav')!.rect[3], 49 + profile.safeArea.bottom),
      ).toBe(true);
    } finally {
      mounted.dispose();
    }
  },
);
