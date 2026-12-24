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

const plays = server.browser === 'chromium' || server.browser === 'firefox';
const at = (path: string) => new URL(path, location.origin).href;
const VOD = at('/__video/stream/master.m3u8');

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
    log: { path: string; token: string | null }[];
  };
}

function cleanUp() {
  for (const container of containers.splice(0)) container.remove();
}

describe.runIf(plays)('HLS through hls.js', () => {
  const harness = {
    create: async () => (await create()).player,
    source: { src: VOD },
    missing: { src: at('/__video/stream/missing.m3u8') },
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
});
