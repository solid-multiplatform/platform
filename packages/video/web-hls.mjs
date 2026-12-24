/**
 * hls.js for the web engine (`web.mjs`), under the engine's own
 * configuration. It is imported the first time an HLS source needs Media
 * Source Extensions, never before.
 *
 * - The default XHR loader: redirects are followed, and playlists and
 *   segments may come from any origin and directory.
 * - `Source.headers` go on every request, except `User-Agent`, which a page
 *   cannot set.
 * - hls.js's own buffer targets and retries.
 * - Idle: after `quiet()` nothing of hls.js runs. `stopLoad()` ends the
 *   stream, audio, subtitle and playlist timers, but does not hold alone: a
 *   fragment load it aborts puts its loader back to idle when the abort
 *   settles (hls.js 1.7.3, base-stream-controller.ts resetFragmentLoading),
 *   and the next tick loads on, fragment after fragment, up to the buffer
 *   target. `pauseBuffering()` first keeps every loader from taking another
 *   fragment; `startLoad()` resumes both. Two more timers are hls.js's past
 *   it, and are replaced here. The gap controller ticks every 100 ms for as
 *   long as media is attached (hls.js 1.7.3, gap-controller.ts:89); here it
 *   ticks only while the element plays, or seeks with loading on. The ABR
 *   check of a fragment in flight would run once more after it was
 *   aborted; `quiet()` clears it.
 */
import { PlayerError } from './contract.mjs';

let imported;
/** hls.js, imported on first use. */
export function loadHls() {
  return (imported ??= import('hls.js').then((module) => module.default));
}

// Milliseconds: a media error this long after the last recovery is not the
// same failure coming back. Long enough that a recovery which fails again
// once it has fetched and appended (seconds, on a TV) is still the same one.
const RECOVERY_WINDOW = 10000;

const named = (track, index, what) =>
  track.name || track.lang || `${what} ${index + 1}`;
const described = (id, label, language) =>
  language ? { id, label, language } : { id, label };

// An HTTP status, as the contract's code.
const HTTP = {
  401: 'unauthorized',
  403: 'unauthorized',
  404: 'not-found',
  410: 'not-found',
};

/**
 * A failed response's status as the contract's code: `network` for any other
 * error status, undefined for a response that did not fail.
 */
export function httpFailure(status) {
  return HTTP[status] ?? (status >= 400 ? 'network' : undefined);
}

/**
 * A fatal hls.js error as the contract's, by a table: the HTTP status of a
 * response first, then what hls.js says failed.
 */
export function hlsFailure(Hls, data) {
  const { ErrorDetails: D, ErrorTypes: T } = Hls;
  const status = data.response?.code >= 400 ? data.response.code : undefined;
  const FORMAT = [
    D.MANIFEST_PARSING_ERROR,
    D.MANIFEST_INCOMPATIBLE_CODECS_ERROR,
    D.LEVEL_PARSING_ERROR,
    D.FRAG_PARSING_ERROR,
    D.BUFFER_ADD_CODEC_ERROR,
    D.BUFFER_INCOMPATIBLE_CODECS_ERROR,
  ];
  const code =
    httpFailure(status) ??
    (FORMAT.includes(data.details)
      ? 'unsupported-format'
      : data.type === T.KEY_SYSTEM_ERROR ||
          data.details === D.FRAG_DECRYPT_ERROR
        ? 'drm'
        : data.type === T.NETWORK_ERROR
          ? 'network'
          : 'load-failed');
  return new PlayerError(
    code,
    `The HLS stream failed: ${data.details}${status ? ` (HTTP ${status})` : ''}`,
    data.error,
    status,
  );
}

/**
 * hls.js for one source on `video`. `events` hears the source's tracks,
 * whether it is live, and its fatal errors. The caller attaches nothing
 * itself: `start` does.
 *
 * Recovery is hls.js's own: its load policies retry a request that failed,
 * with their own timers, before an error is fatal. A fatal media error is
 * met with `recoverMediaError()` once, then once more with the audio codec
 * swapped, and is the source's error when it comes back within
 * `RECOVERY_WINDOW` of that. One that comes later is a new failure, met the
 * same way: a stream that plays for hours may meet a few. A fatal network
 * error is the source's error at once.
 */
export function createHls(Hls, video, request, events) {
  const parts = {};
  const busy = () =>
    !video.paused || (video.seeking && parts.hls?.loadingEnabled === true);

  class QuietGapController extends Hls.DefaultConfig.gapController {
    constructor(hls, tracker) {
      super(hls, tracker);
      parts.gap = this;
      this.quietPeriod = 0;
    }
    // hls.js starts the tick when media is attached: hold it until needed.
    setInterval(period) {
      this.quietPeriod = period;
      this.quietSync();
      return true;
    }
    clearInterval() {
      this.quietPeriod = 0;
      return super.clearInterval();
    }
    quietSync() {
      if (this.quietPeriod && busy()) super.setInterval(this.quietPeriod);
      else super.clearInterval();
    }
  }
  class QuietAbrController extends Hls.DefaultConfig.abrController {
    constructor(hls) {
      super(hls);
      parts.abr = this;
    }
  }

  const headers = request.headers
    ? Object.entries(request.headers).filter(
        ([name]) => name.toLowerCase() !== 'user-agent',
      )
    : [];
  const hls = (parts.hls = new Hls({
    startPosition: request.startAt > 0 && !request.live ? request.startAt : -1,
    gapController: QuietGapController,
    abrController: QuietAbrController,
    ...(headers.length && {
      xhrSetup(xhr, url) {
        xhr.open('GET', url, true);
        for (const [name, value] of headers) xhr.setRequestHeader(name, value);
      },
    }),
  }));

  // Ids stay the same for the source: a rendition's NAME is unique in its
  // group, and a level is named once, when the manifest is read.
  const levels = new WeakMap();
  const audioId = (track, i) => 'audio:' + named(track, i, 'Audio');
  const textId = (track, i) => 'text:' + named(track, i, 'Subtitles');
  const levelId = (level) => levels.get(level) ?? null;
  const tracks = () => {
    const audio = hls.audioTracks ?? [];
    const text = hls.subtitleTracks ?? [];
    const quality = hls.levels?.[hls.manualLevel];
    return {
      audioTracks: audio.map((track, i) =>
        described(audioId(track, i), named(track, i, 'Audio'), track.lang),
      ),
      audioTrack:
        hls.audioTrack >= 0 && audio[hls.audioTrack]
          ? audioId(audio[hls.audioTrack], hls.audioTrack)
          : null,
      textTracks: text.map((track, i) =>
        described(textId(track, i), named(track, i, 'Subtitles'), track.lang),
      ),
      textTrack:
        hls.subtitleTrack >= 0 && text[hls.subtitleTrack]
          ? textId(text[hls.subtitleTrack], hls.subtitleTrack)
          : null,
      qualities: (hls.levels ?? [])
        .filter((level) => levels.has(level))
        .map((level) => ({
          id: levelId(level),
          label: level.height
            ? level.height + 'p'
            : Math.round(level.bitrate / 1000) + ' kbps',
          width: level.width || 0,
          height: level.height || 0,
          bitrate: level.bitrate || 0,
        })),
      quality: quality ? levelId(quality) : null,
    };
  };

  const E = Hls.Events;
  hls.on(E.MANIFEST_PARSED, () => {
    hls.levels.forEach((level, i) => levels.set(level, String(i)));
    events.tracks();
  });
  for (const event of [
    E.LEVELS_UPDATED,
    E.LEVEL_SWITCHED,
    E.AUDIO_TRACKS_UPDATED,
    E.AUDIO_TRACK_SWITCHING,
    E.SUBTITLE_TRACKS_UPDATED,
    E.SUBTITLE_TRACK_SWITCH,
  ])
    hls.on(event, () => events.tracks());
  hls.on(E.LEVEL_LOADED, (_, data) => events.live(data.details.live));
  // Recoveries of the failure in hand: a media error later than
  // RECOVERY_WINDOW after the last recovery is a new failure.
  let recovered = 0;
  let recoveredAt = -Infinity;
  hls.on(E.ERROR, (_, data) => {
    if (!data.fatal) return;
    if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
      const at = performance.now();
      if (at - recoveredAt > RECOVERY_WINDOW) recovered = 0;
      if (recovered < 2) {
        if (recovered++) hls.swapAudioCodec();
        recoveredAt = at;
        hls.recoverMediaError();
        return;
      }
    }
    events.error(hlsFailure(Hls, data));
  });

  const sync = () => parts.gap?.quietSync();
  const watched = ['play', 'playing', 'pause', 'seeking', 'seeked', 'ended'];
  for (const type of watched) video.addEventListener(type, sync);

  /** Stops everything hls.js would do while the element waits. */
  function quiet() {
    hls.pauseBuffering();
    hls.stopLoad();
    parts.abr?.clearTimer();
    sync();
  }

  // Reads the stream again from its live edge, with the tracks it plays.
  // From the playlists it holds after loading stopped for longer than the
  // window, hls.js moves its main loader into the new window but aligns its
  // alternate audio twice, past what can load, and waits for good (1.7.3:
  // level-helper.ts adjustSliding, then alignStream).
  const reread = () => {
    const option = (track) => track && { name: track.name, lang: track.lang };
    const text = hls.subtitleTracks[hls.subtitleTrack];
    Object.assign(hls.config, {
      startPosition: -1,
      audioPreference: option(hls.audioTracks[hls.audioTrack]),
      subtitlePreference: option(text),
    });
    if (!text)
      hls.once(E.SUBTITLE_TRACKS_UPDATED, () => {
        hls.subtitleTrack = -1;
      });
    hls.loadSource(hls.url);
  };

  return {
    tracks,
    /**
     * A live stream's window, from its latest playlist: the element's own
     * seekable range spans what is still buffered behind the window too.
     */
    window() {
      const details = hls.latestLevelDetails;
      return details?.live
        ? { start: details.fragmentStart, end: details.edge }
        : null;
    },
    /** Where hls.js plays a live stream from; null before it knows. */
    liveEdge: () => hls.liveSyncPosition,
    start() {
      hls.attachMedia(video);
      hls.loadSource(request.src);
    },
    quiet,
    /**
     * Loads again, from `position`, when loading was stopped. A live window
     * moves on meanwhile, as fast as the clock, past the playlists hls.js
     * holds. When it has left `position` behind, the stream is read again
     * from its live edge.
     */
    resume(position) {
      const details = hls.latestLevelDetails;
      const left =
        details?.live &&
        details.type !== 'EVENT' &&
        position < details.fragmentStart + details.age;
      if (hls.loadingEnabled) {
        // Loading already.
      } else if (left) reread();
      else hls.startLoad(position, true);
      sync();
    },
    /**
     * Moves to the live edge as it is now, and returns false when the
     * element is to report where once it has sought there. While hls.js
     * loads, its playlists are fresh and `liveSyncPosition` is the edge.
     * Stopped, they are as old as the pause: hls.js reads them again and
     * then knows it, or, stopped for longer than the window, reads the
     * stream again from its edge.
     */
    seekToLive() {
      if (hls.loadingEnabled) {
        const at = hls.liveSyncPosition;
        if (at !== null) video.currentTime = at;
        sync();
        return true;
      }
      const details = hls.latestLevelDetails;
      if (
        details?.live &&
        details.type !== 'EVENT' &&
        details.fragmentStart + details.age >= details.edge
      )
        reread();
      else {
        hls.once(E.LEVEL_UPDATED, () => {
          const at = hls.liveSyncPosition;
          if (at !== null && Math.abs(at - video.currentTime) > 0.1)
            video.currentTime = at;
          // Already there: nothing to seek, and nothing to load paused.
          else if (video.paused) quiet();
        });
        hls.startLoad(video.currentTime, true);
      }
      sync();
      return false;
    },
    selectAudioTrack(id) {
      const at = hls.audioTracks.findIndex(
        (track, i) => audioId(track, i) === id,
      );
      if (at < 0)
        throw new PlayerError('unsupported', 'The source has no ' + id);
      hls.audioTrack = at;
    },
    selectTextTrack(id) {
      if (id === null) {
        hls.subtitleTrack = -1;
        return;
      }
      const at = hls.subtitleTracks.findIndex(
        (track, i) => textId(track, i) === id,
      );
      if (at < 0)
        throw new PlayerError('unsupported', 'The source has no ' + id);
      hls.subtitleDisplay = true;
      hls.subtitleTrack = at;
    },
    selectQuality(id) {
      // The next fragment, not a flush of what is buffered.
      hls.nextLevel =
        id === null
          ? -1
          : hls.levels.findIndex((level) => levelId(level) === id);
    },
    destroy() {
      for (const type of watched) video.removeEventListener(type, sync);
      hls.destroy();
    },
  };
}
