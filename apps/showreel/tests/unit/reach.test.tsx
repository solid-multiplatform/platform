/**
 * No content is out of reach (test-apps-02 for the new app): on a landscape
 * phone, a route three viewport-heights tall scrolls inside its clip as
 * focus moves down, so the last row ends up focused and inside the clip.
 */
import * as v from 'vitest';
import { For } from 'solid-js';
import { Button } from '@solid-multiplatform/platform/app';
import { pressKey } from '@solid-multiplatform/platform/focusManager';
import * as ios from '../../src/shell/Chrome.ios';
import { RouteScroller } from '../../src/shell/RouteScroller';
import type { RouteDef } from '../../src/routes';
import { inside, mountShell, profiles, settle, still, until } from './harness';

const ROWS = 18;
const rows = Array.from({ length: ROWS }, (_, i) => i);

function Tall() {
  return (
    <RouteScroller id="screen:tall">
      <For each={rows}>
        {(i) => <Button id={'tall.row' + i}>{'Row ' + i}</Button>}
      </For>
    </RouteScroller>
  );
}

const table: RouteDef[] = [
  {
    id: 'tall',
    pattern: '/',
    tab: 'home',
    title: 'Tall',
    component: Tall,
    sample: '/',
  },
];

const down = { key: 'ArrowDown', keyCode: 40, repeat: false };

v.test(
  'Down reaches the last row of a route three screens tall, and shows it',
  async () => {
    const profile = profiles.phoneLandscape;
    const mounted = mountShell(ios, { profile, routes: table });
    try {
      await until(() => mounted.node('tall.row0')?.focused === true);
      const clip = mounted.node('screen:tall')!;
      const last = 'tall.row' + (ROWS - 1);
      const content = mounted.snap().filter((n) => n.id.startsWith('tall.row'));
      const bottom = Math.max(...content.map((n) => n.rect[1] + n.rect[3]));
      // The content is at least three viewport-heights tall.
      v.expect(bottom - clip.rect[1]).toBeGreaterThan(3 * profile.height - 100);
      v.expect(mounted.node(last)!.visible).toBe(false);

      for (let i = 1; i < ROWS; i++) {
        pressKey('Down', down);
        await settle(1);
      }
      await still(() => mounted.node(last)!.rect);

      const target = mounted.node(last)!;
      v.expect(target.focused).toBe(true);
      v.expect(target.visible).toBe(true);
      v.expect(target.clip).toEqual(clip.rect);
      v.expect(
        inside(target.rect, clip.rect),
        `${target.rect} in ${clip.rect}`,
      ).toBe(true);
      // Scrolled, not grown: the clip kept its place above the tab bar.
      v.expect(mounted.node('screen:tall')!.rect).toEqual(clip.rect);
      v.expect(mounted.node('tall.row0')!.visible).toBe(false);
    } finally {
      mounted.dispose();
    }
  },
);
