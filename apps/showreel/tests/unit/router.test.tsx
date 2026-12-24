/** The router over the screen history (design 6). */
import * as v from 'vitest';
import { Button } from '@solid-multiplatform/platform/app';
import * as ios from '../../src/shell/Chrome.ios';
import { RouteScroller } from '../../src/shell/RouteScroller';
import { useRouter, type Router } from '../../src/shell/router';
import type { RouteDef } from '../../src/routes';
import { mountShell, profiles, settle, until } from './harness';

let router: Router | undefined;
const renders: Record<string, number> = {};

const screen = (
  id: string,
  pattern: string,
  tab: RouteDef['tab'],
): RouteDef => ({
  id,
  pattern,
  tab,
  title: id,
  sample: pattern.replace(':id', '7'),
  component: () => {
    router = useRouter();
    renders[id] = (renders[id] ?? 0) + 1;
    return (
      <RouteScroller id={'screen:' + id}>
        <Button id={id + '.one'}>One</Button>
        <Button id={id + '.two'}>Two</Button>
      </RouteScroller>
    );
  },
});

const table: RouteDef[] = [
  screen('home', '/', 'home'),
  screen('browse', '/browse', 'browse'),
  screen('item', '/browse/:id', 'browse'),
];

v.beforeEach(() => {
  router = undefined;
  for (const key of Object.keys(renders)) delete renders[key];
});

v.test(
  'a deep link builds the shell once and focuses the id it names',
  async () => {
    const mounted = mountShell(ios, {
      profile: profiles.phone,
      routes: table,
      initial: '/browse/7?focus=item.two',
    });
    try {
      await until(() => mounted.node('item.two')?.focused === true);
      await settle(20);
      v.expect(renders).toEqual({ item: 1 });
      v.expect(router!.current().params).toEqual({ id: '7' });
      v.expect(router!.current().query).toEqual({ focus: 'item.two' });
      v.expect(router!.depth()).toBe(0);
    } finally {
      mounted.dispose();
    }
  },
);

v.test('go pushes, back pops, setQuery replaces', async () => {
  const mounted = mountShell(ios, { profile: profiles.phone, routes: table });
  try {
    await until(() => mounted.node('home.one')?.focused === true);
    router!.go('/browse');
    await until(() => mounted.node('browse.one')?.focused === true);
    v.expect(router!.depth()).toBe(1);
    router!.setQuery({ sort: 'new' });
    await settle();
    v.expect(router!.current().path).toBe('/browse?sort=new');
    v.expect(router!.depth()).toBe(1);
    router!.back();
    await until(() => router!.current().def.id === 'home');
    v.expect(router!.depth()).toBe(0);
  } finally {
    mounted.dispose();
  }
});

v.test(
  'a tab returns to where it was left, or to its root when asked',
  async () => {
    const mounted = mountShell(ios, { profile: profiles.phone, routes: table });
    try {
      await until(() => mounted.node('home.one')?.focused === true);
      router!.tab('browse');
      await until(() => mounted.node('screen:browse') !== undefined);
      router!.go('/browse/7?focus=item.two');
      await until(() => mounted.node('item.two')?.focused === true);
      router!.tab('home');
      await until(() => mounted.node('screen:home') !== undefined);
      v.expect(router!.activeTab()).toBe('home');

      router!.tab('browse');
      await until(() => mounted.node('item.two')?.focused === true);
      v.expect(router!.current().params).toEqual({ id: '7' });
      // A documented simplification: a tab keeps its place, not its stack.
      v.expect(router!.depth()).toBe(0);

      router!.tab('browse', true);
      await until(() => router!.current().def.id === 'browse');
      v.expect(router!.current().path).toBe('/browse');
    } finally {
      mounted.dispose();
    }
  },
);
