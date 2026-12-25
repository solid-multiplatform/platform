/**
 * Tours (design 7.5): `tour=smoke` makes the app walk every route's sample
 * path on its own once the scene is first still, one APP_RESULT per step and
 * one APP_DONE at the end, with routes still marked pending listed as such
 * rather than passed. Run here as a launch would start it: the whole app,
 * its lines read from the console.
 */
import * as v from 'vitest';
import { Showreel } from '../../src/app';
import { parseLaunch } from '../../src/automation/launch';
import { readLines } from '../../src/automation/protocol';
import { routes, pendingOf } from '../../src/routes';
import { matchPath, useRouter, type Router } from '../../src/shell/router';
import { ShellFrame } from '../../src/shell/Shell';
import * as ios from '../../src/shell/Chrome.ios';
import { check, tours, type Tour } from '../../src/automation/tour';
import { mount, profile, until } from './harness';

interface Line {
  kind: string;
  body: Record<string, unknown>;
}

/** Mounts the app with `query` as its launch and collects its protocol lines. */
function launch(query: string) {
  const lines: string[] = [];
  const spy = v.vi
    .spyOn(console, 'log')
    .mockImplementation((...args: unknown[]) => {
      if (typeof args[0] === 'string' && args[0].startsWith('APP_'))
        lines.push(args[0]);
    });
  const mounted = mount(() => <Showreel launch={parseLaunch(query)} />, {
    profile: profile('phone'),
  });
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
    dispose() {
      unmount();
      spy.mockRestore();
    },
  };
}

v.test(
  'smoke: every route, one result per step, then the end',
  async () => {
    const app = launch('?tour=smoke&run=t1&shotHoldMs=0');
    try {
      await until(() => app.done() !== undefined, 2000);
      const lines = app.read();
      const results = lines.filter((line) => line.kind === 'APP_RESULT');
      const steps = ['go', 'waitIdle', 'snapshot', 'expect', 'mark'];
      v.expect(results.map((line) => line.body['step'])).toEqual(
        routes.flatMap((route) =>
          steps.map((step) => 'smoke/' + route.id + '/' + step),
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
      ).toEqual(routes.map((route) => 'smoke-' + route.id));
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
