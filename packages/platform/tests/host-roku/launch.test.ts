// The Roku launch beacons (hosts/roku/services.ts createRokuLaunch, and the
// `launch` service the SDK's launchReady/launchDialog reach). Certification
// times a launch to AppLaunchComplete; dialogs before home are marked with
// AppDialogInitiate/AppDialogComplete. The firmware's SignalBeacon is faked
// through the `roku` global the host reads it from.
import * as v from 'vitest';
import { vi } from 'vitest';
import { createKeySource } from '../../hosts/roku/keys.js';
import {
  createRokuLaunch,
  rokuServices,
  type RokuLaunchMode,
} from '../../hosts/roku/services.js';
import { launchDialog, launchReady } from '../../src/sdk/launch.js';
import { installServices, resetServices } from '../../src/sdk/registry.js';

vi.mock('@roku-sdk/rsg-ts/runtime', () => ({
  getAppInfo: () => ({ getManifestValue: () => '' }),
  getDeviceInfo: () => undefined,
  getRegistry: () => Promise.reject(new Error('no registry in this test')),
}));

/** The beacons the firmware received, in order. */
let beacons: string[];
/** What the host put on the console. */
let reported: string[];
/** Every timer anything asked for. */
let timers: ReturnType<typeof vi.fn>[];

v.beforeEach(() => {
  beacons = [];
  reported = [];
  vi.stubGlobal('roku', {
    getRuntimeSingletonSync(name: string) {
      if (name !== 'SignalBeacon') throw new Error('not faked: ' + name);
      return { signal: (beacon: string) => beacons.push(beacon) };
    },
  });
  vi.spyOn(console, 'error').mockImplementation((text: unknown) => {
    reported.push(String(text));
  });
  timers = [
    vi.spyOn(globalThis, 'setTimeout'),
    vi.spyOn(globalThis, 'setInterval'),
  ] as unknown as ReturnType<typeof vi.fn>[];
});

v.afterEach(() => {
  // No mode, no call and no video event creates a timer.
  for (const timer of timers) v.expect(timer).not.toHaveBeenCalled();
  resetServices();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The anchor's video layer: listeners the test feeds `state` events to. */
function videoLayer() {
  const listeners = new Set<(event: unknown) => void>();
  return {
    listeners,
    subscribe(listener: (event: unknown) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** One write, as components/SolidVideo.brs makes it: an array of events. */
    state(state: string) {
      for (const listener of Array.from(listeners))
        listener([{ type: 'state', state, position: 0, duration: 60, seq: 1 }]);
    },
    send(event: unknown) {
      for (const listener of Array.from(listeners)) listener(event);
    },
  };
}

function launch(mode?: RokuLaunchMode) {
  const video = videoLayer();
  return { video, ...createRokuLaunch(mode, video.subscribe) };
}

v.describe('first-frame (the default)', () => {
  v.it('signals once, on the first frame', () => {
    const { firstFrame, port, video } = launch();
    // Nothing listens to the video layer in this mode.
    v.expect(video.listeners.size).toBe(0);
    v.expect(beacons).toEqual([]);
    firstFrame();
    v.expect(beacons).toEqual(['AppLaunchComplete']);
    firstFrame();
    v.expect(beacons).toEqual(['AppLaunchComplete']);
    // The app's own call is ignored in this mode, before or after the beacon.
    port.ready();
    port.ready({ after: 'playback' });
    v.expect(beacons).toEqual(['AppLaunchComplete']);
    v.expect(reported).toEqual([]);
  });

  v.it('ignores a ready() before the first frame', () => {
    const { firstFrame, port } = launch('first-frame');
    port.ready();
    v.expect(beacons).toEqual([]);
    firstFrame();
    v.expect(beacons).toEqual(['AppLaunchComplete']);
  });
});

v.describe('manual', () => {
  v.it('ignores the first frame and signals on ready(), once', () => {
    const { firstFrame, port } = launch('manual');
    firstFrame();
    v.expect(beacons).toEqual([]);
    port.ready();
    v.expect(beacons).toEqual(['AppLaunchComplete']);
    port.ready();
    port.ready({ after: 'playback' });
    firstFrame();
    v.expect(beacons).toEqual(['AppLaunchComplete']);
    v.expect(reported).toEqual([]);
  });

  v.it("after: 'playback' waits for a playing state, not buffering", () => {
    const { port, video } = launch('manual');
    port.ready({ after: 'playback' });
    v.expect(beacons).toEqual([]);
    video.state('buffering');
    video.send({ type: 'position', position: 0, seq: 2 });
    video.send({ type: 'ready', seq: 3 });
    video.send(null);
    v.expect(beacons).toEqual([]);
    video.state('playing');
    v.expect(beacons).toEqual(['AppLaunchComplete']);
    // It stops listening once the launch is complete.
    v.expect(video.listeners.size).toBe(0);
    video.state('paused');
    video.state('playing');
    v.expect(beacons).toEqual(['AppLaunchComplete']);
  });

  v.it("after: 'playback' signals at once when the video already plays", () => {
    const { port, video } = launch('manual');
    video.state('buffering');
    video.state('playing');
    v.expect(beacons).toEqual([]);
    port.ready({ after: 'playback' });
    v.expect(beacons).toEqual(['AppLaunchComplete']);
  });

  v.it('a video that played and paused again is waited for', () => {
    const { port, video } = launch('manual');
    video.state('playing');
    video.state('paused');
    port.ready({ after: 'playback' });
    v.expect(beacons).toEqual([]);
    video.state('playing');
    v.expect(beacons).toEqual(['AppLaunchComplete']);
  });

  v.it(
    'a plain ready() ends a wait for playback (playback failed, home shown)',
    () => {
      const { port, video } = launch('manual');
      port.ready({ after: 'playback' });
      video.state('error');
      v.expect(beacons).toEqual([]);
      port.ready();
      v.expect(beacons).toEqual(['AppLaunchComplete']);
      v.expect(video.listeners.size).toBe(0);
    },
  );

  v.it('marks a dialog before home, in order', () => {
    const { port } = launch('manual');
    port.dialog('start');
    port.dialog('end');
    port.dialog('start');
    port.dialog('end');
    port.ready();
    v.expect(beacons).toEqual([
      'AppDialogInitiate',
      'AppDialogComplete',
      'AppDialogInitiate',
      'AppDialogComplete',
      'AppLaunchComplete',
    ]);
    v.expect(reported).toEqual([]);
  });

  v.it('reports a misplaced dialog call and sends nothing for it', () => {
    const { port } = launch('manual');
    v.expect(() => port.dialog('end')).not.toThrow();
    port.dialog('start');
    port.dialog('start');
    port.dialog('end');
    port.dialog('nope' as never);
    v.expect(beacons).toEqual(['AppDialogInitiate', 'AppDialogComplete']);
    port.ready();
    port.dialog('start');
    port.dialog('end');
    v.expect(beacons).toEqual([
      'AppDialogInitiate',
      'AppDialogComplete',
      'AppLaunchComplete',
    ]);
    v.expect(reported).toEqual([
      "ROKU_LAUNCH dialog('end') with no dialog open",
      "ROKU_LAUNCH dialog('start') while a dialog is open",
      'ROKU_LAUNCH dialog(nope): the phase is start or end',
      "ROKU_LAUNCH dialog('start') after the launch completed: dialog beacons mark a dialog before home",
      "ROKU_LAUNCH dialog('end') after the launch completed: dialog beacons mark a dialog before home",
    ]);
  });

  v.it('ends an open dialog before the launch completes', () => {
    const { port } = launch('manual');
    port.dialog('start');
    port.ready();
    v.expect(beacons).toEqual([
      'AppDialogInitiate',
      'AppDialogComplete',
      'AppLaunchComplete',
    ]);
    v.expect(reported).toEqual([
      'ROKU_LAUNCH the launch completed while a dialog was open; it is ended here',
    ]);
  });
});

v.describe('a boot error', () => {
  for (const mode of ['first-frame', 'manual'] as const)
    v.it(`completes the launch at once (${mode})`, () => {
      const { complete, firstFrame, port, video } = launch(mode);
      complete();
      v.expect(beacons).toEqual(['AppLaunchComplete']);
      v.expect(video.listeners.size).toBe(0);
      firstFrame();
      port.ready();
      complete();
      v.expect(beacons).toEqual(['AppLaunchComplete']);
    });
});

v.it(
  'an unknown mode is reported and the first frame completes the launch',
  () => {
    // A plain-JavaScript app or a config with a typo: without the fallback no
    // mode completed the launch, and the firmware never got the beacon.
    const { firstFrame, port, video } = launch('Manual' as RokuLaunchMode);
    v.expect(video.listeners.size).toBe(0);
    port.ready();
    v.expect(beacons).toEqual([]);
    firstFrame();
    v.expect(beacons).toEqual(['AppLaunchComplete']);
    v.expect(reported).toEqual([
      "ROKU_LAUNCH launch: Manual is not 'first-frame' or 'manual'; the first frame completes the launch",
    ]);
  },
);

v.it('a dialog call after the first frame names the mode', () => {
  const { firstFrame, port } = launch();
  firstFrame();
  port.dialog('start');
  v.expect(beacons).toEqual(['AppLaunchComplete']);
  v.expect(reported).toEqual([
    "ROKU_LAUNCH dialog('start') after the launch completed: dialog beacons mark a dialog before home; the first frame completed it (rokuHost({ launch: 'manual' }) lets the app complete it)",
  ]);
});

v.it('a beacon the firmware refuses is reported, not thrown', () => {
  vi.stubGlobal('roku', {
    getRuntimeSingletonSync() {
      throw new Error('no SignalBeacon');
    },
  });
  const { port } = launch('manual');
  v.expect(() => port.ready()).not.toThrow();
  v.expect(reported).toHaveLength(1);
  v.expect(reported[0]).toMatch(
    /^ROKU_BEACON AppLaunchComplete not sent .*no SignalBeacon/,
  );
});

v.describe('the launch service', () => {
  v.it('carries launchReady and launchDialog to the beacons', () => {
    const video = videoLayer();
    const roku = createRokuLaunch('manual', video.subscribe);
    const remove = installServices(
      rokuServices('app', createKeySource(), undefined, roku),
    );
    launchDialog('start');
    launchDialog('end');
    launchReady({ after: 'playback' });
    // In the caller's turn: no tick between the call and the beacon.
    v.expect(beacons).toEqual(['AppDialogInitiate', 'AppDialogComplete']);
    video.state('playing');
    v.expect(beacons).toEqual([
      'AppDialogInitiate',
      'AppDialogComplete',
      'AppLaunchComplete',
    ]);
    remove();
  });

  v.it('rokuServices installs it in first-frame mode by default', () => {
    const remove = installServices(rokuServices('app', createKeySource()));
    launchReady();
    v.expect(beacons).toEqual([]);
    remove();
  });

  v.it('does nothing where no host provides it', () => {
    v.expect(() => {
      launchReady();
      launchReady({ after: 'playback' });
      launchDialog('start');
      launchDialog('end');
    }).not.toThrow();
    v.expect(beacons).toEqual([]);
    v.expect(reported).toEqual([]);
  });
});
