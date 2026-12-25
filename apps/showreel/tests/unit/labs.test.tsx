/**
 * The Services and Input labs, the services probe (`probe=1`, `tour=probe`,
 * the `probe` command), the input tour and the `audit` command (design 7.3,
 * 10), run as a launch starts them: the whole app, its lines read from the
 * console. The pointer half of the Input lab (hover, right click, wheel,
 * drag and copy) needs a real pointer and real text: tests/web.e2e.mjs.
 */
import * as v from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  installServices,
  type ServiceName,
} from '@solid-multiplatform/platform/services';
import { parseCommand } from '../../src/automation/commands';
import { serviceNames, serviceTable } from '../../src/labs/services/table';
import { runAllUnattended, runProbe } from '../../src/labs/services/run';
import { ROW_COUNT } from '../../src/labs/input/index';
import { findById } from '../../src/automation/snapshot';
import { launch, profile, until, type Line } from './harness';

const result = (lines: Line[], step: string) =>
  lines.find(
    (line) => line.kind === 'APP_RESULT' && line.body['step'] === step,
  );

/**
 * Every port a package declares in `interface ServiceProviders`, read from
 * the sources as the services track's matrix test reads them
 * (tests/host/contract-matrix-providers.test.ts): the landing gate runs this
 * test and not the app's type check.
 */
function declaredServices(): string[] {
  const packages = resolve(
    dirname(fileURLToPath(import.meta.url)),
    '../../../../packages',
  );
  const skip = /^(\.|node_modules$|dist$|tests?$|examples$|bench$|native$)/;
  const sources = (directory: string): string[] =>
    readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
      skip.test(entry.name)
        ? []
        : entry.isDirectory()
          ? sources(join(directory, entry.name))
          : /\.(tsx?|mts)$/.test(entry.name)
            ? [join(directory, entry.name)]
            : [],
    );
  const ports = new Set<string>();
  for (const file of sources(packages))
    for (const [, body] of readFileSync(file, 'utf8').matchAll(
      /interface ServiceProviders \{([^}]*)\}/g,
    ))
      for (const [, name] of body!.matchAll(/^\s*(?:readonly\s+)?(\w+)\??:/gm))
        ports.add(name!);
  return [...ports].sort();
}

v.test('the service table has one row for every service, sorted', () => {
  // Record<ServiceName, ServiceSpec> makes a missing service a type error,
  // but no landing gate type-checks the app: the same, at run time, against
  // what the packages declare.
  const declared = declaredServices();
  v.expect(declared).toContain('settings');
  v.expect(serviceNames).toEqual(declared);
  v.expect(serviceNames).toEqual([...serviceNames].sort());
  v.expect(new Set(serviceNames).size).toBe(serviceNames.length);
  for (const name of serviceNames) {
    const spec = serviceTable[name];
    v.expect(spec.call, name).not.toBe('');
    // A row either runs unattended or says why it cannot.
    v.expect(spec.probe !== undefined || spec.manual !== undefined, name).toBe(
      true,
    );
  }
});

v.test(
  'the Services lab: a row per service, named with its state; a row runs when activated',
  async () => {
    const app = launch('?route=%2Flab%2Fservices&automation=1');
    try {
      await until(() => app.mounted.node('services.run') !== undefined, 200);
      const label = (name: ServiceName) =>
        app.mounted.node('services.' + name)?.label;
      for (const name of serviceNames)
        v.expect(label(name), name).toMatch(
          new RegExp('^' + name + ': (unavailable|not run)$'),
        );
      // One that runs unattended and has a provider here.
      const runnable = serviceNames.find(
        (name) =>
          label(name) === name + ': not run' &&
          serviceTable[name].probe !== undefined,
      );
      v.expect(runnable).toBeDefined();
      const ran = await globalThis.__showreel!.run({
        op: 'tap',
        id: 'services.' + runnable,
      });
      v.expect(ran.ok).toBe(true);
      await until(() => label(runnable!) !== runnable + ': not run');
      v.expect(label(runnable!)).toMatch(
        /: (ok|denied|failed|unavailable|unverified)/,
      );
    } finally {
      app.dispose();
    }
  },
);

/** A probe document's shape: every service once, with a status. */
function expectProbe(data: unknown): void {
  const probe = data as {
    target: string;
    installedServices: string[];
    services: Record<string, { status: string }>;
  };
  v.expect(probe.target).toBe('ios');
  v.expect(Object.keys(probe.services).sort()).toEqual(serviceNames);
  for (const name of serviceNames)
    v.expect(['ok', 'denied', 'failed', 'unavailable', 'unverified']).toContain(
      probe.services[name]!.status,
    );
  // What is not installed reads unavailable; what needs a person, unverified.
  for (const name of serviceNames) {
    const installed = probe.installedServices.includes(name);
    if (!installed)
      v.expect(probe.services[name]!.status, name).toBe('unavailable');
    else if (serviceTable[name].probe === undefined)
      v.expect(probe.services[name]!.status, name).toBe('unverified');
  }
}

v.test('two runs at once share each probe instead of racing it', async () => {
  // OK pressed twice on "Run every unattended probe": both write, read and
  // remove one marker, so each would find the other's removal.
  const values = new Map<string, string>();
  const later = <T,>(value: T) =>
    new Promise<T>((resolve) => setTimeout(() => resolve(value), 5));
  const uninstall = installServices({
    settings: {
      get: (key: string) => later(null).then(() => values.get(key) ?? null),
      set: (key: string, value: string) =>
        later(undefined).then(() => void values.set(key, value)),
      remove: (key: string) =>
        later(undefined).then(() => void values.delete(key)),
    },
  });
  try {
    const first = runAllUnattended();
    // The first run is inside the settings row when the second starts.
    await until(() => values.size > 0, 400);
    const [a, b] = await Promise.all([first, runAllUnattended()]);
    v.expect(a['settings']).toEqual({
      status: 'ok',
      detail: 'set, get, remove',
    });
    v.expect(b['settings']).toEqual(a['settings']);
  } finally {
    uninstall();
  }
});

v.test('a probe the platform never answers ends as failed', async () => {
  // A browser that asks before the clipboard is read holds the call until
  // someone answers; the document must still arrive.
  const uninstall = installServices({
    clipboard: {
      readText: () => new Promise<string>(() => {}),
      writeText: () => Promise.resolve(),
    },
  });
  try {
    v.expect(await runProbe('clipboard', false, 20)).toEqual({
      status: 'failed',
      detail: 'no answer in 20 ms',
    });
  } finally {
    uninstall();
  }
});

v.test('probe=1 answers once, with every service', async () => {
  const app = launch('?probe=1&run=p1');
  try {
    await until(() => result(app.read(), 'probe') !== undefined, 400);
    const lines = app.read();
    const probe = result(lines, 'probe')!;
    v.expect(probe.body).toMatchObject({ ok: true, run: 'p1' });
    expectProbe(probe.body['data']);
    v.expect(
      lines.filter((line) => line.body['step'] === 'probe'),
    ).toHaveLength(1);
  } finally {
    app.dispose();
  }
});

v.test(
  'tour=probe: the lab, the probe, the lab filled in and audited',
  async () => {
    const app = launch('?tour=probe&run=p2&shotHoldMs=0');
    try {
      await until(() => app.done() !== undefined, 600);
      const lines = app.read();
      v.expect(app.done()!.body).toMatchObject({
        tour: 'probe',
        ok: true,
        failed: [],
      });
      expectProbe(result(lines, 'probe/services/probe')!.body['data']);
      v.expect(
        result(lines, 'probe/services/audit')!.body['data'],
      ).toMatchObject({ count: 0, route: '/lab/services' });
    } finally {
      app.dispose();
    }
  },
);

// tv-1080: the DOM backend has no world bounds, so under a TV design scale
// (tv-720, tv-4k) the snapshot cannot tell what is on screen.
for (const at of ['phone', 'desktop-odd', 'tv-1080'] as const)
  v.test(`tour=input walks the Input lab with keys (${at})`, async () => {
    const app = launch('?tour=input&run=i1&shotHoldMs=0', profile(at));
    try {
      await until(() => app.done() !== undefined, 600);
      const failed = app
        .read()
        .filter((line) => line.kind === 'APP_RESULT' && !line.body['ok'])
        .map((line) => `${line.body['step']}: ${line.body['reason']}`);
      v.expect(failed).toEqual([]);
      v.expect(app.done()!.body).toMatchObject({
        tour: 'input',
        ok: true,
        failed: [],
      });
    } finally {
      app.dispose();
    }
  });

v.test(
  'the Input lab: a secondary click opens the menu at the pointer',
  async () => {
    const app = launch('?route=%2Flab%2Finput&automation=1');
    try {
      await until(() => app.mounted.node('input.context') !== undefined, 200);
      const context = findById('input.context')!;
      context.onPointerContext!.call(context, { x: 40, y: 300 }, context);
      await until(() => globalThis.__showreel!.state().focus.id === undefined);
      // Down, Enter: the second item; focus goes back where it was (a
      // pointer opened the menu, so the first control kept it).
      await globalThis.__showreel!.run({ op: 'press', key: 'Down' });
      await globalThis.__showreel!.run({ op: 'press', key: 'Enter' });
      await until(() => app.mounted.node('input.play')?.focused === true);
      v.expect(app.mounted.node('input.last')?.text).toBe(
        'Last: context: Rename',
      );
      // The list status counts the rows the lab holds.
      v.expect(app.mounted.node('input.row')?.text).toBe(
        'Row 1 of ' + ROW_COUNT,
      );
    } finally {
      app.dispose();
    }
  },
);

// The ring follows the host's policy, not only the modality: a TV draws it
// from launch ('always'), before any key.
for (const [at, ring] of [
  ['tv-1080', true],
  ['phone', false],
] as const)
  v.test(
    `the ring the dump and the lab report is the one drawn (${at})`,
    async () => {
      const app = launch('?route=%2Flab%2Finput&automation=1', profile(at));
      try {
        await until(
          () => app.mounted.node('input.play')?.focused === true,
          200,
        );
        v.expect(globalThis.__showreel!.state().focus.visible).toBe(ring);
        v.expect(app.mounted.node('input.ring')?.text).toBe(
          'Focus ring: ' + (ring ? 'visible' : 'hidden'),
        );
        const play = findById('input.play')!;
        v.expect(play.states.has('$focus')).toBe(ring);
      } finally {
        app.dispose();
      }
    },
  );

v.test(
  'audit: the scene is audited on request and the dump keeps it',
  async () => {
    const app = launch('?route=%2Flab%2Finput&automation=1&run=a1');
    try {
      await until(() => app.mounted.node('input.play') !== undefined, 200);
      const api = globalThis.__showreel!;
      v.expect(api.state().audit).toBeUndefined();
      v.expect(typeof api.state().focus.visible).toBe('boolean');
      const audit = await api.run({ op: 'audit' });
      v.expect(audit).toMatchObject({
        ok: true,
        data: { route: '/lab/input', count: 0, findings: [] },
      });
      v.expect((audit.data as { visited: number }).visited).toBeGreaterThan(20);
      v.expect(api.state().audit).toEqual(audit.data);
      // From a link as from a driver.
      v.expect(parseCommand('showreel://cmd?op=audit')).toEqual({
        op: 'audit',
      });
      v.expect(parseCommand('showreel://cmd?op=probe')).toEqual({
        op: 'probe',
      });
    } finally {
      app.dispose();
    }
  },
);
