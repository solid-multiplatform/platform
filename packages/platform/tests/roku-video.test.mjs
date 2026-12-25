import * as v from 'vitest';
import { vi } from 'vitest';
import { createRokuPlayer, rokuVideo } from '../../video/roku.mjs';
import { createKeySource } from '../hosts/roku/keys.js';
import { rokuServices } from '../hosts/roku/services.js';
import { rokuVideoSurface } from '../hosts/roku/video-surface.js';
import { rokuVideoHost } from './roku-video-host.mjs';

// Lets the bridge, the host and the firmware run.
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const failure = async (promise) => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('resolved');
};

// The firmware the Roku host's service map reads as it is made.
vi.mock('@roku-sdk/rsg-ts/runtime', () => ({
  getAppInfo: () => ({ getManifestValue: () => '' }),
  getDeviceInfo: () => undefined,
  getRegistry: () => Promise.reject(new Error('no registry in this test')),
}));

// The whole scene: what a full-screen `<Video>` places.
const FULL = { x: 0, y: 0, width: 1920, height: 1080 };

/** The host's surface over `host`, placed over the whole scene. */
function placed(host) {
  const surface = rokuVideoSurface(host).create();
  surface.place(FULL);
  return surface;
}

v.describe('Roku video bridge', () => {
  v.it(
    'sends the commands of one turn as one array, in order, with counters that only grow',
    async () => {
      const host = rokuVideoHost();
      const player = createRokuPlayer(host);
      await player.load({ src: 'https://example.test/a.mp4' });
      const before = host.writes.length;
      // One turn: an app selects audio and captions together.
      void player.selectAudioTrack('a2');
      void player.selectTextTrack('eia608/1');
      await settle();
      v.expect(host.writes.length).toBe(before + 1);
      const write = host.writes[before];
      v.expect(write.map((command) => command.op)).toEqual([
        'audioTrack',
        'textTrack',
      ]);
      v.expect(write[1].seq).toBeGreaterThan(write[0].seq);
      // Both reached the node.
      v.expect(host.video.audioTrack).toBe('a2');
      v.expect(host.video.subtitleTrack).toBe('eia608/1');
      v.expect(player.snapshot).toMatchObject({
        audioTrack: 'a2',
        textTrack: 'eia608/1',
      });

      // A channel change: one player goes, the next opens, in one turn.
      const next = createRokuPlayer(host);
      void player.dispose();
      void next.load({ src: 'https://example.test/b.mp4' });
      await settle();
      const change = host.writes.at(-1);
      v.expect(change.map((command) => command.op)).toEqual(['stop', 'open']);
      v.expect(change[1].seq).toBeGreaterThan(change[0].seq);
      const seqs = host.commands().map((command) => command.seq);
      v.expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
      v.expect(new Set(seqs).size).toBe(seqs.length);
      await settle();
      v.expect(next.snapshot.state).toBe('paused');
      v.expect(host.source).toBe(change[1].seq);
      await next.dispose();
    },
  );

  v.it(
    'drops a command or an event that belongs to another source',
    async () => {
      const host = rokuVideoHost();
      placed(host);
      const first = createRokuPlayer(host);
      const second = createRokuPlayer(host);
      await first.load({ src: 'https://example.test/a.mp4' });
      await second.load({ src: 'https://example.test/b.mp4' });
      // The first player's source is gone: its pause and stop do nothing.
      await first.pause();
      await first.stop();
      await settle();
      v.expect(host.video.content?.url).toBe('https://example.test/b.mp4');
      v.expect(host.video.visible).toBe(true);
      await second.play();
      await settle();
      v.expect(second.snapshot.state).toBe('playing');
      v.expect(first.snapshot.state).toBe('idle');
      await second.dispose();
      await first.dispose();
    },
  );

  v.it(
    'two wrappers of one bridge never give two sources the same number',
    async () => {
      const host = rokuVideoHost();
      // A traced bridge, or a surface's container: a new object each.
      const wrap = () => ({ ...host, send: (json) => host.send(json) });
      const first = createRokuPlayer(wrap());
      const second = createRokuPlayer(wrap());
      await first.load({ src: 'https://example.test/a.mp4' });
      await second.load({ src: 'https://example.test/b.mp4' });
      const opens = host.commands().filter((command) => command.op === 'open');
      v.expect(opens[1].seq).not.toBe(opens[0].seq);
      // The first player's source is gone: its play reaches nothing.
      await first.play();
      await settle();
      v.expect(host.video.content.url).toBe('https://example.test/b.mp4');
      v.expect(host.video.state).toBe('paused');
      v.expect(second.snapshot.state).toBe('paused');
      await second.dispose();
      await first.dispose();
    },
  );

  v.it('five loads in one second end on the last source', async () => {
    const host = rokuVideoHost();
    const player = createRokuPlayer(host);
    const loads = [1, 2, 3, 4, 5].map((n) =>
      player.load({ src: `https://example.test/${n}.mp4` }, { play: true }),
    );
    const results = await Promise.allSettled(loads);
    v.expect(results.map((result) => result.status)).toEqual([
      'rejected',
      'rejected',
      'rejected',
      'rejected',
      'fulfilled',
    ]);
    v.expect(results[0].reason.code).toBe('aborted');
    v.expect(host.video.content.url).toBe('https://example.test/5.mp4');
    v.expect(player.snapshot.state).toBe('playing');
    // Every open reached the host: none was lost.
    v.expect(
      host
        .commands()
        .filter((command) => command.op === 'open')
        .map((command) => command.url),
    ).toEqual([1, 2, 3, 4, 5].map((n) => `https://example.test/${n}.mp4`));
    await player.dispose();
  });
});

v.describe('Roku sources', () => {
  v.it(
    'sends the format, headers, DRM and live of each source in its open',
    async () => {
      const host = rokuVideoHost();
      const player = createRokuPlayer(host);
      const loading = player.load({
        src: 'https://example.test/channel?id=7',
        type: 'application/x-mpegURL',
        headers: { 'X-A': '1' },
        live: true,
        startAt: 30,
        drm: {
          widevine: {
            licenseUrl: 'https://licence.test/wv',
            headers: { 'X-Token': 't' },
          },
        },
      });
      await settle();
      v.expect(host.commands()[0]).toEqual({
        op: 'open',
        url: 'https://example.test/channel?id=7',
        streamFormat: 'hls',
        httpHeaders: ['X-A:1', 'X-Token:t'],
        drmParams: {
          keySystem: 'widevine',
          licenseServerURL: 'https://licence.test/wv',
        },
        live: true,
        // A live stream starts at its live edge.
        startAt: 0,
        paused: true,
        mute: false,
        seq: host.source,
      });
      await loading;
      v.expect(host.video.content).toMatchObject({
        streamFormat: 'hls',
        httpHeaders: ['X-A:1', 'X-Token:t'],
        live: true,
      });
      v.expect(host.video.content.playStart).toBeUndefined();
      // Live, with no window yet: it cannot seek, or go live.
      v.expect(player.snapshot).toMatchObject({
        live: true,
        duration: null,
        seekableRange: null,
        liveEdge: null,
      });
      v.expect((await failure(player.seek(5))).code).toBe('unsupported');
      v.expect((await failure(player.seekToLive())).code).toBe('unsupported');
      await player.dispose();
    },
  );

  v.it.each([
    ['https://x.test/a.mp4', undefined, 'mp4'],
    ['https://x.test/a.MOV?token=1', undefined, 'mp4'],
    ['https://x.test/a.mkv', undefined, 'mkv'],
    ['https://x.test/a.mp3', undefined, 'mp3'],
    ['https://x.test/song', 'audio/mpeg', 'mp3'],
    ['https://x.test/film', 'video/mp4; codecs="avc1.42E01E"', 'mp4'],
    ['https://x.test/a.mpd', undefined, 'dash'],
    ['https://x.test/a', 'application/dash+xml', 'dash'],
    ['https://x.test/a.m3u8', undefined, 'hls'],
  ])('plays %s (type %s) as %s', async (src, type, format) => {
    const host = rokuVideoHost();
    const player = createRokuPlayer(host);
    await player.load({ src, type });
    v.expect(host.commands()[0].streamFormat).toBe(format);
    await player.dispose();
  });

  v.it(
    'rejects a file the firmware does not play, and releases the source before',
    async () => {
      const host = rokuVideoHost();
      const player = createRokuPlayer(host);
      await player.load({ src: 'https://example.test/a.mp4' });
      for (const source of [
        { src: 'https://example.test/film.avi' },
        { src: 'https://example.test/film' },
        { src: 'https://example.test/film.mp4', type: 'video/webm' },
      ]) {
        const error = await failure(player.load(source));
        v.expect(error.code).toBe('unsupported-format');
        v.expect(player.snapshot.state).toBe('error');
      }
      await settle();
      v.expect(
        host.commands().filter((command) => command.op === 'open'),
      ).toHaveLength(1);
      v.expect(host.source).toBe(0);
      v.expect(host.video.visible).toBe(false);
      await player.dispose();
    },
  );

  v.it(
    'has no rate: no setRate of its own, no fast-forward or rewind',
    async () => {
      const host = rokuVideoHost();
      const player = createRokuPlayer(host);
      v.expect(player.capabilities.rate).toBe(false);
      v.expect(
        Object.keys(player).filter((name) => /forward|rewind/i.test(name)),
      ).toEqual([]);
      await player.load({ src: 'https://example.test/a.mp4' });
      const error = await failure(player.setRate(2));
      v.expect(error.name).toBe('CapabilityError');
      v.expect(error.capability).toBe('rate');
      await player.dispose();
    },
  );

  v.it('takes the key systems the device has, in contract names', () => {
    const drm = (features) =>
      createRokuPlayer(rokuVideoHost({ features })).capabilities.drm;
    // The answers are not in yet: the documented pair.
    v.expect(drm(undefined)).toEqual(['widevine', 'playready']);
    v.expect(drm({ widevine: false, playready: true })).toEqual(['playready']);
    v.expect(drm({ hevc: true })).toEqual(['widevine', 'playready']);
    v.expect(drm({ fairplay: true })).not.toContain('fairplay');
  });

  v.it("needs the bridge of the Roku host's surface", () => {
    let error;
    try {
      createRokuPlayer();
    } catch (caught) {
      error = caught;
    }
    v.expect(error?.code).toBe('engine-unavailable');
    const surface = rokuVideoSurface(rokuVideoHost()).create();
    v.expect(rokuVideo.create(surface).capabilities.engine).toBe('scenegraph');
  });
});

v.describe('Roku opens and playback', () => {
  v.it(
    'a paused open is silent and hidden until it is ready, and never plays on the way',
    async () => {
      const host = rokuVideoHost();
      placed(host);
      const player = createRokuPlayer(host);
      await player.setMuted(true);
      await player.setMuted(false);
      const states = [];
      player.subscribe((snapshot) => {
        if (states.at(-1) !== snapshot.state) states.push(snapshot.state);
      });
      const before = host.sets.length;
      await player.load({ src: 'https://example.test/a.mp4', startAt: 4 });
      const open = host.commands().find((command) => command.op === 'open');
      v.expect(open).toMatchObject({ paused: true, mute: false });
      // Muted and hidden from the open until ready, then as asked.
      const sound = host.sets
        .slice(before)
        .filter(([field]) => ['mute', 'visible', 'control'].includes(field));
      v.expect(sound).toEqual([
        ['mute', true],
        ['visible', false],
        ['control', 'play'],
        ['control', 'pause'],
        ['mute', false],
        ['visible', true],
      ]);
      v.expect(states).toEqual(['loading', 'paused']);
      v.expect(player.snapshot.position).toBe(4);
      // The host never told the app it played.
      v.expect(
        host.events.flat().some((event) => event.state === 'playing'),
      ).toBe(false);
      await player.dispose();
    },
  );

  v.it("a muted player's open carries its mute", async () => {
    const host = rokuVideoHost();
    const player = createRokuPlayer(host);
    await player.setMuted(true);
    await player.load({ src: 'https://example.test/a.mp4' });
    v.expect(host.commands()[0].mute).toBe(true);
    v.expect(host.video.mute).toBe(true);
    v.expect(player.snapshot.muted).toBe(true);
    await player.setMuted(false);
    await settle();
    v.expect(host.video.mute).toBe(false);
    await player.dispose();
  });

  v.it(
    'a load that plays is one open: no pause, no resume, no round trip',
    async () => {
      const host = rokuVideoHost();
      const player = createRokuPlayer(host);
      const states = [];
      player.subscribe((snapshot) => {
        if (states.at(-1) !== snapshot.state) states.push(snapshot.state);
      });
      await player.load({ src: 'https://example.test/a.mp4' }, { play: true });
      v.expect(host.commands().map((command) => command.op)).toEqual(['open']);
      v.expect(host.commands()[0].paused).toBe(false);
      v.expect(
        host.sets
          .filter(([field]) => field === 'control')
          .map(([, value]) => value),
      ).toEqual(['play']);
      v.expect(states).toEqual(['loading', 'playing']);
      await player.dispose();
    },
  );

  v.it(
    'play after the end starts again from the start, not a resume',
    async () => {
      const host = rokuVideoHost({ duration: 6 });
      const player = createRokuPlayer(host);
      await player.load({ src: 'https://example.test/a.mp4', startAt: 2 });
      await player.play();
      for (let i = 0; i < 6 && player.snapshot.state !== 'ended'; i++)
        await host.elapse(1);
      v.expect(player.snapshot).toMatchObject({ state: 'ended', position: 6 });
      const from = host.sets.length;
      await player.play();
      await settle();
      const controls = host.sets
        .slice(from)
        .filter(([field]) => field === 'control')
        .map(([, value]) => value);
      v.expect(controls).toEqual(['play']);
      // From 0, not from the source's start at 2.
      v.expect(host.video.content.playStart).toBe(0);
      v.expect(player.snapshot).toMatchObject({
        state: 'playing',
        position: 0,
      });
      await player.dispose();
    },
  );

  v.it('a paused seek stays paused', async () => {
    const host = rokuVideoHost();
    const player = createRokuPlayer(host);
    await player.load({ src: 'https://example.test/a.mp4' });
    await player.seek(5);
    await settle();
    v.expect(host.video.autoplayAfterSeek).toBe(false);
    v.expect(player.snapshot).toMatchObject({ state: 'paused', position: 5 });
    await player.play();
    await player.seek(2);
    await settle();
    v.expect(host.video.autoplayAfterSeek).toBe(true);
    v.expect(player.snapshot.state).toBe('playing');
    await player.dispose();
  });

  v.it(
    'reports buffering only while it wants to play, and sends no seek after an open',
    async () => {
      const listeners = new Set();
      const sent = [];
      const host = {
        send: (json) => sent.push(...JSON.parse(json)),
        subscribe(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      };
      const emit = (...events) => {
        for (const listener of listeners) listener(events);
      };
      const player = createRokuPlayer(host);
      const loading = player.load({
        src: 'https://example.test/a.mp4',
        startAt: 3,
      });
      await settle();
      const source = sent[0].seq;
      // Events of another source, and states before ready, are not this one's.
      emit({ type: 'state', source: source + 1, state: 'playing' });
      emit({ type: 'state', source, state: 'playing', position: 3 });
      v.expect(player.snapshot.state).toBe('loading');
      emit({
        type: 'ready',
        source,
        state: 'paused',
        position: 3,
        duration: 20,
      });
      await loading;
      emit({ type: 'state', source, state: 'buffering', position: 3 });
      v.expect(player.snapshot.state).toBe('paused');
      await player.play();
      emit({ type: 'state', source, state: 'buffering', position: 3 });
      v.expect(player.snapshot.state).toBe('buffering');
      emit({ type: 'state', source, state: 'playing', position: 3 });
      emit({ type: 'position', source, position: 3.5 });
      v.expect(player.snapshot.position).toBe(3.5);
      await settle();
      v.expect(sent.map((command) => command.op)).toEqual(['open', 'play']);
      await player.dispose();
    },
  );
});

v.describe('Roku captions', () => {
  v.it(
    'a track turns captions on as the device setting; none hides them, with no "off" track',
    async () => {
      const host = rokuVideoHost({ captionMode: 'Off' });
      const player = createRokuPlayer(host);
      await player.load({ src: 'https://example.test/a.mp4' });
      // The device setting is off: no captions by default.
      v.expect(player.snapshot.textTrack).toBe(null);
      v.expect(player.snapshot.textTracks).toEqual([
        { id: 'eia608/1', label: 'English CC' },
      ]);
      await player.selectTextTrack('eia608/1');
      await settle();
      v.expect(host.commands().at(-1)).toMatchObject({
        op: 'textTrack',
        id: 'eia608/1',
      });
      v.expect(host.video).toMatchObject({
        subtitleTrack: 'eia608/1',
        globalCaptionMode: 'On',
        suppressCaptions: false,
      });
      v.expect(player.snapshot.textTrack).toBe('eia608/1');

      await player.selectTextTrack(null);
      await settle();
      v.expect(host.commands().at(-1)).toEqual({
        op: 'textTrack',
        source: host.source,
        id: null,
        seq: host.commands().at(-1).seq,
      });
      v.expect(host.video.suppressCaptions).toBe(true);
      v.expect(player.snapshot.textTrack).toBe(null);
      v.expect(
        host.sets.some(
          ([field, value]) => field === 'subtitleTrack' && value === 'off',
        ),
      ).toBe(false);
      // Not restored: the in-app choice is the device's setting now.
      await player.dispose();
      v.expect(host.video.globalCaptionMode).toBe('On');
    },
  );

  v.it('with the device setting on, captions show by default', async () => {
    const host = rokuVideoHost({ captionMode: 'On' });
    const player = createRokuPlayer(host);
    await player.load({ src: 'https://example.test/a.mp4' });
    v.expect(player.snapshot.textTrack).toBe('eia608/1');
    v.expect(
      host.events.flat().find((event) => event.type === 'tracks'),
    ).toMatchObject({ captionmode: 'On' });
    await player.dispose();
  });
});

v.describe('Roku errors', () => {
  // The errorInfo of a 404 on Roku OS 16.1 (docs/evidence), with the status.
  const http = (status) => ({
    code: -1,
    message: 'HTTP error',
    info: {
      category: 'http',
      clipid: 1,
      errcode: 2,
      drmerrcode: 0,
      ignored: false,
      source: 'buffer:reader',
      dbgmsg: `reader pick stream error:HTTP error:Transfer error: HTTP response code said error response code:(${status}):${status}:extra:content_id:1:err_clip_idx:0:etype:buffer:program_id:`,
    },
  });
  v.it.each([
    [{ code: -1, message: 'HTTP error' }, 'network', undefined],
    [
      {
        code: -1,
        message: 'HTTP error',
        info: {
          category: 'http',
          errcode: 1,
          dbgmsg: 'HTTP error: could not connect to http://cdn.tv:443/a.m3u8',
        },
      },
      'network',
      undefined,
    ],
    [
      {
        code: -1,
        message: 'HTTP error',
        info: { category: 'http', errcode: 2, dbgmsg: 'HTTP status 403' },
      },
      'unauthorized',
      403,
    ],
    [
      {
        code: -2,
        message: 'timeout',
        info: { category: 'http', errcode: 1, dbgmsg: 'connection timed out' },
      },
      'network',
      undefined,
    ],
    [
      {
        code: -5,
        message: 'Unsupported',
        info: { category: 'mediaerror', errcode: 1 },
      },
      'unsupported-format',
      undefined,
    ],
    [{ code: -6, message: 'DRM error' }, 'drm', undefined],
    [
      { code: -3, message: 'x', info: { category: 'drm', drmerrcode: 5 } },
      'drm',
      undefined,
    ],
    [http(401), 'unauthorized', 401],
    [http(403), 'unauthorized', 403],
    [http(404), 'not-found', 404],
    [http(410), 'not-found', 410],
    [http(503), 'network', 503],
    [{ code: -3, message: 'ignored' }, 'load-failed', undefined],
    [{ code: -4, message: 'empty list' }, 'load-failed', undefined],
  ])('maps %j to %s', async (firmware, code, status) => {
    const host = rokuVideoHost({
      failures: { 'https://example.test/a.m3u8': firmware },
    });
    const player = createRokuPlayer(host);
    const error = await failure(
      player.load({ src: 'https://example.test/a.m3u8' }),
    );
    v.expect(error.code).toBe(code);
    v.expect(error.status).toBe(status);
    v.expect(error.cause).toMatchObject({ errorCode: firmware.code });
    v.expect(player.snapshot.error).toMatchObject({
      code,
      ...(status && { status }),
    });
    await player.dispose();
  });

  v.it(
    'a failure while playing ends in error, and retry opens it again where it was',
    async () => {
      const listeners = new Set();
      const sent = [];
      const host = {
        send: (json) => sent.push(...JSON.parse(json)),
        subscribe(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      };
      const emit = (...events) => {
        for (const listener of listeners) listener(events);
      };
      const player = createRokuPlayer(host);
      const ready = async (play) => {
        await settle();
        const source = sent.at(-1).seq;
        emit({ type: 'ready', source, state: play, position: 0, duration: 60 });
        return source;
      };
      const loading = player.load(
        { src: 'https://example.test/a.m3u8' },
        { play: true },
      );
      const source = await ready('playing');
      await loading;
      emit({ type: 'position', source, position: 12 });
      emit({
        type: 'error',
        source,
        code: -2,
        message: 'timeout',
        info: { category: 'http' },
      });
      v.expect(player.snapshot).toMatchObject({
        state: 'error',
        position: 12,
        error: { code: 'network' },
      });
      const retrying = player.retry();
      await ready('paused');
      await retrying;
      v.expect(sent.at(-2)).toMatchObject({ op: 'open', startAt: 12 });
      v.expect(sent.at(-1).op).toBe('play');
      await player.dispose();
    },
  );
});

v.describe('Roku interruptions', () => {
  v.it(
    'a dispose during a paused open stops it, hidden and as muted as asked',
    async () => {
      const host = rokuVideoHost();
      const player = createRokuPlayer(host);
      const loading = player.load({ src: 'https://example.test/a.mp4' });
      await Promise.resolve();
      await player.dispose();
      v.expect((await failure(loading)).code).toBe('aborted');
      await settle();
      v.expect(host.commands().map((command) => command.op)).toEqual([
        'open',
        'stop',
      ]);
      v.expect(host.source).toBe(0);
      v.expect(host.video).toMatchObject({ visible: false, mute: false });
    },
  );

  v.it('a mute during a paused open holds when it is ready', async () => {
    const host = rokuVideoHost();
    const player = createRokuPlayer(host);
    const loading = player.load({ src: 'https://example.test/a.mp4' });
    await player.setMuted(true);
    await loading;
    v.expect(host.video.mute).toBe(true);
    await player.setMuted(false);
    await settle();
    v.expect(host.video.mute).toBe(false);
    await player.dispose();
  });

  v.it(
    'a failed paused open gives the node back unmuted and hidden',
    async () => {
      const host = rokuVideoHost({
        failures: { 'https://example.test/x.mp4': { code: -5, message: 'x' } },
      });
      const player = createRokuPlayer(host);
      const error = await failure(
        player.load({ src: 'https://example.test/x.mp4' }),
      );
      v.expect(error.code).toBe('unsupported-format');
      v.expect(host.video).toMatchObject({ visible: false, mute: false });
      await player.dispose();
    },
  );

  v.it(
    'a file the firmware does not play, while another opens, stops that one',
    async () => {
      const host = rokuVideoHost();
      const player = createRokuPlayer(host);
      const first = player.load({ src: 'https://example.test/a.mp4' });
      const second = player.load({ src: 'https://example.test/a.avi' });
      v.expect((await failure(first)).code).toBe('aborted');
      v.expect((await failure(second)).code).toBe('unsupported-format');
      await settle();
      v.expect(host.commands().map((command) => command.op)).toEqual([
        'open',
        'stop',
      ]);
      v.expect(host.source).toBe(0);
      v.expect(host.video.visible).toBe(false);
      await player.dispose();
    },
  );

  v.it('captions on and then off in one turn end off', async () => {
    const host = rokuVideoHost();
    const player = createRokuPlayer(host);
    await player.load({ src: 'https://example.test/a.mp4' });
    void player.selectTextTrack('eia608/1');
    void player.selectTextTrack(null);
    await settle();
    v.expect(host.writes.at(-1).map((command) => command.op)).toEqual([
      'textTrack',
      'textTrack',
    ]);
    v.expect(host.video.suppressCaptions).toBe(true);
    v.expect(player.snapshot.textTrack).toBe(null);
    await player.dispose();
  });
});

v.describe("Roku's video surface", () => {
  v.it(
    "the Roku service map provides videoSurface over the anchor's bridge",
    () => {
      const host = rokuVideoHost();
      const keys = createKeySource();
      const services = rokuServices('app', keys, undefined, undefined, host);
      v.expect(services.videoSurface).toBeTypeOf('function');
      const surface = services.videoSurface().create();
      v.expect(surface.container).toBe(host);
      surface.release();
      // A map made without the anchor's fields has none.
      v.expect('videoSurface' in rokuServices('app', keys)).toBe(false);
    },
  );

  v.it(
    'place moves the Video node in one bounds command, in UI coordinates, and it shows only once placed',
    async () => {
      const host = rokuVideoHost();
      const surface = rokuVideoSurface(host).create();
      const player = rokuVideo.create(surface);
      await player.load({ src: 'https://example.test/a.mp4' }, { play: true });
      // Playing, and not placed: nothing of it is seen.
      v.expect(player.snapshot.state).toBe('playing');
      v.expect(host.video.visible).toBe(false);

      const writes = host.writes.length;
      // An inset rect of a 1920x1080 scene: the node's own units.
      const rect = { x: 100, y: 100, width: 640, height: 360 };
      surface.place({ ...rect, clip: rect });
      await settle();
      v.expect(host.writes.slice(writes)).toEqual([
        [{ op: 'bounds', ...rect, shown: true }],
      ]);
      v.expect(host.video).toMatchObject({
        translation: [100, 100],
        width: 640,
        height: 360,
        visible: true,
      });

      // Half of it scrolled out of a clipping parent: the video plane cannot
      // be clipped, so it shows whole.
      surface.place({
        ...rect,
        y: -80,
        clip: { x: 100, y: 0, width: 640, height: 280 },
      });
      await settle();
      v.expect(host.video).toMatchObject({
        translation: [100, -80],
        visible: true,
      });
      // None of it seen (out of the parent, or at alpha 0): hidden, and
      // still playing.
      surface.place({ ...rect, clip: { x: 100, y: 100, width: 0, height: 0 } });
      await settle();
      v.expect(host.video.visible).toBe(false);
      v.expect(host.video.state).toBe('playing');
      surface.place({ ...rect, clip: rect });
      await settle();
      v.expect(host.video.visible).toBe(true);

      // Its player disposed, then the surface released: stopped and hidden.
      await player.dispose();
      surface.release();
      await settle();
      v.expect(host.commands().slice(-2)).toMatchObject([
        { op: 'stop' },
        { op: 'bounds', shown: false },
      ]);
      v.expect(host.video).toMatchObject({ visible: false, state: 'stopped' });
    },
  );

  v.it(
    'there is one surface: a second throws until the first is released',
    () => {
      const port = rokuVideoSurface(rokuVideoHost());
      const first = port.create();
      let error;
      try {
        port.create();
      } catch (caught) {
        error = caught;
      }
      v.expect(error).toMatchObject({
        name: 'CapabilityError',
        capability: 'videoSurface',
      });
      v.expect(error.message).toMatch(/one video plane/);
      first.release();
      port.create().release();
    },
  );
});
