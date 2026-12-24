/**
 * Streaming through the browser engine, with nothing faked: the HLS fixtures
 * of packages/video/tests/media, served by its `server.mjs` (a plugin of this
 * config, under `/__video/`), played by hls.js over Media Source Extensions
 * in the real browser.
 *
 * The fixtures are VP9 and Opus in fragmented MP4, which Chromium and
 * Firefox decode. Playwright's WebKit is left out, as in video.test.tsx.
 *
 *   pnpm test:webgl tests/webgl/video-stream.test.tsx
 */
import { describe, expect, test } from 'vitest';
import { server, userEvent } from 'vitest/browser';
import { playerConformance } from '../../../video/conformance.mjs';
import type { Player, Source } from '../../../video/contract.mjs';
import { createWebVideo, webVideo } from '../../../video/web.mjs';
import { loadHls } from '../../../video/web-hls.mjs';

const plays = server.browser === 'chromium' || server.browser === 'firefox';
const at = (path: string) => new URL(path, location.origin).href;
const VOD = at('/__video/stream/master.m3u8');
const HLS_TYPE = 'application/vnd.apple.mpegurl';

// The page's own timers, unwrapped: waiting must not count as scheduling.
const sleep = (
  (set) => (ms: number) =>
    new Promise<void>((resolve) => set(resolve, ms))
)(window.setTimeout.bind(window));

// Timers and intervals pending in the page. hls.js schedules with
// `self.setInterval`, which is the same function.
const pending = new Set<number>();
for (const kind of ['Timeout', 'Interval'] as const) {
  const set = window[`set${kind}`].bind(window) as typeof setTimeout;
  const clear = window[`clear${kind}`].bind(window) as typeof clearTimeout;
  (window as never as Record<string, unknown>)[`set${kind}`] = (
    callback: (...args: unknown[]) => void,
    ...rest: unknown[]
  ) => {
    const handle = set(
      (...args: unknown[]) => {
        if (kind === 'Timeout') pending.delete(handle);
        callback(...args);
      },
      ...(rest as [number]),
    ) as unknown as number;
    pending.add(handle);
    return handle;
  };
  (window as never as Record<string, unknown>)[`clear${kind}`] = (
    handle: number,
  ) => {
    pending.delete(handle);
    clear(handle);
  };
}

// Work per presented frame: the vendored engine asked for every one.
const perFrame = { callbacks: 0, quality: 0 };
const proto = HTMLVideoElement.prototype as unknown as Record<
  string,
  (...args: unknown[]) => unknown
>;
for (const [name, field] of [
  ['requestVideoFrameCallback', 'callbacks'],
  ['getVideoPlaybackQuality', 'quality'],
] as const) {
  const method = proto[name];
  if (method)
    proto[name] = function (this: unknown, ...args: unknown[]) {
      perFrame[field]++;
      return method.apply(this, args);
    };
}

async function until(check: () => boolean, what: string, ms = 15000) {
  const end = performance.now() + ms;
  while (!check()) {
    if (performance.now() > end) throw new Error('never: ' + what);
    await sleep(50);
  }
}

const containers: HTMLElement[] = [];
const mse = createWebVideo({ hls: 'mse' });

async function create(port = mse) {
  const container = document.createElement('div');
  container.style.cssText = 'width:160px;height:90px';
  document.body.append(container);
  containers.push(container);
  const player = port.create({ container, place() {}, release() {} });
  await player.setMuted(true);
  return { player, container, video: container.querySelector('video')! };
}

/** Loads `source`, plays it, and waits for `seconds` of it. */
async function play(player: Player, source: Source, seconds = 1) {
  await player.load(source);
  await player.play();
  await until(() => player.snapshot.state === 'playing', 'playing');
  const from = player.snapshot.position;
  await until(
    () => player.snapshot.position >= from + seconds,
    seconds + ' s of playback',
  );
}

async function stats(session: string) {
  const response = await fetch(at('/__video/stats?session=' + session));
  return (await response.json()) as {
    playlists: number;
    segments: number;
    failed: number;
    log: { path: string; token: string | null }[];
  };
}

/** Fails the session's next `fail` segment requests: a count, `all` or 0. */
async function outage(session: string, fail: number | 'all') {
  await fetch(at(`/__video/outage?session=${session}&fail=${fail}`));
}

/** Resolves once the element has sought, and the engine has heard it. */
const seeked = (video: HTMLVideoElement) =>
  new Promise<void>((resolve) =>
    video.addEventListener('seeked', () => resolve(), { once: true }),
  );

function cleanUp() {
  for (const container of containers.splice(0)) container.remove();
}

describe.runIf(plays)('HLS through hls.js', () => {
  const harness = {
    create: async () => (await create()).player,
    source: { src: VOD },
    missing: { src: at('/__video/stream/missing.m3u8') },
    missingCode: 'not-found' as const,
    // A live window of 4 s that moves from the first request of the run.
    live: {
      src: at('/__video/live/master.m3u8?session=conformance-' + Date.now()),
    },
    elapse: (seconds: number) => sleep(seconds * 1000),
    scheduled: () => pending.size,
    // Picture-in-picture only from a user's gesture: a real click.
    async gesture(action: () => Promise<void>) {
      const button = document.createElement('button');
      button.textContent = 'gesture';
      document.body.append(button);
      const done = new Promise<void>((resolve, reject) => {
        button.onclick = () => void action().then(resolve, reject);
      });
      try {
        await userEvent.click(button);
        await done;
      } finally {
        button.remove();
      }
    },
  };

  for (const c of playerConformance(harness))
    test('conformance: ' + c.name, { timeout: 60000 }, async () => {
      try {
        await c.run();
      } finally {
        cleanUp();
      }
    });

  test('capabilities are fixed before a source: audio tracks included', async () => {
    const { player } = await create();
    try {
      const before = player.capabilities;
      expect(Object.isFrozen(before)).toBe(true);
      expect(before).toMatchObject({
        engine: 'html5',
        audioTracks: true,
        textTracks: true,
        quality: true,
        headers: true,
      });
      await player.load({ src: VOD });
      expect(player.capabilities).toBe(before);
      expect(
        player.snapshot.audioTracks.map((track) => track.language),
      ).toEqual(['en', 'fr']);
      await player.selectAudioTrack(player.snapshot.audioTracks[1]!.id);
      expect(player.snapshot.audioTrack).toBe(
        player.snapshot.audioTracks[1]!.id,
      );
    } finally {
      await player.dispose();
      cleanUp();
    }
  });

  test(
    'playlists in a sibling directory, segments in a third and a redirect play',
    { timeout: 30000 },
    async () => {
      const { player } = await create();
      try {
        await play(player, { src: at('/__video/sibling/main/master.m3u8') });
        expect(player.snapshot.position).toBeGreaterThan(1);
        expect(player.snapshot.error).toBeNull();
      } finally {
        await player.dispose();
        cleanUp();
      }
    },
  );

  test(
    'a URL without an extension plays as HLS by its type',
    { timeout: 30000 },
    async () => {
      const { player } = await create();
      try {
        await play(player, {
          src: at('/__video/hls'),
          type: 'application/x-mpegURL',
        });
        expect(player.snapshot.duration).toBeCloseTo(60, 0);
        expect(player.snapshot.error).toBeNull();
      } finally {
        await player.dispose();
        cleanUp();
      }
    },
  );

  test(
    'request headers reach every playlist and segment; a page cannot set User-Agent',
    { timeout: 30000 },
    async () => {
      const session = 'headers-' + Date.now();
      const { player } = await create();
      try {
        await play(player, {
          src: at('/__video/hls?session=' + session),
          type: 'application/vnd.apple.mpegurl',
          headers: { 'X-Fixture-Token': 'secret', 'User-Agent': 'dropped' },
        });
        const { log, segments } = await stats(session);
        expect(segments).toBeGreaterThan(2);
        expect(log.filter((entry) => entry.token !== 'secret')).toEqual([]);
      } finally {
        await player.dispose();
        cleanUp();
      }
    },
  );

  test('a media file with request headers is refused, and leaves the player in error', async () => {
    const { player } = await create();
    try {
      await expect(
        player.load({
          src: at('/__video/audio.webm'),
          headers: { 'X-Fixture-Token': 'secret' },
        }),
      ).rejects.toMatchObject({ name: 'PlayerError', code: 'unsupported' });
      expect(player.snapshot.state).toBe('error');
      expect(player.snapshot.error?.code).toBe('unsupported');
    } finally {
      await player.dispose();
      cleanUp();
    }
  });

  test(
    'audio-only sources play on: HLS and a file',
    { timeout: 40000 },
    async () => {
      const hls = await create();
      const file = await create();
      try {
        await Promise.all([
          hls.player.load({ src: at('/__video/stream/audio-only.m3u8') }),
          file.player.load({ src: at('/__video/audio.webm') }),
        ]);
        await Promise.all([hls.player.play(), file.player.play()]);
        await sleep(10000);
        for (const { player } of [hls, file]) {
          expect(player.snapshot.state).toBe('playing');
          expect(player.snapshot.position).toBeGreaterThan(9);
          expect(player.snapshot.error).toBeNull();
        }
      } finally {
        await hls.player.dispose();
        await file.player.dispose();
        cleanUp();
      }
    },
  );

  test(
    'no work per frame: no frame callbacks, no frame counts, no CORS',
    { timeout: 30000 },
    async () => {
      const { player, video } = await create();
      try {
        await player.load({ src: VOD });
        expect(video.hasAttribute('crossorigin')).toBe(false);
        await player.play();
        await until(() => player.snapshot.state === 'playing', 'playing');
        perFrame.callbacks = perFrame.quality = 0;
        const from = player.snapshot.position;
        await sleep(3000);
        expect(player.snapshot.position).toBeGreaterThan(from + 2);
        expect(perFrame).toEqual({ callbacks: 0, quality: 0 });
        // The file path too.
        await player.load({ src: at('/__video/audio.webm') });
        expect(video.hasAttribute('crossorigin')).toBe(false);
      } finally {
        await player.dispose();
        cleanUp();
      }
    },
  );

  test(
    'one element for every source the player loads',
    { timeout: 30000 },
    async () => {
      const { player, container, video } = await create();
      try {
        for (const src of [VOD, at('/__video/audio.webm'), VOD]) {
          await player.load({ src });
          expect(container.querySelectorAll('video')).toHaveLength(1);
          expect(container.querySelector('video')).toBe(video);
        }
        await player.play();
        await until(() => player.snapshot.position > 0.5, 'playing again');
      } finally {
        await player.dispose();
        cleanUp();
      }
    },
  );

  test(
    'zapping: the last of many loads wins, and nothing of the others runs on',
    { timeout: 40000 },
    async () => {
      const idle = pending.size;
      const { player, container } = await create();
      try {
        const loads: Promise<void>[] = [];
        for (let i = 0; i < 8; i++)
          loads.push(
            player.load({
              src: i % 3 === 1 ? at('/__video/audio.webm') : VOD,
              startAt: i,
            }),
          );
        const results = await Promise.allSettled(loads);
        expect(
          results.map((result) =>
            result.status === 'fulfilled'
              ? 'loaded'
              : (result.reason as { code: string }).code,
          ),
        ).toEqual([...Array(7).fill('aborted'), 'loaded']);
        expect(player.snapshot.state).toBe('paused');
        expect(player.snapshot.position).toBeCloseTo(7, 0);
        expect(container.querySelectorAll('video')).toHaveLength(1);
        expect(pending.size).toBe(idle);
        await player.play();
        await until(() => player.snapshot.position > 7.5, 'playing');
        await player.pause();
        expect(pending.size).toBe(idle);
      } finally {
        await player.dispose();
        cleanUp();
      }
    },
  );

  test(
    'a seek while paused loads what it shows, then loads and schedules nothing',
    { timeout: 30000 },
    async () => {
      const session = 'seek-' + Date.now();
      const idle = pending.size;
      const { player, video } = await create();
      try {
        await player.load({
          src: at('/__video/hls?session=' + session),
          type: 'application/x-mpegURL',
        });
        // The engine hears `seeked` before this listener does.
        const seeked = new Promise((resolve) =>
          video.addEventListener('seeked', resolve, { once: true }),
        );
        await player.seek(40);
        await seeked;
        // hls.js answers `seeked` with one tick of each loader, on the next
        // task; they find loading stopped and schedule nothing more.
        await sleep(50);
        expect(player.snapshot).toMatchObject({ state: 'paused' });
        expect(player.snapshot.position).toBeCloseTo(40, 0);
        expect(pending.size).toBe(idle);
        const before = await stats(session);
        await sleep(1500);
        expect((await stats(session)).segments).toBe(before.segments);
        expect(pending.size).toBe(idle);
        await player.play();
        await until(() => player.snapshot.position > 41, 'playing from 40 s');
      } finally {
        await player.dispose();
        cleanUp();
      }
    },
  );

  test(
    'a stream that fails while playing ends in error where it failed, and holds nothing',
    { timeout: 40000 },
    async () => {
      // A live playlist over the VOD segments that disappears once playing:
      // hls.js gives up on reloading it.
      const lines = [
        '#EXTM3U',
        '#EXT-X-VERSION:6',
        '#EXT-X-TARGETDURATION:1',
        `#EXT-X-MAP:URI="${at('/__video/stream/init-stream0.m4s')}"`,
      ];
      for (let i = 1; i <= 20; i++)
        lines.push(
          '#EXTINF:1.000000,',
          at(`/__video/stream/chunk-stream0-${String(i).padStart(5, '0')}.m4s`),
        );
      const src = URL.createObjectURL(
        new Blob([lines.join('\n') + '\n'], { type: 'application/x-mpegURL' }),
      );
      const idle = pending.size;
      const { player } = await create();
      try {
        await play(player, { src, type: 'application/x-mpegURL' });
        URL.revokeObjectURL(src);
        await until(() => player.snapshot.state === 'error', 'error', 30000);
        const failed = player.snapshot;
        expect(failed.error?.code).toBe('network');
        expect(failed.position).toBeGreaterThan(1);
        await sleep(1000);
        expect(player.snapshot).toBe(failed);
        expect(pending.size).toBe(idle);
        // The player loads again.
        await player.load({ src: VOD });
        expect(player.snapshot.state).toBe('paused');
        expect(player.snapshot.error).toBeNull();
      } finally {
        await player.dispose();
        cleanUp();
      }
    },
  );

  test(
    'a paused live stream loads nothing and schedules nothing',
    { timeout: 40000 },
    async () => {
      const session = 'live-' + Date.now();
      const idle = pending.size;
      const { player } = await create();
      try {
        await player.load({
          src: at('/__video/live/master.m3u8?session=' + session),
        });
        expect(player.snapshot.live).toBe(true);
        expect(player.snapshot.duration).toBeNull();
        await player.play();
        await until(() => player.snapshot.state === 'playing', 'playing');
        const from = player.snapshot.position;
        await until(
          () => player.snapshot.position > from + 1.5,
          'live playback',
        );
        await player.pause();
        const paused = performance.now();
        const counts = [];
        let early: Awaited<ReturnType<typeof stats>> | undefined;
        while (performance.now() - paused < 3000) {
          counts.push(pending.size);
          if (!early && performance.now() - paused >= 500)
            early = await stats(session);
          await sleep(100);
        }
        const late = await stats(session);
        expect(player.snapshot.state).toBe('paused');
        expect(new Set(counts)).toEqual(new Set([idle]));
        expect({ playlists: late.playlists, segments: late.segments }).toEqual({
          playlists: early!.playlists,
          segments: early!.segments,
        });
        // And it goes on when played again.
        await player.play();
        await until(() => player.snapshot.state === 'playing', 'playing again');
        const resumed = player.snapshot.position;
        await until(
          () => player.snapshot.position > resumed + 1,
          'live playback again',
        );
      } finally {
        await player.dispose();
        cleanUp();
      }
    },
  );
});

describe.runIf(plays)('live, failures and recovery', () => {
  test(
    'a live stream: a moving window, seeks held in it, the live edge, and a long pause',
    { timeout: 90000 },
    async () => {
      const session = 'dvr-' + Date.now();
      const { player, video } = await create();
      try {
        // No `live` hint: the engine finds out.
        await player.load({
          src: at('/__video/live/master.m3u8?session=' + session),
        });
        expect(player.snapshot.live).toBe(true);
        expect(player.snapshot.duration).toBeNull();
        await player.play();
        await until(() => player.snapshot.state === 'playing', 'playing');
        let s = player.snapshot;
        const range = s.seekableRange!;
        expect(s.seekable).toBe(true);
        expect(range.end - range.start).toBeGreaterThanOrEqual(3);
        expect(range.end - range.start).toBeLessThanOrEqual(5);
        expect(s.liveEdge).toBeGreaterThanOrEqual(range.end - 3);
        expect(s.liveEdge).toBeLessThanOrEqual(range.end);
        // The window moves on with playback: 3 s of it.
        const from = s.position;
        await until(
          () => player.snapshot.position >= from + 3,
          '3 s of live playback',
        );
        expect(player.snapshot.seekableRange!.start).toBeGreaterThanOrEqual(
          range.start + 2,
        );

        await player.pause();
        s = player.snapshot;
        const target = s.seekableRange!.start + 0.5;
        let landed = seeked(video);
        await player.seek(target);
        await landed;
        expect(Math.abs(player.snapshot.position - target)).toBeLessThan(0.5);
        landed = seeked(video);
        await player.seek(s.seekableRange!.end + 100);
        await landed;
        expect(player.snapshot.position).toBeLessThanOrEqual(s.liveEdge! + 0.5);
        expect(player.snapshot.position).toBeGreaterThan(target + 0.25);

        // Paused longer than the window: it plays on from the window.
        await sleep(6000);
        await player.play();
        await until(
          () => player.snapshot.state === 'playing',
          'playing after a long pause',
          5000,
        );
        expect(player.snapshot.error).toBeNull();
        await until(
          () =>
            player.snapshot.position >= player.snapshot.seekableRange!.start,
          'inside the window that moved on',
        );
        expect(player.snapshot.error).toBeNull();

        await player.seekToLive();
        await until(
          () =>
            player.snapshot.state === 'playing' &&
            Math.abs(player.snapshot.position - player.snapshot.liveEdge!) <=
              1.5,
          'playing at the live edge',
          5000,
        );
        expect(player.snapshot.error).toBeNull();
      } finally {
        await player.dispose();
        cleanUp();
      }
    },
  );

  test(
    'going live from a pause reaches the edge as it is now, and then loads and schedules nothing',
    { timeout: 90000 },
    async () => {
      // A window longer than the pause, which hls.js reads again, and one
      // shorter, which it cannot: the stream is read again from its edge.
      for (const window of [30, 4]) {
        const session = `golive-${window}-${Date.now()}`;
        const idle = pending.size;
        const { player, video } = await create();
        try {
          await player.load({
            src: at(
              `/__video/live/master.m3u8?session=${session}&window=${window}`,
            ),
          });
          await player.play();
          await until(() => player.snapshot.state === 'playing', 'playing');
          await player.pause();
          await until(() => player.snapshot.state === 'paused', 'paused');
          const paused = player.snapshot;
          await sleep(6000);
          // The snapshot still holds the edge of 6 s ago; the engine not.
          expect(player.snapshot.liveEdge).toBe(paused.liveEdge);
          const landed = seeked(video);
          await player.seekToLive();
          await landed;
          let s = player.snapshot;
          expect(s.state).toBe('paused');
          expect(s.error).toBeNull();
          expect(Math.abs(s.position - s.liveEdge!)).toBeLessThanOrEqual(1.5);
          // Read again, the shorter window's timeline starts again.
          if (window === 30)
            expect(s.position).toBeGreaterThan(paused.liveEdge! + 4);
          // Paused at the edge, it loads and schedules nothing.
          await sleep(500);
          const early = await stats(session);
          const counts = [];
          for (let i = 0; i < 20; i++) {
            counts.push(pending.size);
            await sleep(100);
          }
          const late = await stats(session);
          expect(new Set(counts)).toEqual(new Set([idle]));
          expect(late.segments).toBe(early.segments);
          expect(late.playlists).toBe(early.playlists);
          // Played, it plays on; playing, it goes live at once.
          await player.play();
          await until(() => player.snapshot.state === 'playing', 'playing');
          const from = player.snapshot.position;
          await until(() => player.snapshot.position > from + 1, 'playing on');
          await player.seekToLive();
          await until(
            () =>
              player.snapshot.state === 'playing' &&
              Math.abs(player.snapshot.position - player.snapshot.liveEdge!) <=
                1,
            'playing at the live edge',
            5000,
          );
          s = player.snapshot;
          expect(s.audioTrack).toBe(paused.audioTrack);
          expect(s.error).toBeNull();
        } finally {
          await player.dispose();
          cleanUp();
        }
      }
    },
  );

  test(
    'a fatal media error mid-play is recovered, again when it comes back much later, and fails when it comes back at once',
    { timeout: 60000 },
    async () => {
      const Hls = await loadHls();
      let hls: InstanceType<typeof Hls> | null = null;
      const attach = Hls.prototype.attachMedia;
      Hls.prototype.attachMedia = function (
        this: InstanceType<typeof Hls>,
        media,
      ) {
        hls = this;
        return attach.call(this, media);
      };
      // The recovery window, passed at once: hls.js keeps its own clock.
      const real = performance.now;
      let shift = 0;
      const { player } = await create();
      try {
        await play(player, { src: VOD }, 1);
        const fail = () =>
          hls!.trigger(Hls.Events.ERROR, {
            type: Hls.ErrorTypes.MEDIA_ERROR,
            details: Hls.ErrorDetails.BUFFER_APPEND_ERROR,
            fatal: true,
            error: new Error('A media error'),
          });
        const playsOn = async (what: string) => {
          const from = player.snapshot.position;
          await until(
            () =>
              player.snapshot.state === 'playing' &&
              player.snapshot.position > from + 1,
            what,
          );
          expect(player.snapshot.error).toBeNull();
        };
        fail();
        await playsOn('playing on after a recovery');
        fail();
        await playsOn('playing on after a recovery with the codec swapped');
        performance.now = () => real.call(performance) + shift;
        shift = 11000;
        fail();
        performance.now = real;
        await playsOn('playing on after a new failure much later');
        fail();
        await playsOn('playing on after its second recovery');
        fail();
        await until(() => player.snapshot.state === 'error', 'a failure');
        expect(player.snapshot.error?.code).toBe('load-failed');
      } finally {
        performance.now = real;
        Hls.prototype.attachMedia = attach;
        await player.dispose();
        cleanUp();
      }
    },
  );

  test('a seek to the live edge is refused on a stream that is not live', async () => {
    const { player } = await create();
    try {
      await player.load({ src: VOD });
      expect(player.snapshot.seekableRange).toEqual({ start: 0, end: 60 });
      expect(player.snapshot.liveEdge).toBeNull();
      await expect(player.seekToLive()).rejects.toMatchObject({
        code: 'unsupported',
      });
    } finally {
      await player.dispose();
      cleanUp();
    }
  });

  test(
    'failures are typed, with the HTTP status',
    { timeout: 30000 },
    async () => {
      const cases = [
        ['/__video/status/404/master.m3u8', 'not-found', 404],
        ['/__video/status/403/master.m3u8', 'unauthorized', 403],
        ['/__video/status/503/master.m3u8', 'network', 503],
        ['/__video/status/404/clip.webm', 'not-found', 404],
        ['/__video/status/401/clip.webm', 'unauthorized', 401],
        // Served, but not media: the browser cannot play it.
        ['/__video/README.md', 'unsupported-format', undefined],
      ] as const;
      for (const [path, code, status] of cases) {
        const { player } = await create();
        try {
          const error = await player.load({ src: at(path) }).then(
            () => null,
            (caught: { code: string; status?: number }) => caught,
          );
          expect({ path, code: error?.code, status: error?.status }).toEqual({
            path,
            code,
            status,
          });
          expect(player.snapshot.error).toMatchObject({ code });
          expect(player.snapshot.error?.status).toBe(status);
        } finally {
          await player.dispose();
          cleanUp();
        }
      }
      // A playlist that is not one.
      const { player } = await create();
      try {
        await expect(
          player.load({ src: at('/__video/README.md'), type: HLS_TYPE }),
        ).rejects.toMatchObject({ code: 'unsupported-format' });
      } finally {
        await player.dispose();
        cleanUp();
      }
    },
  );

  test(
    'an outage: a blip plays on, a lasting one fails as network, and retry goes on where it failed',
    { timeout: 120000 },
    async () => {
      // A load stops at its first frame, so what plays next is fetched
      // after the outage begins. (Once playing, hls.js fetches all of this
      // low-bitrate stream at once.)
      const session = 'outage-' + Date.now();
      const src = at('/__video/stream/master.m3u8?session=' + session);
      const { player } = await create();
      try {
        // Two segment requests fail: hls.js's own retries carry it.
        await player.load({ src });
        await outage(session, 2);
        await player.play();
        await until(() => player.snapshot.position > 4, 'playing on', 20000);
        expect((await stats(session)).failed).toBe(2);
        expect(player.snapshot.state).toBe('playing');
        expect(player.snapshot.error).toBeNull();

        // Down until healed: the engine gives up, as a network failure.
        await player.load({ src, startAt: 20 });
        const french = player.snapshot.audioTracks.find(
          (track) => track.language === 'fr',
        )!;
        await player.selectAudioTrack(french.id);
        await outage(session, 'all');
        await player.play();
        await until(
          () => player.snapshot.state === 'error',
          'a failure',
          90000,
        );
        const failed = player.snapshot;
        expect(failed.error).toMatchObject({ code: 'network', status: 503 });
        expect(failed.position).toBeGreaterThanOrEqual(19.5);
        await outage(session, 0);
        await player.retry();
        await until(
          () => player.snapshot.state === 'playing',
          'playing again',
          10000,
        );
        const s = player.snapshot;
        expect(Math.abs(s.position - failed.position)).toBeLessThanOrEqual(2);
        expect(s.audioTrack).toBe(french.id);
        expect(s.error).toBeNull();
      } finally {
        await player.dispose();
        cleanUp();
      }
    },
  );

  test(
    'while playing, positions carry their time and the buffer is ahead',
    { timeout: 30000 },
    async () => {
      const { player, video } = await create();
      try {
        const session = 'zap-' + Date.now();
        // One command opens it playing: nothing it fetched is fetched again.
        await player.load(
          { src: at('/__video/stream/master.m3u8?session=' + session) },
          { play: true },
        );
        expect(player.snapshot.state).toBe('playing');
        const first = player.snapshot;
        await until(
          () => player.snapshot.position > first.position + 1,
          'a second of playback',
        );
        const s = player.snapshot;
        expect(s.positionAt).toBeGreaterThan(first.positionAt);
        expect(s.positionAt).toBeLessThanOrEqual(performance.now());
        expect(s.buffered).toBeGreaterThan(s.position);
        // The position now, from the snapshot alone, is near the element's.
        const now =
          s.position + (s.rate * (performance.now() - s.positionAt)) / 1000;
        expect(Math.abs(now - video.currentTime)).toBeLessThan(0.35);
        const { log } = await stats(session);
        const paths = log.map((entry) => entry.path);
        expect(paths.length).toBe(new Set(paths).size);
      } finally {
        await player.dispose();
        cleanUp();
      }
    },
  );
});

describe.runIf(plays)('HLS with the path chosen by the engine', () => {
  test(
    "'auto' plays HLS through hls.js in a browser that is not Safari, Tizen or webOS",
    { timeout: 30000 },
    async ({ annotate }) => {
      const advertised = document
        .createElement('video')
        .canPlayType('application/vnd.apple.mpegurl');
      await annotate(`canPlayType(HLS) = '${advertised}'`);
      const { player, video } = await create(webVideo);
      try {
        await play(player, { src: VOD });
        expect(video.src.startsWith('blob:')).toBe(true);
      } finally {
        await player.dispose();
        cleanUp();
      }
    },
  );

  test(
    "on a TV whose own HLS refuses the stream, hls.js gets one try ('auto')",
    { timeout: 30000 },
    async ({ skip }) => {
      // A Tizen user agent whose element claims HLS: this browser has none,
      // so the element fails the stream before its metadata.
      skip(
        document.createElement('video').canPlayType(HLS_TYPE) !== '',
        'this browser plays HLS itself',
      );
      const agent = Object.getOwnPropertyDescriptor(navigator, 'userAgent');
      const canPlayType = HTMLMediaElement.prototype.canPlayType;
      Object.defineProperty(navigator, 'userAgent', {
        configurable: true,
        get: () =>
          'Mozilla/5.0 (SMART-TV; Linux; Tizen 6.0) AppleWebKit/537.36',
      });
      HTMLMediaElement.prototype.canPlayType = function (type: string) {
        return /mpegurl/i.test(type) ? 'maybe' : canPlayType.call(this, type);
      };
      const { player, video } = await create(webVideo);
      try {
        await play(player, { src: VOD });
        expect(video.src.startsWith('blob:')).toBe(true);
        expect(player.snapshot.error).toBeNull();
      } finally {
        HTMLMediaElement.prototype.canPlayType = canPlayType;
        if (agent) Object.defineProperty(navigator, 'userAgent', agent);
        else Reflect.deleteProperty(navigator, 'userAgent');
        await player.dispose();
        cleanUp();
      }
    },
  );

  test("'native' in a browser without its own HLS fails as unsupported-format", async ({
    skip,
  }) => {
    skip(
      document.createElement('video').canPlayType(HLS_TYPE) !== '',
      'this browser plays HLS itself',
    );
    const { player } = await create(createWebVideo({ hls: 'native' }));
    try {
      await expect(player.load({ src: VOD })).rejects.toMatchObject({
        name: 'PlayerError',
        code: 'unsupported-format',
      });
      expect(player.snapshot.state).toBe('error');
    } finally {
      await player.dispose();
      cleanUp();
    }
  });
});
