/**
 * Tours (design 7.5): `tour=smoke` makes the app walk every route's sample
 * path on its own once the scene is first still, one APP_RESULT per step and
 * one APP_DONE at the end, with routes still marked pending listed as such
 * rather than passed. Run here as a launch would start it: the whole app,
 * its lines read from the console.
 */
import * as v from 'vitest';
import { routes, pendingOf } from '../../src/routes';
import { matchPath, useRouter, type Router } from '../../src/shell/router';
import { ShellFrame } from '../../src/shell/Shell';
import * as ios from '../../src/shell/Chrome.ios';
import { getRenderer } from '@solid-multiplatform/platform';
import { Button } from '@solid-multiplatform/platform/app';
import { lazy } from '@solid-multiplatform/platform/primitives';
import { createCommands, waitIdle } from '../../src/automation/commands';
import { createProtocol } from '../../src/automation/protocol';
import { check, tours, type Tour } from '../../src/automation/tour';
import { RouteScroller } from '../../src/shell/RouteScroller';
import type { RouteDef } from '../../src/routes';
import { smokeCases } from '../../src/automation/tours/smoke';
import { launch, mount, profile, settle, until } from './harness';

v.test(
  'smoke: every route, one result per step, then the end',
  async () => {
    const app = launch('?tour=smoke&run=t1&shotHoldMs=0');
    try {
      await until(() => app.done() !== undefined, 2000);
      const lines = app.read();
      const results = lines.filter((line) => line.kind === 'APP_RESULT');
      // Every route's sample, then each built lab the samples do not open;
      // each visit audited.
      const cases = smokeCases(routes).map((c) => c.name);
      v.expect(cases).toEqual([
        ...routes.map((route) => String(route.id)),
        'lab-services',
        'lab-input',
      ]);
      const steps = [
        'go',
        'waitIdle',
        'snapshot',
        'expect',
        'audit',
        'expect2',
        'mark',
      ];
      v.expect(results.map((line) => line.body['step'])).toEqual(
        cases.flatMap((name) =>
          steps.map((step) => 'smoke/' + name + '/' + step),
        ),
      );
      for (const line of results)
        v.expect(line.body, String(line.body['step'])).toMatchObject({
          ok: true,
          run: 't1',
        });
      // A screenshot asked for after each route.
      v.expect(
        lines
          .filter((line) => line.kind === 'APP_SHOT')
          .map((l) => l.body['name']),
      ).toEqual(cases.map((name) => 'smoke-' + name));
      // Each audit step carries what it walked and found.
      for (const name of cases) {
        const audit = results.find(
          (l) => l.body['step'] === 'smoke/' + name + '/audit',
        )!;
        v.expect(audit.body['data'], name).toMatchObject({ count: 0 });
        v.expect(
          (audit.body['data'] as { visited: number }).visited,
        ).toBeGreaterThan(0);
      }
      // The snapshot step carries the scene; the expect step what it found.
      const labs = results.find((l) => l.body['step'] === 'smoke/labs/expect')!;
      v.expect(labs.body['data']).toMatchObject({
        route: 'labs',
        status: 'ready',
        focus: 'labs.diagnostics',
      });
      const snap = results.find(
        (l) => l.body['step'] === 'smoke/lab/snapshot',
      )!;
      v.expect(
        (snap.body['data'] as { id: string }[]).map((node) => node.id),
      ).toContain('diagnostics.art.320');
      // The end: nothing failed, and the placeholder routes are named.
      const pending = routes
        .filter((route) => pendingOf(matchPath(route.sample)) !== undefined)
        .map((route) => 'smoke/' + route.id);
      v.expect(pending.length).toBeGreaterThan(0);
      v.expect(pending).not.toContain('smoke/lab');
      v.expect(app.done()!.body).toMatchObject({
        tour: 'smoke',
        ok: true,
        failed: [],
        pending,
        run: 't1',
      });
      // Nothing after the end.
      v.expect(lines[lines.length - 1]!.kind).toBe('APP_DONE');
    } finally {
      app.dispose();
    }
  },
  20_000,
);

v.test('an unknown tour ends at once, failed', async () => {
  const app = launch('?tour=nothing-like-it');
  try {
    await until(() => app.done() !== undefined);
    v.expect(app.done()!.body).toMatchObject({
      tour: 'nothing-like-it',
      ok: false,
      failed: ['nothing-like-it'],
    });
  } finally {
    app.dispose();
  }
});

v.test('a tour that does not load ends at once, failed', async () => {
  const table = tours as Record<string, () => Promise<Tour>>;
  table['broken'] = () => Promise.reject(new Error('chunk failed'));
  const app = launch('?tour=broken&run=t2');
  try {
    await until(() => app.done() !== undefined);
    v.expect(app.done()!.body).toMatchObject({
      tour: 'broken',
      ok: false,
      failed: ['broken'],
      run: 't2',
    });
    v.expect(
      app.read().find((line) => line.body['type'] === 'error')?.body,
    ).toMatchObject({ reason: 'tour broken threw: Error: chunk failed' });
  } finally {
    delete table['broken'];
    app.dispose();
  }
});

v.test('an app closed mid-tour says nothing more', async () => {
  const app = launch('?tour=smoke&run=t3&shotHoldMs=0');
  try {
    // The second route has opened: its waitIdle step is running.
    const second = 'smoke/' + routes[1]!.id + '/go';
    await until(
      () => app.read().some((line) => line.body['step'] === second),
      400,
    );
    const seen = app.read().length;
    app.unmount();
    // Longer than that wait's quiet window: a tour still running would
    // have answered the step, and gone on, by now.
    await new Promise((resolve) => setTimeout(resolve, 800));
    v.expect(app.read().slice(seen)).toEqual([]);
    v.expect(app.done()).toBeUndefined();
  } finally {
    app.dispose();
  }
});

v.test('without a tour the app reports nothing', async () => {
  const app = launch('?route=%2Flabs');
  try {
    await new Promise((resolve) => setTimeout(resolve, 300));
    v.expect(app.read()).toEqual([]);
  } finally {
    app.dispose();
  }
});

v.test('waitIdle waits for a route whose module is still loading', async () => {
  // Nothing draws while a chunk loads (a slow network, a busy machine), so
  // stillness alone would answer before the route is there.
  let router: Router | undefined;
  const screen = (id: string) => () => {
    router = useRouter();
    return (
      <RouteScroller id={'screen:' + id}>
        <Button id={id + '.one'}>One</Button>
      </RouteScroller>
    );
  };
  const def = (id: string, pattern: string, component: () => unknown) =>
    ({ id, pattern, title: id, sample: pattern, component }) as RouteDef;
  const table = [
    def('home', '/', screen('home')),
    def(
      'slow',
      '/slow',
      lazy(
        () =>
          new Promise<{ default: ReturnType<typeof screen> }>((resolve) =>
            setTimeout(() => resolve({ default: screen('slow') }), 300),
          ),
      ),
    ),
  ];
  const mounted = mount(
    () => <ShellFrame variant={ios} initial="/" routes={table} />,
    { profile: profile('phone') },
  );
  try {
    await until(() => mounted.node('home.one')?.focused === true);
    const commands = createCommands(
      { router: router!, scheme: () => 'dark', media: '' },
      createProtocol({}),
    );
    await commands.run({ op: 'go', route: '/slow' });
    v.expect(mounted.node('slow.one')).toBeUndefined();
    const still = await commands.run({ op: 'waitIdle', ms: 20 });
    v.expect(still.ok).toBe(true);
    v.expect(mounted.node('slow.one')?.focused).toBe(true);
    v.expect(
      check({ do: 'expect', route: 'slow', focusVisible: true }, router!).ok,
    ).toBe(true);
    // A route that is there is not waited for again.
    const again = await commands.run({ op: 'waitIdle', ms: 20 });
    v.expect(again.ok).toBe(true);
    // One that never comes is a failure that says so.
    v.expect(await waitIdle(10, 40, undefined, new Promise(() => {}))).toEqual({
      ok: false,
      reason: 'the route did not mount in 40 ms',
    });
  } finally {
    mounted.dispose();
  }
});

v.test('waitIdle waits for the images on their way', async () => {
  // The scene is still until a decoded image arrives, and draws then: a
  // slow machine's posters came after the tour had called the route settled.
  const renderer = getRenderer() as unknown as { memoryInfo?: unknown };
  const own = Object.getOwnPropertyDescriptor(renderer, 'memoryInfo');
  let pending = 2;
  renderer.memoryInfo = () => ({ pending });
  try {
    let answered = false;
    const wait = waitIdle(10).then((result) => {
      answered = true;
      return result;
    });
    await settle(60);
    v.expect(answered).toBe(false);
    pending = 0;
    v.expect((await wait).ok).toBe(true);
    pending = 1;
    v.expect(await waitIdle(10, 40)).toEqual({
      ok: false,
      reason: '1 image(s) still loading after 40 ms',
    });
  } finally {
    if (own === undefined) delete renderer.memoryInfo;
    else Object.defineProperty(renderer, 'memoryInfo', own);
  }
});

v.test('expect fails with what it found instead', async () => {
  let router: Router | undefined;
  const Probe = () => {
    router = useRouter();
    return null;
  };
  const mounted = mount(
    () => (
      <ShellFrame variant={ios} initial="/labs">
        <Probe />
      </ShellFrame>
    ),
    { profile: profile('phone') },
  );
  try {
    await until(() => mounted.node('labs.diagnostics')?.focused === true);
    const passes = check(
      {
        do: 'expect',
        route: 'labs',
        focus: 'labs.diagnostics',
        focusVisible: true,
        visible: ['nav.home', 'screen:labs'],
      },
      router!,
    );
    v.expect(passes).toMatchObject({
      ok: true,
      data: { route: 'labs', focus: 'labs.diagnostics', status: 'ready' },
    });
    v.expect(check({ do: 'expect', route: 'home' }, router!)).toMatchObject({
      ok: false,
      reason: 'route is labs, expected home',
      data: { route: 'labs' },
    });
    v.expect(
      check({ do: 'expect', focus: 'labs.motion' }, router!).reason,
    ).toBe('focus is on labs.diagnostics, expected labs.motion');
    v.expect(
      check({ do: 'expect', visible: ['labs.nothing'] }, router!).reason,
    ).toBe('no node labs.nothing');
  } finally {
    mounted.dispose();
  }
});
