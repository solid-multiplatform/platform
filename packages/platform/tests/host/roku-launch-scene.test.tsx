// The Roku anchor's launch beacon over the real SceneGraph backend
// (packages/renderer/roku on the renderer's fake of the device): `idle` means
// a settled scene there, and a run that loops holds it, so the default
// `first-frame` mode must not wait for it.
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { HostContext } from '../../src/host.js';
import { launchReady } from '../../src/sdk/launch.js';

vi.mock('@roku-sdk/solid', async () => {
  const solid = await import('solid-js');
  const fake = await import('../../../renderer/tests/fakes/roku-sdk.mjs');
  return {
    ...fake,
    catchError: solid.catchError,
    createEffect: solid.createEffect,
    onCleanup: solid.onCleanup,
    onMount: solid.onMount,
  };
});
vi.mock('@roku-sdk/rsg-ts/runtime', async () => {
  const fake = await import('../../../renderer/tests/fakes/roku-sdk.mjs');
  return {
    ...fake,
    getAppInfo: () => ({ getManifestValue: () => '' }),
    getRegistry: () => Promise.reject(new Error('no registry in this test')),
  };
});

const { createRoot } = await import('solid-js');
const { createAnchor } = await import('../../hosts/roku/anchor.js');

type Scene = {
  root: unknown;
  createNode(props: Record<string, unknown>): {
    animate(
      props: Record<string, number>,
      options: Record<string, unknown>,
    ): { start(): unknown };
  };
  on(event: string, listener: () => void): void;
  stats(): { flushes: number };
  destroy(): void;
};

let beacons: string[];
/** The scene's flush count when each beacon went out. */
let flushesAt: number[];
let current: Scene | undefined;
let reported: string[];
let dispose: (() => void) | undefined;

beforeEach(() => {
  beacons = [];
  flushesAt = [];
  current = undefined;
  reported = [];
  vi.stubGlobal('roku', {
    getRuntimeSingletonSync(name: string) {
      if (name !== 'SignalBeacon') throw new Error('not faked: ' + name);
      return {
        signal(beacon: string) {
          beacons.push(beacon);
          flushesAt.push(current?.stats().flushes ?? -1);
        },
      };
    },
  });
  vi.spyOn(console, 'error').mockImplementation((text: unknown) => {
    reported.push(String(text));
  });
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const turns = async (count = 6) => {
  for (let i = 0; i < count; i++)
    await new Promise((resolve) => setTimeout(resolve, 0));
};

/** Mounts the anchor; `app` draws the first screen on the real renderer. */
function mount(
  options: Parameters<typeof createAnchor>[1],
  app: (scene: Scene) => void,
) {
  let scene: Scene | undefined;
  let idles = 0;
  createRoot((done) => {
    dispose = done;
    const setup = createAnchor((context: HostContext<object>) => {
      scene = context.createRenderer({
        appWidth: 1920,
        appHeight: 1080,
      } as never) as unknown as Scene;
      current = scene;
      scene.on('idle', () => idles++);
      app(scene);
      return () => scene?.destroy();
    }, options) as unknown as (
      inputs: { readonly videoevent: string },
      outputs: Record<string, (value: unknown) => void>,
    ) => unknown;
    setup({ videoevent: '' }, { exitApp: () => {}, videocommand: () => {} });
  });
  return { idles: () => idles };
}

test('the default mode signals after the first frame though a looping spinner holds idle', async () => {
  const scene = mount({}, (scene) => {
    const spinner = scene.createNode({
      x: 900,
      y: 500,
      w: 120,
      h: 120,
      color: 0xffffffff,
      parent: scene.root,
    });
    spinner
      .animate({ rotation: Math.PI * 2 }, { duration: 1000, loop: true })
      .start();
  });
  await turns();
  // The run holds the scene unsettled: no idle at all.
  expect(scene.idles()).toBe(0);
  expect(beacons).toEqual(['AppLaunchComplete']);
  // Sent once the first screen was written, not before.
  expect(flushesAt[0]).toBeGreaterThanOrEqual(1);
  expect(reported).toEqual([]);
});

test('a failure after the first frame of a looping screen is reported, not drawn over the app', async () => {
  const { createSignal, createRenderEffect } = await import('solid-js');
  const [broken, setBroken] = createSignal(false);
  mount({ launch: 'manual' }, (scene) => {
    scene
      .createNode({ x: 0, y: 0, w: 120, h: 120, parent: scene.root })
      .animate({ rotation: Math.PI * 2 }, { duration: 1000, loop: true })
      .start();
    createRenderEffect(() => {
      if (broken()) throw new Error('the data load failed');
    });
  });
  await turns();
  const { created } =
    await import('../../../renderer/tests/fakes/roku-sdk.mjs');
  const labels = created.label ?? 0;
  setBroken(true);
  expect(reported).toHaveLength(1);
  expect(reported[0]).toMatch(/^ROKU_APP_ERROR .*data load failed/);
  // No boot error screen (its title and detail are labels).
  expect(created.label ?? 0).toBe(labels);
});

test('the default mode signals once after the first frame of a static screen', async () => {
  const scene = mount({}, (scene) => {
    scene.createNode({
      x: 0,
      y: 0,
      w: 1920,
      h: 1080,
      color: 0x000000ff,
      parent: scene.root,
    });
  });
  await turns();
  expect(scene.idles()).toBe(1);
  expect(beacons).toEqual(['AppLaunchComplete']);
  expect(flushesAt).toEqual([1]);
  launchReady();
  await turns();
  expect(beacons).toEqual(['AppLaunchComplete']);
});

test("manual mode sends nothing on the first frame, then on the app's launchReady()", async () => {
  mount({ launch: 'manual' }, (scene) => {
    scene.createNode({
      x: 0,
      y: 0,
      w: 100,
      h: 100,
      color: 0x000000ff,
      parent: scene.root,
    });
  });
  await turns();
  expect(beacons).toEqual([]);
  launchReady();
  expect(beacons).toEqual(['AppLaunchComplete']);
});
