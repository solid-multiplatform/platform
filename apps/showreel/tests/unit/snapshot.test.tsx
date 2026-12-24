/** The scene as the automation reads it (design 7.4). */
import * as v from 'vitest';
import { For } from 'solid-js';
import { Button } from '@solid-multiplatform/platform/app';
import * as ios from '../../src/shell/Chrome.ios';
import * as tv from '../../src/shell/Chrome.tv';
import { RouteScroller } from '../../src/shell/RouteScroller';
import { tabs, type RouteDef } from '../../src/routes';
import { labs } from '../../src/labs/catalog';
import { focusIds } from '../../src/automation/snapshot';
import { mountShell, profiles, until } from './harness';

v.test(
  'names every control, its role and text, and the focus path',
  async () => {
    const mounted = mountShell(ios, {
      profile: profiles.phone,
      initial: '/labs',
    });
    try {
      await until(() => mounted.node('labs.diagnostics')?.focused === true);
      const ids = mounted.snap().map((node) => node.id);
      for (const id of [
        'shell',
        'frame',
        'outlet',
        'screen:labs',
        'labs.heading',
        'nav',
        ...tabs.map((tab) => 'nav.' + tab.id),
        ...labs.map((lab) => 'labs.' + lab.id),
      ])
        v.expect(ids, id).toContain(id);

      v.expect(mounted.node('labs.heading')!.text).toBe('Labs');
      v.expect(mounted.node('nav')!.role).toBe('navigation');
      v.expect(mounted.node('nav.library')).toMatchObject({
        role: 'tab',
        label: 'Library',
        focused: false,
        visible: true,
      });
      v.expect(
        mounted
          .snap()
          .filter((node) => node.focused)
          .map((n) => n.id),
      ).toEqual(['labs.diagnostics']);
      const path = focusIds();
      v.expect(path[0]).toBe('shell');
      v.expect(path.slice(-3)).toEqual([
        'screen:labs',
        'labs.row.diagnostics',
        'labs.diagnostics',
      ]);
    } finally {
      mounted.dispose();
    }
  },
);

const rows = Array.from({ length: 18 }, (_, i) => i);
const table: RouteDef[] = [
  {
    id: 'tall',
    pattern: '/',
    tab: 'home',
    title: 'Tall',
    component: () => (
      <RouteScroller id="screen:tall">
        <For each={rows}>
          {(i) => <Button id={'tall.row' + i}>{'Row ' + i}</Button>}
        </For>
      </RouteScroller>
    ),
    sample: '/',
  },
];

v.test('a node on screen but outside its clip is not visible', async () => {
  const profile = profiles.phone;
  const mounted = mountShell(ios, { profile, routes: table });
  try {
    await until(() => mounted.node('tall.row0')?.focused === true);
    const clip = mounted.node('screen:tall')!.rect;
    const below = mounted
      .snap()
      .filter((node) => node.id.startsWith('tall.row'))
      .find(
        (node) =>
          node.rect[1] >= clip[1] + clip[3] && node.rect[1] < profile.height,
      );
    v.expect(
      below,
      'a row between the clip and the bottom of the screen',
    ).toBeDefined();
    v.expect(below!.clip).toEqual(clip);
    v.expect(below!.visible).toBe(false);
    v.expect(mounted.node('tall.row0')!.visible).toBe(true);
  } finally {
    mounted.dispose();
  }
});

v.test('a node whose alpha is 0 is not visible', async () => {
  const mounted = mountShell(tv, { profile: profiles.tv1080, tv: true });
  try {
    await until(() => mounted.node('home.labs')?.focused === true);
    v.expect(mounted.node('nav.labels')!.visible).toBe(false);
    v.expect(mounted.node('nav.home')!.visible).toBe(true);
  } finally {
    mounted.dispose();
  }
});
