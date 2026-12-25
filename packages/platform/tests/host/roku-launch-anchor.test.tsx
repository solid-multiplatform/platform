// The Roku anchor (hosts/roku/anchor.tsx) mounted with the SceneGraph SDK
// faked: which of the scene's first frame, the app's launchReady() and the
// video layer's events send the AppLaunchComplete beacon in each launch mode,
// and that a boot error sends it at once.
import { createRenderEffect, createRoot, createSignal } from 'solid-js';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { HostContext } from '../../src/host.js';
import { launchDialog, launchReady } from '../../src/sdk/launch.js';
import { created } from '../stubs/roku-solid.mjs';

// `@roku-sdk/rsg-ts` and `@roku-sdk/components` are tests/stubs/roku-sdk.mjs
// (vitest.config.ts): the anchor's definition is its setup function.
vi.mock('@roku-sdk/solid', async () => {
  const solid = await import('solid-js');
  const stub = await import('../stubs/roku-solid.mjs');
  return {
    ...stub,
    catchError: solid.catchError,
    createEffect: solid.createEffect,
    onCleanup: solid.onCleanup,
    onMount: solid.onMount,
  };
});
// The scene: only when it has written the pending updates (its first frame)
// matters here. tests/host/roku-launch-scene.test.tsx runs the real one.
vi.mock('@solid-multiplatform/renderer/roku', () => ({
  SceneGraphRenderer: class {
    static last: { frame(): void } | undefined;
    private written: (() => void)[] = [];
    constructor() {
      (this.constructor as { last?: unknown }).last = this;
    }
    reprocessUpdates(callback: () => void) {
      this.written.push(callback);
    }
    frame() {
      const written = this.written;
      this.written = [];
      for (const callback of written) callback();
    }
  },
}));
vi.mock('@roku-sdk/rsg-ts/runtime', () => ({
  getAppInfo: () => ({ getManifestValue: () => '' }),
  getDeviceInfo: () => undefined,
  getRegistry: () => Promise.reject(new Error('no registry in this test')),
}));

const { createAnchor } = await import('../../hosts/roku/anchor.js');
const { SceneGraphRenderer } =
  (await import('@solid-multiplatform/renderer/roku')) as unknown as {
    SceneGraphRenderer: { last?: { frame(): void } };
  };

let beacons: string[];
let reported: string[];
let dispose: (() => void) | undefined;

beforeEach(() => {
  beacons = [];
  reported = [];
  SceneGraphRenderer.last = undefined;
  vi.stubGlobal('roku', {
    getRuntimeSingletonSync(name: string) {
      if (name !== 'SignalBeacon') throw new Error('not faked: ' + name);
      return { signal: (beacon: string) => beacons.push(beacon) };
    },
  });
  vi.spyOn(console, 'error').mockImplementation((text: unknown) => {
    reported.push(String(text));
  });
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Setup = (
  inputs: { readonly videoevent: string },
  outputs: Record<string, (value: unknown) => void>,
) => unknown;

/**
 * Mounts the anchor as SceneGraph would, with `app` as the app's start.
 * Returns the scene's first frame and the video layer's input field.
 */
function mount(
  options: Parameters<typeof createAnchor>[1],
  app: (context: HostContext<object>) => void = (context) => {
    context.createRenderer({} as never);
  },
) {
  const [videoevent, setVideoEvent] = createSignal('');
  let seq = 0;
  createRoot((done) => {
    dispose = done;
    const setup = createAnchor((context) => {
      app(context);
      return () => {};
    }, options) as unknown as Setup;
    setup(
      {
        get videoevent() {
          return videoevent();
        },
      },
      { exitApp: () => {}, videocommand: () => {} },
    );
  });
  return {
    frame: () => SceneGraphRenderer.last!.frame(),
    /**
     * One write of the video layer's input field, as
     * components/SolidVideo.brs makes it: a JSON array of state events.
     */
    videoState: (...states: string[]) =>
      setVideoEvent(
        JSON.stringify(
          states.map((state) => ({
            type: 'state',
            state,
            position: 0,
            duration: 60,
            seq: ++seq,
            source: 1,
          })),
        ),
      ),
    /**
     * The end of an open, as components/SolidVideo.brs reports it: `ready`
     * in the state the source starts in (no `state` event before it), then
     * its tracks.
     */
    videoReady: (state: 'playing' | 'paused') =>
      setVideoEvent(
        JSON.stringify([
          { type: 'ready', state, position: 0, duration: 60, seq: ++seq },
          { type: 'tracks', audio: [], text: [], seq: ++seq },
        ]),
      ),
  };
}

test('by default the first frame completes the launch, once', () => {
  const scene = mount({});
  expect(beacons).toEqual([]);
  scene.frame();
  expect(beacons).toEqual(['AppLaunchComplete']);
  launchReady();
  expect(beacons).toEqual(['AppLaunchComplete']);
});

test("launch: 'manual' waits for the app's launchReady()", () => {
  const scene = mount({ launch: 'manual' });
  scene.frame();
  expect(beacons).toEqual([]);
  launchDialog('start');
  launchDialog('end');
  launchReady();
  launchReady();
  expect(beacons).toEqual([
    'AppDialogInitiate',
    'AppDialogComplete',
    'AppLaunchComplete',
  ]);
});

test("launchReady({ after: 'playback' }) waits for the video layer to play", () => {
  const scene = mount({ launch: 'manual' });
  scene.frame();
  launchReady({ after: 'playback' });
  scene.videoState('buffering');
  expect(beacons).toEqual([]);
  scene.videoState('playing');
  expect(beacons).toEqual(['AppLaunchComplete']);
});

test('a deep link that opens playing signals on the ready that ends the open', () => {
  const scene = mount({ launch: 'manual' });
  scene.frame();
  launchReady({ after: 'playback' });
  scene.videoReady('playing');
  expect(beacons).toEqual(['AppLaunchComplete']);
});

test('a source that opens paused is waited for until it plays', () => {
  const scene = mount({ launch: 'manual' });
  scene.frame();
  launchReady({ after: 'playback' });
  scene.videoReady('paused');
  expect(beacons).toEqual([]);
  scene.videoState('playing');
  expect(beacons).toEqual(['AppLaunchComplete']);
});

test('a write that carries several events is read in order', () => {
  const scene = mount({ launch: 'manual' });
  scene.frame();
  scene.videoState('buffering', 'playing', 'paused');
  launchReady({ after: 'playback' });
  // The last state of the write is paused: wait for playing again.
  expect(beacons).toEqual([]);
  scene.videoState('buffering', 'playing');
  expect(beacons).toEqual(['AppLaunchComplete']);
});

const errorScreen = () =>
  created.some(
    (node: { props: Record<string, unknown> }) =>
      node.props.text === 'This app could not start',
  );

// A throw in the app's start itself, and one in its first render, which
// Solid hands to the anchor's error handler after the anchor's mount.
const failures = {
  start: () => {
    throw new Error('the app could not start');
  },
  render: (context: HostContext<object>) => {
    context.createRenderer({} as never);
    createRenderEffect(() => {
      throw new Error('the app could not start');
    });
  },
};
for (const mode of ['first-frame', 'manual'] as const)
  for (const [where, app] of Object.entries(failures))
    test(`a boot error in the app's ${where} shows the error screen and completes the launch at once (${mode})`, () => {
      created.length = 0;
      mount({ launch: mode }, app);
      expect(beacons).toEqual(['AppLaunchComplete']);
      expect(errorScreen()).toBe(true);
      expect(reported).toHaveLength(1);
      expect(reported[0]).toMatch(/^ROKU_BOOT_ERROR .*could not start/);
      // A first frame (the error screen's) sends nothing more.
      SceneGraphRenderer.last?.frame();
      launchReady();
      expect(beacons).toEqual(['AppLaunchComplete']);
    });
