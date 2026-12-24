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

const named = (track, index, what) =>
  track.name || track.lang || `${what} ${index + 1}`;
const described = (id, label, language) =>
  language ? { id, label, language } : { id, label };

/** A fatal hls.js error as the contract's. */
export function hlsFailure(Hls, data) {
  const status = data.response?.code;
  const { NETWORK_ERROR, MEDIA_ERROR, MUX_ERROR } = Hls.ErrorTypes;
  let code = 'load-failed';
  if (data.type === NETWORK_ERROR && !/Parsing/.test(data.details))
    code =
      status === 401 || status === 403
        ? 'unauthorized'
        : status === 404 || status === 410
          ? 'not-found'
          : 'network';
  else if (
    (data.type === MEDIA_ERROR || data.type === MUX_ERROR) &&
    /Codec/i.test(data.details)
  )
    code = 'unsupported-format';
  return new PlayerError(
    code,
    `The HLS stream failed: ${data.details}${status ? ` (HTTP ${status})` : ''}`,
    data.error,
  );
}

/**
 * hls.js for one source on `video`. `events` hears the source's tracks and
 * its fatal errors. The caller attaches nothing itself: `start` does.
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
  hls.on(E.LEVEL_LOADED, (_, data) => {
    if (data.details.live) events.live();
  });
  hls.on(E.ERROR, (_, data) => {
    if (data.fatal) events.error(hlsFailure(Hls, data));
  });

  const sync = () => parts.gap?.quietSync();
  const watched = ['play', 'playing', 'pause', 'seeking', 'seeked', 'ended'];
  for (const type of watched) video.addEventListener(type, sync);

  return {
    tracks,
    start() {
      hls.attachMedia(video);
      hls.loadSource(request.src);
    },
    /** Stops everything hls.js would do while the element waits. */
    quiet() {
      hls.pauseBuffering();
      hls.stopLoad();
      parts.abr?.clearTimer();
      sync();
    },
    /** Loads again, from `position`, when loading was stopped. */
    resume(position) {
      if (!hls.loadingEnabled) hls.startLoad(position, true);
      sync();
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
