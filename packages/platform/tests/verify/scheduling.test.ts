// The scheduling probe itself, in jsdom: it reports what a scene schedules
// and from where, lets a one-off wake pass, fails a loop, chains to an
// earlier patch and puts the globals back.
import { afterEach, describe, expect, test } from 'vitest';
import {
  checkSceneIdle,
  expectNoJsClock,
  expectSceneIdle,
  installSchedulingProbe,
  SchedulingError,
  settleScene,
  siteOf,
  sitesOf,
  type SchedulingProbe,
} from './scheduling.ts';

const HERE = 'packages/platform/tests/verify/scheduling.test.ts';
const g = globalThis as unknown as Record<string, any>;
const noop = () => {};

let probes: SchedulingProbe[] = [];
const install = () => {
  const probe = installSchedulingProbe();
  probes.push(probe);
  return probe;
};
let cleanups: (() => void)[] = [];
afterEach(() => {
  // isolate: false: the next file gets the globals back.
  for (const cleanup of cleanups.reverse()) cleanup();
  cleanups = [];
  for (const probe of probes) probe.uninstall();
  probes = [];
});

/** A failure's error, or a test failure when it resolved. */
async function rejection(promise: Promise<unknown>): Promise<SchedulingError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(SchedulingError);
  return error as SchedulingError;
}

describe('expectSceneIdle', () => {
  test('reports a planted setInterval with its site in this file', async () => {
    install();
    await settleScene();
    const interval = setInterval(noop, 1000);
    cleanups.push(() => clearInterval(interval));
    const error = await rejection(
      expectSceneIdle({ label: 'planted', windowMs: 40, settleMs: 60 }),
    );
    expect(sitesOf(error.scheduled)).toEqual([HERE]);
    expect(error.scheduled[0]).toMatchObject({
      kind: 'interval',
      delay: 1000,
      armedBefore: true,
    });
    expect(error.message).toContain('planted is not idle');
    expect(error.message).toContain(
      `${HERE}: 1 interval (1000 ms) armed before the window`,
    );
  });

  test('passes a one-off setTimeout(0) after settling, on the second try', async () => {
    const probe = install();
    await settleScene();
    // Inside the first window: a late wake, not a loop.
    void probe.sleep(10).then(() => setTimeout(noop, 0));
    const result = await checkSceneIdle({ windowMs: 60 });
    expect(result.idle).toBe(true);
    expect(result.tries).toHaveLength(2);
    expect(result.tries[0]).toMatchObject([{ kind: 'timeout', site: HERE }]);
    expect(result.tries[1]).toEqual([]);
  });

  test('fails a requestAnimationFrame loop in every try', async () => {
    install();
    let frame = 0;
    let stopped = false;
    const loop = () => {
      if (!stopped) frame = requestAnimationFrame(loop);
    };
    loop();
    cleanups.push(() => {
      stopped = true;
      cancelAnimationFrame(frame);
    });
    await settleScene({ maxMs: 100 });
    const result = await checkSceneIdle({ windowMs: 60, settleMs: 60 });
    expect(result.idle).toBe(false);
    expect(result.tries).toHaveLength(3);
    for (const scheduled of result.tries) {
      expect(sitesOf(scheduled)).toEqual([HERE]);
      expect(scheduled.some((s) => s.kind === 'raf' && !s.armedBefore)).toBe(
        true,
      );
    }
  });

  test('a settled scene with nothing armed is idle in the first try', async () => {
    install();
    // settleScene waits out a short timer.
    setTimeout(noop, 80);
    await settleScene();
    const result = await checkSceneIdle({ windowMs: 40 });
    expect(result).toEqual({ idle: true, tries: [[]] });
  });

  test('needs the probe installed first', async () => {
    await expect(expectSceneIdle()).rejects.toThrow(
      'installSchedulingProbe() first',
    );
  });
});

describe('the probe', () => {
  test('records a microtask and a message with their sites', () => {
    const probe = install();
    const channel = new MessageChannel();
    cleanups.push(() => channel.port1.close());
    probe.record();
    queueMicrotask(noop);
    channel.port1.postMessage('x');
    const taken = probe.take();
    expect(taken.map((s) => [s.kind, s.site])).toEqual([
      ['microtask', HERE],
      ['message', HERE],
    ]);
  });

  test('a timer that ran or was cleared is no longer armed', async () => {
    const probe = install();
    const cleared = setTimeout(noop, 1000);
    clearTimeout(cleared);
    setTimeout(noop, 0);
    await probe.sleep(20);
    probe.record();
    expect(probe.take()).toEqual([]);
  });

  test('chains to an earlier patch and puts it back on uninstall', () => {
    const original = g.setTimeout;
    const seen: unknown[] = [];
    // An earlier patch, as tests/webgl/conformance-harness.ts installs.
    const earlier = function (this: unknown, ...args: any[]) {
      seen.push(args[1]);
      return original.apply(this, args);
    };
    g.setTimeout = earlier;
    cleanups.push(() => (g.setTimeout = original));

    const probe = install();
    expect(g.setTimeout).not.toBe(earlier);
    probe.record();
    clearTimeout(setTimeout(noop, 7));
    expect(seen).toEqual([7]);
    expect(probe.take()).toMatchObject([
      { kind: 'timeout', delay: 7, site: HERE },
    ]);
    probe.uninstall();
    probes = [];
    expect(g.setTimeout).toBe(earlier);
  });

  test('passes through when patched over, and leaves the later patch', () => {
    const original = g.setTimeout;
    cleanups.push(() => (g.setTimeout = original));
    const probe = install();
    const patched = g.setTimeout;
    const seen: unknown[] = [];
    const later = function (this: unknown, ...args: any[]) {
      seen.push(args[1]);
      return patched.apply(this, args);
    };
    g.setTimeout = later;
    probe.uninstall();
    probes = [];
    expect(g.setTimeout).toBe(later);
    clearTimeout(setTimeout(noop, 9));
    expect(seen).toEqual([9]);
    // The old patch passes through: a new probe sees the call once.
    const next = install();
    next.record();
    clearTimeout(setTimeout(noop, 9));
    expect(next.take()).toMatchObject([{ kind: 'timeout', delay: 9 }]);
  });

  test('a timer and a frame with the same handle stay armed apart', async () => {
    // A browser numbers timers and frames from 1 each (Chromium: a timeout
    // and a frame both 8): stand-ins that hand out colliding handles.
    const real = {
      setTimeout: g.setTimeout,
      clearTimeout: g.clearTimeout,
      requestAnimationFrame: g.requestAnimationFrame,
      cancelAnimationFrame: g.cancelAnimationFrame,
    };
    cleanups.push(() => Object.assign(g, real));
    const timers = new Map<number, unknown>();
    const frames = new Map<number, unknown>();
    g.setTimeout = (fn: () => void, ms?: number) => {
      const id = timers.size + 1;
      timers.set(id, real.setTimeout(fn, ms));
      return id;
    };
    g.clearTimeout = (id: number) => real.clearTimeout(timers.get(id));
    g.requestAnimationFrame = (fn: FrameRequestCallback) => {
      const id = frames.size + 1;
      frames.set(id, real.requestAnimationFrame(fn));
      return id;
    };
    g.cancelAnimationFrame = (id: number) =>
      real.cancelAnimationFrame(frames.get(id));

    install();
    const long = setTimeout(noop, 60_000);
    cleanups.push(() => clearTimeout(long));
    // Frame 1 runs, and must not take timer 1 with it.
    await new Promise<void>((resolve) =>
      expect(requestAnimationFrame(() => resolve())).toBe(long),
    );
    const result = await checkSceneIdle({ windowMs: 30, tries: 1 });
    expect(result.idle).toBe(false);
    expect(result.tries[0]).toMatchObject([
      { kind: 'timeout', delay: 60_000, site: HERE, armedBefore: true },
    ]);
    // And cancelling frame 1 leaves timer 1 armed.
    cancelAnimationFrame(1);
    expect((await checkSceneIdle({ windowMs: 30, tries: 1 })).idle).toBe(false);
  });

  test('installing twice returns the same probe; the last uninstall restores', () => {
    const before = g.setTimeout;
    const a = install();
    const b = install();
    expect(b).toBe(a);
    a.uninstall();
    expect(g.setTimeout).not.toBe(before);
    b.uninstall();
    probes = [];
    expect(g.setTimeout).toBe(before);
  });
});

describe('expectNoJsClock', () => {
  test('fails a timer re-armed every frame, naming its site', async () => {
    const probe = install();
    const error = await rejection(
      expectNoJsClock(async () => {
        const end = performance.now() + 120;
        await new Promise<void>((resolve) => {
          const tick = () =>
            performance.now() < end ? setTimeout(tick, 16) : resolve();
          tick();
        });
      }),
    );
    expect(sitesOf(error.scheduled)).toEqual([HERE]);
    expect(error.scheduled.length).toBeGreaterThan(4);
    expect(error.message).toContain('ran on the JavaScript clock');
    await probe.sleep(20);
  });

  test('fails an animation stepped by an interval: each tick counts', async () => {
    const probe = install();
    const error = await rejection(
      expectNoJsClock(async () => {
        const interval = setInterval(noop, 16);
        await probe.sleep(200);
        clearInterval(interval);
      }),
    );
    expect(sitesOf(error.scheduled)).toEqual([HERE]);
    expect(error.scheduled.filter((s) => s.tick).length).toBeGreaterThan(4);
    expect(error.message).toMatch(/interval tick \(16 ms\)/);
  });

  test('counts the ticks of an interval armed before the run', async () => {
    const probe = install();
    const interval = setInterval(noop, 16);
    cleanups.push(() => clearInterval(interval));
    await probe.sleep(40);
    const error = await rejection(expectNoJsClock(() => probe.sleep(200)));
    expect(error.scheduled.every((s) => s.tick && s.site === HERE)).toBe(true);
  });

  test('passes a run that schedules a request and one deadline', async () => {
    const probe = install();
    const scheduled = await expectNoJsClock(async () => {
      setTimeout(noop, 0);
      setTimeout(noop, 200);
      await probe.sleep(60);
    });
    expect(scheduled.map((s) => s.delay)).toEqual([0, 200]);
  });

  test('fails more callbacks than maxCallbacks from different sites', async () => {
    install();
    const error = await rejection(
      expectNoJsClock(
        async () => {
          for (let i = 0; i < 3; i++) queueMicrotask(noop);
        },
        { maxCallbacks: 2, maxPerSite: 5 },
      ),
    );
    expect(error.scheduled).toHaveLength(3);
  });
});

describe('siteOf', () => {
  // A variable: Vite rewrites new URL('<literal>', import.meta.url).
  const up = '../../../../';
  const repo = new URL(up, import.meta.url).pathname;
  test.each([
    [
      `${repo}packages/renderer/roku/frame-clock.ts`,
      'packages/renderer/roku/frame-clock.ts',
    ],
    [
      `file://${repo}packages/platform/src/core/elementNode.ts`,
      'packages/platform/src/core/elementNode.ts',
    ],
    // The browser dev server: files under its root, and outside it.
    [
      'http://localhost:63315/src/render.ts?v=1',
      'packages/platform/src/render.ts',
    ],
    [
      `http://localhost:63315/@fs${repo}packages/renderer/webgl/src/core/Stage.ts`,
      'packages/renderer/webgl/src/core/Stage.ts',
    ],
    [
      `http://localhost:63315${repo}packages/renderer/roku/renderer.ts`,
      'packages/renderer/roku/renderer.ts',
    ],
    ['http://localhost:63315/@vite/client', '@vite/client'],
    // Libraries, through pnpm's store.
    [
      `${repo}node_modules/.pnpm/solid-js@1.9.9/node_modules/solid-js/dist/solid.js`,
      'node_modules/solid-js',
    ],
    [
      `${repo}node_modules/.pnpm/@vitest+runner@4.1.6/node_modules/@vitest/runner/dist/index.js`,
      'node_modules/@vitest/runner',
    ],
  ])('%s -> %s', (location, site) => {
    expect(siteOf(location)).toBe(site);
  });
});
