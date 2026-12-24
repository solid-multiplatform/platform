/**
 * The browser engine as the `videoPlayer` service. Each player has one
 * `<video>` element, inside the host's surface, for every source it loads.
 * Install it as a function, so that the engine loads with the first
 * `<Video>`: `videoPlayer: () => import('@solid-multiplatform/video/web')
 * .then((m) => m.webVideo)`.
 *
 * A source plays in the element itself, or through hls.js:
 *
 * - a media file: the element;
 * - HLS: the platform's own player where it is the better one (Safari and
 *   every iOS browser, Tizen, webOS), hls.js over Media Source Extensions
 *   elsewhere (`web-hls.mjs`, imported then), and the element's own HLS as a
 *   last resort. A source with request headers always goes to hls.js: the
 *   element cannot send them. Where the platform's HLS fails before the
 *   metadata (the format or a codec), hls.js gets one try.
 * - DASH: the element, where the browser plays DASH itself.
 *
 * Nothing runs per frame, and a player that is not playing schedules
 * nothing: the snapshot follows the element's events; hls.js stops loading
 * whenever the element is paused or ended. While a load waits, one deadline
 * timer runs. The element never asks for CORS (`crossorigin`): the page
 * reads no pixels from it.
 *
 * A live stream seeks in its window: the playlist's, through hls.js, or the
 * element's seekable range where the platform plays HLS. Its live edge is
 * hls.js's `liveSyncPosition`, or the window's end. Errors are typed by tables: hls.js's (`web-hls.mjs`), the element's
 * codes, and for a source the element calls unsupported, the status of one
 * ranged GET of its URL after the failure: the element says nothing of a
 * 404 or a 403.
 */
import { browserKeySystems, protect } from './browser-drm.mjs';
import { PlayerError } from './contract.mjs';
import { createPlayer } from './player.mjs';
import { createHls, httpFailure, loadHls } from './web-hls.mjs';

const DEADLINE = 20000;
const HAVE_METADATA = 1;
const HAVE_CURRENT_DATA = 2;
const HAVE_FUTURE_DATA = 3;
const HLS = 'application/vnd.apple.mpegurl';
const DASH = 'application/dash+xml';

function plays(video, type) {
  try {
    return video.canPlayType(type) !== '';
  } catch {
    return false;
  }
}
const mse = () =>
  typeof globalThis.ManagedMediaSource === 'function' ||
  typeof globalThis.MediaSource === 'function';

// The browsers whose own HLS player is the better path: the platform's
// player, tuned for the device, and no streaming work in the page.
function platformHls(video) {
  if (!plays(video, HLS)) return false;
  const agent = globalThis.navigator?.userAgent ?? '';
  return (
    /Tizen|Web0S|webOS/.test(agent) ||
    (/AppleWebKit/.test(agent) && !/Chrome|Chromium|Android/.test(agent))
  );
}

// The element's error codes (MediaError), as the contract's.
const ELEMENT = { 2: 'network', 3: 'unsupported-format' };
const MEDIA_ERR_SRC_NOT_SUPPORTED = 4;

/**
 * The element's error as the contract's. For one the element calls
 * unsupported, one ranged GET of `src` (aborted with `signal`) tells a URL
 * that is missing or refused from media the browser cannot play.
 */
async function elementFailure(video, src, signal) {
  const error = video.error;
  const message =
    error?.message ||
    `The browser could not play the source (media error ${error?.code})`;
  let code = ELEMENT[error?.code] ?? 'load-failed';
  let status;
  if (error?.code === MEDIA_ERR_SRC_NOT_SUPPORTED)
    try {
      const response = await fetch(src, {
        headers: { Range: 'bytes=0-0' },
        cache: 'no-store',
        signal,
      });
      void response.body?.cancel().catch(() => {});
      code = httpFailure(response.status) ?? 'unsupported-format';
      if (response.status >= 400) status = response.status;
    } catch {
      // Refused by CORS, or no connection: nothing more is known.
    }
  return new PlayerError(code, message, error ?? undefined, status);
}
const reported = (error) => ({
  state: 'error',
  error: {
    code: error.code,
    message: error.message,
    ...(error.status && { status: error.status }),
  },
});

function webDriver(surface, options, keySystems) {
  const mode = options.hls ?? 'auto';
  const video = document.createElement('video');
  video.playsInline = true;
  video.preload = 'auto';
  video.style.cssText =
    'display:block;width:100%;height:100%;object-fit:contain;background:#000';
  surface.container.append(video);

  // The source in place: how it plays, and its report.
  let source = null;
  let pipReport = () => {};
  // MediaKeys changes, in order: the next source waits for a release.
  let keyWrites = Promise.resolve();
  let keyed = false;

  const ready = () => source?.ready === true;
  const report = (patch) => source?.report(patch);
  const buffered = () => {
    const ranges = video.buffered;
    const at = video.currentTime;
    for (let i = 0; i < ranges.length; i++)
      if (ranges.start(i) <= at + 0.1 && at <= ranges.end(i))
        return ranges.end(i);
    return null;
  };
  // Where the source can seek: the media's length, or a live window.
  const seekable = () => {
    const window = source?.live ? source.hls?.window() : null;
    if (window) return window;
    const ranges = video.seekable;
    return ranges.length
      ? { start: ranges.start(0), end: ranges.end(ranges.length - 1) }
      : null;
  };
  const time = () => {
    const live = source?.live === true;
    const range = seekable();
    const sync = live && range ? (source.hls?.liveEdge() ?? range.end) : null;
    return {
      position: video.currentTime || 0,
      duration:
        !live && Number.isFinite(video.duration) && video.duration > 0
          ? video.duration
          : null,
      buffered: buffered(),
      seekableRange: range,
      live,
      liveEdge:
        sync === null ? null : Math.max(range.start, Math.min(range.end, sync)),
    };
  };
  // The element's own tracks; those an earlier source left behind (hls.js
  // adds text tracks, which an element never drops) are not this source's.
  const elementTracks = () => {
    const text = [];
    Array.from(video.textTracks ?? []).forEach((track, index) => {
      if (
        (track.kind === 'subtitles' || track.kind === 'captions') &&
        !source.stale.has(track)
      )
        text.push({ track, id: 'text:' + index });
    });
    const audio = Array.from(video.audioTracks ?? []);
    const enabled = audio.findIndex((track) => track.enabled);
    const label = (track, i, what) =>
      track.label || track.language || `${what} ${i + 1}`;
    const item = (id, label, language) =>
      language ? { id, label, language } : { id, label };
    return {
      text,
      patch: {
        textTracks: text.map(({ track, id }, i) =>
          item(id, label(track, i, 'Subtitles'), track.language),
        ),
        textTrack:
          text.find(({ track }) => track.mode === 'showing')?.id ?? null,
        audioTracks: audio.map((track, i) =>
          item('audio:' + i, label(track, i, 'Audio'), track.language),
        ),
        audioTrack: enabled >= 0 ? 'audio:' + enabled : null,
      },
    };
  };
  const tracks = () =>
    source.hls ? source.hls.tracks() : elementTracks().patch;
  // Nothing of hls.js runs while the element waits.
  const idle = () => source?.hls?.quiet();
  // A failure of the source in place. What the torn-down media does next
  // (its position back to 0, its tracks gone) is not the source's: the
  // snapshot keeps where it failed.
  const fail = (error) => {
    if (!source) return;
    if (!source.ready) return source.fail?.(error);
    const own = source;
    own.hls?.destroy();
    own.hls = null;
    own.report(reported(error));
    own.report = () => {};
  };
  // The element's failure of the source in place.
  const failed = () => {
    const own = source;
    void elementFailure(video, own.src, own.signal).then((error) => {
      if (own === source) fail(error);
    });
  };
  // Plays the source in place. Refused without a gesture, it stays paused.
  const start = async () => {
    const own = source;
    own?.hls?.resume(video.currentTime);
    try {
      await video.play();
    } catch (error) {
      if (own !== source || error?.name === 'AbortError') return;
      idle();
      if (error?.name === 'NotAllowedError') {
        report({ state: 'paused', position: video.currentTime });
        throw new PlayerError('autoplay-blocked', error.message, error);
      }
      throw video.error
        ? await elementFailure(video, own.src, own.signal)
        : error;
    }
  };

  const handlers = {
    // A live window moves on as it plays: each report reads it again.
    timeupdate: () => report(time()),
    progress: () => report({ buffered: buffered() }),
    durationchange() {
      // The platform's HLS says a stream is live by an endless duration.
      if (source && !source.hls && !Number.isNaN(video.duration))
        source.live = video.duration === Infinity;
      report(time());
    },
    seeked() {
      report(time());
      if (ready() && video.paused) idle();
    },
    play() {
      if (ready() && video.readyState < HAVE_FUTURE_DATA)
        report({ state: 'buffering', position: video.currentTime });
    },
    playing() {
      if (ready()) report({ state: 'playing', position: video.currentTime });
    },
    waiting() {
      if (ready() && !video.paused)
        report({ state: 'buffering', position: video.currentTime });
    },
    pause() {
      if (!ready() || video.ended) return;
      report({ state: 'paused', ...time() });
      idle();
    },
    ended() {
      if (!ready()) return;
      report({ state: 'ended', position: video.currentTime });
      idle();
    },
    error() {
      if (ready() && video.error) failed();
    },
    enterpictureinpicture: () => pipReport({ pip: true }),
    leavepictureinpicture: () => pipReport({ pip: false }),
  };
  const trackChange = () => {
    if (source && !source.hls) report(elementTracks().patch);
  };
  const trackLists = [video.textTracks, video.audioTracks].filter(Boolean);
  for (const type in handlers) video.addEventListener(type, handlers[type]);
  for (const list of trackLists)
    for (const type of ['addtrack', 'removetrack', 'change'])
      list.addEventListener(type, trackChange);

  // The source before goes: its hls.js, its licences, its media.
  const release = (empty) => {
    const old = source;
    source = null;
    old?.abandon?.();
    old?.hls?.destroy();
    const closing = old?.close?.();
    video.pause();
    if (empty || keyed) {
      video.removeAttribute('src');
      video.load();
    }
    if (keyed)
      keyWrites = keyWrites
        .then(() => closing)
        .then(() => video.setMediaKeys(null))
        .then(
          () => {
            keyed = false;
          },
          () => {},
        );
  };

  // How an HLS or DASH source plays here, or why it does not.
  const path = ({ format, headers, drm }) => {
    if (format === 'progressive') {
      if (headers)
        throw new PlayerError(
          'unsupported',
          'A browser sends no request headers for a media file',
        );
      return 'native';
    }
    if (drm)
      throw new PlayerError(
        'unsupported',
        'This engine decrypts media files only, not HLS or DASH',
      );
    if (format === 'dash') {
      if (!plays(video, DASH))
        throw new PlayerError(
          'unsupported-format',
          'This browser plays no DASH',
        );
      if (!headers) return 'native';
      throw new PlayerError(
        'unsupported',
        "The browser's own DASH sends no request headers",
      );
    }
    if (
      mode === 'native' ||
      (mode === 'auto' && !headers && platformHls(video))
    ) {
      if (headers)
        throw new PlayerError(
          'unsupported',
          "The browser's own HLS sends no request headers",
        );
      return 'native';
    }
    if (mse()) return 'mse';
    if (mode === 'auto' && plays(video, HLS)) return 'native';
    throw new PlayerError(
      'unsupported-format',
      'This browser plays HLS neither itself nor through Media Source Extensions',
    );
  };

  const startHls = (own, request, Hls) => {
    own.hls = createHls(Hls, video, request, {
      tracks: () => {
        if (own === source) report(own.hls.tracks());
      },
      live: (live) => {
        if (own !== source || own.live === live) return;
        own.live = live;
        report(time());
      },
      error: (error) => {
        if (own === source) fail(error);
      },
    });
    own.hls.start();
  };

  // Waits until the frame at the start can be shown, while `open` opens the
  // source; the load's one timer is its deadline.
  const settle = (own, request, signal, open) =>
    new Promise((resolve, reject) => {
      let metadata = false;
      // The platform's HLS may refuse the stream: hls.js gets one try.
      let fallback =
        own.path === 'native' &&
        request.format === 'hls' &&
        mode === 'auto' &&
        mse();
      const waits = {
        loadedmetadata: check,
        loadeddata: check,
        canplay: check,
        seeked: check,
        error: failed,
      };
      const deadline = setTimeout(
        () =>
          done(
            new PlayerError(
              'load-failed',
              `The source was not ready after ${DEADLINE / 1000} s`,
            ),
          ),
        DEADLINE,
      );
      let settled = false;
      function done(error) {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        for (const type in waits) video.removeEventListener(type, waits[type]);
        signal.removeEventListener('abort', abandon);
        own.abandon = own.fail = null;
        if (error) reject(error);
        else resolve();
      }
      function abandon() {
        done(
          new PlayerError(
            'aborted',
            'A later load, stop or dispose took its place',
          ),
        );
      }
      function check() {
        if (!metadata && video.readyState >= HAVE_METADATA) {
          metadata = true;
          // A live stream starts at its live edge, whatever `startAt` says.
          const target = own.live
            ? request.startAt > 0
              ? time().liveEdge
              : null
            : Math.min(request.startAt, video.duration || Infinity);
          if (target > 0 && Math.abs(video.currentTime - target) > 0.1)
            video.currentTime = target;
        }
        if (metadata && video.readyState >= HAVE_CURRENT_DATA && !video.seeking)
          done();
      }
      function failed() {
        // An error of the media before this source's is no longer there.
        if (!video.error) return;
        const code = video.error.code;
        if (fallback && !metadata && (code === 3 || code === 4)) {
          fallback = false;
          own.path = 'mse';
          video.removeAttribute('src');
          video.load();
          loadHls().then(
            (Hls) => {
              if (own === source) startHls(own, request, Hls);
            },
            (cause) =>
              done(
                new PlayerError(
                  'engine-unavailable',
                  'hls.js could not be loaded',
                  cause,
                ),
              ),
          );
          return;
        }
        void elementFailure(video, request.src, signal).then(done);
      }
      for (const type in waits) video.addEventListener(type, waits[type]);
      signal.addEventListener('abort', abandon);
      own.abandon = abandon;
      own.fail = done;
      try {
        open();
      } catch (error) {
        done(error);
      }
    });

  return {
    capabilities: {
      engine: 'html5',
      rate: true,
      volume: true,
      mute: true,
      audioTracks: true,
      textTracks: true,
      quality: true,
      headers: mse(),
      drm: [...keySystems.keys()],
      pip: !!(
        document.pictureInPictureEnabled && video.requestPictureInPicture
      ),
      autoPip: false,
      backgroundAudio: false,
    },
    connect(listener) {
      pipReport = listener;
    },

    async load(request, signal, sourceReport) {
      release(false);
      await keyWrites;
      if (signal.aborted) return;
      const own = (source = {
        src: request.src,
        signal,
        report: sourceReport,
        // A hint until the engine says.
        live: request.live,
        ready: false,
        hls: null,
        stale: new Set(Array.from(video.textTracks ?? [])),
      });
      try {
        own.path = path(request);
        const Hls = own.path === 'mse' ? await loadHls() : null;
        if (own !== source) return;
        if (request.drm) {
          const access = keySystems.get(request.drm.system);
          const keys = await access.createMediaKeys();
          if (own !== source) return;
          keyed = true;
          const write = keyWrites.then(() => video.setMediaKeys(keys));
          keyWrites = write.catch(() => {});
          await write;
          if (own !== source) return;
          own.close = protect(video, keys, request.drm.license, fail);
        }
        await settle(own, request, signal, () => {
          if (Hls) startHls(own, request, Hls);
          else video.src = request.src;
        });
      } catch (error) {
        // A source that fails keeps nothing: no hls.js, no media.
        if (own === source) release(true);
        throw error;
      }
      if (own !== source) return;
      own.ready = true;
      // Played by the load, hls.js loads on: nothing it fetched is dropped.
      if (request.play) {
        report({ ...time(), ...tracks() });
        return start();
      }
      idle();
      report({ ...time(), ...tracks() });
    },
    play: start,
    pause() {
      video.pause();
      idle();
    },
    seek(seconds) {
      video.currentTime = seconds;
      // While paused, hls.js loads what the new position shows, and stops
      // again once the element has it (`seeked`).
      if (video.paused) source?.hls?.resume(seconds);
      report(time());
    },
    // The live edge as it is now: a paused stream's snapshot holds the edge
    // it had when it paused.
    seekToLive() {
      const hls = source?.hls;
      if (hls) {
        // Read again from the edge: `seeked` reports where it is.
        if (!hls.seekToLive()) return;
      } else {
        const range = seekable();
        if (range) video.currentTime = range.end;
      }
      report(time());
    },
    async stop() {
      release(true);
      await keyWrites;
    },
    async dispose() {
      release(true);
      for (const type in handlers)
        video.removeEventListener(type, handlers[type]);
      for (const list of trackLists)
        for (const type of ['addtrack', 'removetrack', 'change'])
          list.removeEventListener(type, trackChange);
      if (document.pictureInPictureElement === video)
        await document.exitPictureInPicture().catch(() => {});
      await keyWrites;
      video.remove();
    },

    setRate(rate) {
      // A new source starts at the default rate: set both.
      video.defaultPlaybackRate = rate;
      video.playbackRate = rate;
    },
    setVolume(level) {
      video.volume = level;
    },
    setMuted(muted) {
      video.muted = muted;
    },
    selectAudioTrack(id) {
      if (source.hls) source.hls.selectAudioTrack(id);
      else
        Array.from(video.audioTracks ?? []).forEach((track, i) => {
          track.enabled = 'audio:' + i === id;
        });
      report(tracks());
    },
    selectTextTrack(id) {
      if (source.hls) source.hls.selectTextTrack(id);
      else
        for (const { track, id: each } of elementTracks().text)
          track.mode = each === id ? 'showing' : 'disabled';
      report(tracks());
    },
    selectQuality(id) {
      source.hls?.selectQuality(id);
      report(tracks());
    },
    enterPip() {
      return video.requestPictureInPicture().then(
        () => {},
        (error) => {
          // Outside a user's gesture, or with the feature disabled.
          throw new PlayerError('not-allowed', error.message, error);
        },
      );
    },
    async exitPip() {
      if (document.pictureInPictureElement === video)
        await document.exitPictureInPicture();
    },
  };
}

function port(options, keySystems) {
  return {
    create: (surface) => createPlayer(webDriver(surface, options, keySystems)),
  };
}

/** The engine without DRM, choosing its HLS path itself. */
export const webVideo = port({}, new Map());

/** The engine with options: `hls` forces the way HLS plays. */
export function createWebVideo(options = {}) {
  return port(options, new Map());
}

let probed;
/**
 * The engine with the key systems this browser grants, probed once: media
 * files with `drm` play through Encrypted Media Extensions.
 */
export function loadWebVideo(options = {}) {
  return (probed ??= browserKeySystems()).then((keySystems) =>
    port(options, keySystems),
  );
}
