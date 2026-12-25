import * as v from 'vitest';
import { playerConformance } from '../../video/conformance.mjs';
import { rokuVideo } from '../../video/roku.mjs';
import { rokuVideoSurface } from '../hosts/roku/video-surface.js';
import { rokuVideoHost } from './roku-video-host.mjs';

// What Roku OS 16.1 reports for a 404 (docs/evidence).
const NOT_FOUND = {
  code: -1,
  message: 'HTTP error',
  info: {
    category: 'http',
    clipid: 1,
    errcode: 2,
    drmerrcode: 0,
    ignored: false,
    source: 'buffer:reader',
    dbgmsg:
      'reader pick stream error:HTTP error:Transfer error: HTTP response code said error response code:(404):404:extra:content_id:1:err_clip_idx:0:etype:buffer:program_id:',
  },
};

// Every timer and interval the player leaves pending. The model's own
// `elapse` waits on one, which has fired by the time it is counted.
const pending = new Set();
const real = {
  setTimeout: globalThis.setTimeout,
  clearTimeout: globalThis.clearTimeout,
  setInterval: globalThis.setInterval,
  clearInterval: globalThis.clearInterval,
};
v.beforeAll(() => {
  globalThis.setTimeout = (handler, ms, ...rest) => {
    const id = real.setTimeout(
      (...args) => {
        pending.delete(id);
        handler(...args);
      },
      ms,
      ...rest,
    );
    pending.add(id);
    return id;
  };
  globalThis.clearTimeout = (id) => {
    pending.delete(id);
    real.clearTimeout(id);
  };
  globalThis.setInterval = (handler, ms, ...rest) => {
    const id = real.setInterval(handler, ms, ...rest);
    pending.add(id);
    return id;
  };
  globalThis.clearInterval = (id) => {
    pending.delete(id);
    real.clearInterval(id);
  };
});
v.afterAll(() => Object.assign(globalThis, real));

v.describe('Roku player behind the player contract', () => {
  let host;
  const harness = {
    // The `videoPlayer` service on a surface of the host's `videoSurface`,
    // placed over the whole scene, as `<Video>` makes it.
    create() {
      host = rokuVideoHost({
        failures: { 'https://example.test/missing.mp4': NOT_FOUND },
      });
      const surface = rokuVideoSurface(host).create();
      surface.place({ x: 0, y: 0, width: 1920, height: 1080 });
      return rokuVideo.create(surface);
    },
    source: { src: 'https://example.test/movie.mp4' },
    missing: { src: 'https://example.test/missing.mp4' },
    missingCode: 'not-found',
    outage: {
      begin: () => host.outage(true),
      end: () => host.outage(false),
    },
    elapse: (seconds) => host.elapse(seconds),
    tolerance: 0,
    scheduled: () => pending.size,
  };
  for (const c of playerConformance(harness)) v.it(c.name, c.run);

  v.it('reports what SceneGraph can do', () => {
    const player = harness.create();
    v.expect(player.capabilities).toEqual({
      engine: 'scenegraph',
      rate: false,
      volume: false,
      mute: true,
      audioTracks: true,
      textTracks: true,
      quality: false,
      headers: true,
      drm: ['widevine', 'playready'],
      pip: false,
      autoPip: false,
      backgroundAudio: false,
    });
  });

  v.it('opens a source in one command, positioned by the host', async () => {
    const player = harness.create();
    await player.load({
      src: 'https://example.test/stream',
      type: 'application/vnd.apple.mpegurl',
      headers: { Authorization: 'Bearer x' },
      startAt: 3,
    });
    // After the surface's placement, one command.
    v.expect(host.commands().slice(1)).toEqual([
      {
        op: 'open',
        url: 'https://example.test/stream',
        streamFormat: 'hls',
        httpHeaders: ['Authorization:Bearer x'],
        live: false,
        startAt: 3,
        paused: true,
        mute: false,
        seq: host.source,
      },
    ]);
    // The firmware started there: no seek after the open.
    v.expect(host.sets.some(([field]) => field === 'seek')).toBe(false);
    v.expect(player.snapshot).toMatchObject({
      state: 'paused',
      position: 3,
      duration: 10,
      seekableRange: { start: 0, end: 10 },
    });
    const source = host.source;
    await player.dispose();
    v.expect(host.commands().at(-1)).toMatchObject({ op: 'stop', source });
  });
});
