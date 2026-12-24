/**
 * Puts one of this package's engines behind the player contract. An engine is
 * a player of the vendored shape (`core.d.mts`): `NativePlayer` with its
 * Media3, AVPlayer and SceneGraph drivers. The engine is used as it is;
 * nothing here polls it or holds a timer. The web engine is a driver of
 * `player.mjs` instead, where the other engines move one by one.
 *
 * What the vendored shape has no word for (rate, picture-in-picture,
 * background audio) a target passes as `features`: the calls that do it on
 * that target. A feature that is passed is a capability the player has.
 *
 * The vendored shape reports no seekable window and no live edge: a live
 * source is reported with neither, and cannot seek; a source that is not
 * live seeks from 0 to its duration. `positionAt` is the time the engine's
 * position reached the player.
 */
import { CapabilityError, IDLE_SNAPSHOT, PlayerError } from './contract.mjs';

const STATE = {
  idle: 'idle',
  opening: 'loading',
  ready: 'paused',
  playing: 'playing',
  paused: 'paused',
  buffering: 'buffering',
  ended: 'ended',
  stopped: 'idle',
  error: 'error',
  disposed: 'disposed',
};

// The engine's error codes, as the contract's.
const CODE = {
  'invalid-state': 'invalid-state',
  'unsupported-operation': 'unsupported',
  'authorization-unsupported': 'unsupported',
  'connection-failed': 'network',
  'authorization-failed': 'unauthorized',
  'expired-source': 'not-found',
  'unsupported-format': 'unsupported-format',
  'autoplay-blocked': 'autoplay-blocked',
  'engine-unavailable': 'engine-unavailable',
  'prepare-failed': 'load-failed',
  'seek-failed': 'seek-failed',
};

// The engines name a container; the contract takes a MIME type.
const FORMAT = {
  'application/vnd.apple.mpegurl': 'hls',
  'application/x-mpegurl': 'hls',
  'application/dash+xml': 'dash',
  'video/mp4': 'mp4',
};

const LOADED = ['playing', 'paused', 'buffering', 'ended'];
const PLAYING = ['playing', 'buffering'];

const now =
  typeof performance === 'object' && typeof performance.now === 'function'
    ? () => performance.now()
    : () => Date.now();

const track = ({ id, label, language }) =>
  language === undefined ? { id, label } : { id, label, language };

// `next` as the contract lists it; `previous` itself when nothing changed, so
// a list keeps its identity however often the engine rebuilds its own.
function tracks(previous, next) {
  const list = next.filter((item) => item.available).map(track);
  const same =
    previous?.length === list.length &&
    list.every(
      (item, i) =>
        item.id === previous[i].id &&
        item.label === previous[i].label &&
        item.language === previous[i].language,
    );
  return same ? previous : Object.freeze(list);
}

export function adaptPlayer(engine, features = {}) {
  const from = engine.capabilities;
  const capabilities = Object.freeze({
    engine: from.engine,
    rate: !!features.rate,
    volume:
      from.canSetVolume === true && typeof engine.setVolume === 'function',
    mute: typeof engine.setMuted === 'function',
    audioTracks: from.canSelectAudioTrack === true,
    textTracks: from.canSelectTextTrack === true,
    quality: typeof engine.selectQuality === 'function',
    headers: from.canUseRequestHeaders === true,
    drm: Object.freeze([...(features.drm ?? [])]),
    pip: !!features.pip,
    autoPip: !!features.autoPip,
    backgroundAudio: !!features.backgroundAudio,
    ...(features.systemControls && { systemControls: true }),
  });

  const listeners = new Set();
  let snapshot = IDLE_SNAPSHOT;
  let disposed = false;
  // Counts load, stop and dispose. An operation that started under an older
  // count and failed was overtaken, whatever the engine said.
  let generation = 0;
  // What the app set; an engine that reports its own volume is read instead.
  let volume = 1;
  let muted = false;
  // What the target's features hold: the engine knows none of it.
  const held = { rate: 1, pip: false, autoPip: false, backgroundAudio: false };
  let audioTracks, textTracks;
  // Mapped once for each object of the engine's; most engines report none.
  let qualitiesFrom;
  let qualities = IDLE_SNAPSHOT.qualities;
  let errorFrom, error;
  // A load the engine refused before it changed its own state.
  let refused = null;
  // The source in place, or the last one: what `retry` loads again.
  let last = null;

  const read = (s) => {
    const state = disposed ? 'disposed' : (STATE[s.state] ?? 'idle');
    const sound = {
      ...held,
      volume: s.volume?.level ?? volume,
      muted: s.volume?.muted ?? muted,
    };
    if (refused && !disposed)
      return { ...IDLE_SNAPSHOT, state: 'error', ...sound, error: refused };
    if (state === 'idle' || state === 'disposed')
      return { ...IDLE_SNAPSHOT, state, ...sound };
    audioTracks = tracks(audioTracks, s.tracks.audio);
    textTracks = tracks(textTracks, s.tracks.text);
    if (s.qualities !== qualitiesFrom) {
      qualitiesFrom = s.qualities;
      qualities = Object.freeze(
        (s.qualities ?? []).filter((item) => item.id !== 'auto'),
      );
    }
    if (s.error !== errorFrom) {
      errorFrom = s.error;
      error = s.error && {
        code: CODE[s.error.code] ?? 'unknown',
        message: s.error.message,
      };
    }
    const live = s.kind === 'live';
    const duration = live ? null : s.time.durationSeconds;
    const end = s.time.seekable !== false && duration > 0 ? duration : null;
    const position = s.time.positionSeconds;
    return {
      ...IDLE_SNAPSHOT,
      state,
      position,
      positionAt:
        position === snapshot.position && state === snapshot.state
          ? snapshot.positionAt
          : now(),
      duration,
      buffered: s.time.bufferedEndSeconds ?? null,
      seekableRange:
        end === null
          ? null
          : snapshot.seekableRange?.end === end
            ? snapshot.seekableRange
            : Object.freeze({ start: 0, end }),
      seekable: end !== null,
      live,
      ...sound,
      audioTracks,
      textTracks,
      qualities,
      audioTrack: s.tracks.selectedAudioId,
      textTrack: s.tracks.selectedTextId,
      quality:
        s.selectedQualityId && s.selectedQualityId !== 'auto'
          ? s.selectedQualityId
          : null,
      error,
    };
  };

  const publish = (s) => {
    const next = read(s);
    let changed = false;
    for (const key in next) if (next[key] !== snapshot[key]) changed = true;
    if (!changed) return;
    if (next.state === 'error' && snapshot.state !== 'error' && last)
      last.interrupted = PLAYING.includes(snapshot.state);
    snapshot = Object.freeze(next);
    for (const listener of Array.from(listeners)) listener(snapshot);
  };
  const unsubscribe = engine.subscribe((s) => {
    if (!disposed) publish(s);
  });
  // The system can end picture-in-picture on its own: the feature says when.
  const unwatch = features.pip?.subscribe((active) => {
    held.pip = active;
    if (!disposed) publish(engine.snapshot);
  });
  const unwatchSource = features.sourceErrors?.subscribe((error) => {
    if (disposed) return;
    generation++;
    refused = { code: error.code, message: error.message };
    publish(engine.snapshot);
    void engine.stop().catch(() => {});
  });
  // A setting a feature keeps: stored once the feature has taken it.
  const hold = async (name, value) => {
    need(name);
    alive();
    await run(generation, () => features[name].set(value));
    held[name] = value;
    publish(engine.snapshot);
  };

  const aborted = (cause) =>
    new PlayerError(
      'aborted',
      'A later load, stop or dispose took its place',
      cause,
    );
  // Runs an engine call that started under `started`; its failure is the
  // contract's error.
  const run = async (started, call) => {
    try {
      return await call();
    } catch (cause) {
      if (cause instanceof CapabilityError || cause instanceof PlayerError)
        throw cause;
      if (started !== generation) throw aborted(cause);
      throw new PlayerError(
        CODE[cause?.code] ?? 'unknown',
        cause?.message ?? String(cause),
        cause,
      );
    }
  };
  const need = (capability) => {
    if (!capabilities[capability]) throw new CapabilityError(capability);
  };
  const invalid = (message) => new PlayerError('invalid-state', message);
  const alive = () => {
    if (disposed) throw invalid('The player is disposed');
  };
  const loaded = () => {
    alive();
    if (!LOADED.includes(snapshot.state)) throw invalid('No source is loaded');
  };
  const listed = (list, id) => {
    if (!list.some((item) => item.id === id))
      throw new PlayerError('unsupported', 'The source has no ' + id);
  };

  // `kept`: what a retry restores, for the next retry should this load
  // fail.
  async function load(source, options, kept = null) {
    const headers = source.headers;
    const withHeaders = headers !== undefined && Object.keys(headers).length;
    if (withHeaders) need('headers');
    const system = capabilities.drm.find((name) => source.drm?.[name]);
    if (source.drm && !system) throw new CapabilityError('drm');
    alive();
    const started = ++generation;
    const before = engine.snapshot;
    const autoplay = options?.play === true;
    // The engine plays at once unless the sound has to be set first.
    const sound =
      (capabilities.volume && volume !== 1) || (capabilities.mute && muted);
    refused = null;
    last = { source, opened: false, interrupted: false, kept };
    try {
      await run(started, () =>
        engine.open({
          url: source.src,
          kind: source.live ? 'live' : 'vod',
          paused: !autoplay || sound,
          startAtSeconds: source.startAt,
          deliveryFormat: FORMAT[source.type] ?? source.type,
          // The source is the media itself, not a server's rolling window:
          // the engine's own duration is the title's.
          adoptEngineDuration: true,
          authorization: withHeaders ? { headers } : undefined,
          ...(source.metadata && { metadata: source.metadata }),
          ...(system && { drm: { system, license: source.drm[system] } }),
        }),
      );
    } catch (failure) {
      if (started === generation)
        last.interrupted = autoplay || kept?.resume === true;
      // An engine may refuse a source before it touches its state, and so
      // keep playing the one before. The contract releases that one and
      // reports the failure.
      if (
        failure.code !== 'aborted' &&
        started === generation &&
        (engine.snapshot === before || engine.snapshot.state !== 'error')
      ) {
        await engine.stop().catch(() => {});
        if (started === generation) {
          refused = { code: failure.code, message: failure.message };
          publish(engine.snapshot);
        }
      }
      throw failure;
    }
    // Some engines resolve an overtaken open instead of rejecting it.
    if (started !== generation) throw aborted();
    last.opened = true;
    // A native engine makes a new driver for each source.
    if (capabilities.volume && volume !== 1)
      await run(started, () => engine.setVolume(volume));
    if (capabilities.mute && muted)
      await run(started, () => engine.setMuted(true));
    if (autoplay && sound) await run(started, () => engine.play());
  }

  async function play() {
    loaded();
    const started = generation;
    if (snapshot.state === 'ended') await run(started, () => engine.seek(0));
    await run(started, () => engine.play());
  }

  return {
    capabilities,
    get snapshot() {
      return snapshot;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    load: (source, options) => load(source, options),
    async retry() {
      alive();
      const was = snapshot;
      if (!last || !(was.state === 'error' || LOADED.includes(was.state)))
        throw invalid('No source to load again');
      const { source, opened, interrupted, kept: before } = last;
      const resume =
        was.state === 'error' ? interrupted : PLAYING.includes(was.state);
      // The tracks as they were; a load that failed again lost them.
      const kept = opened
        ? { resume, audioTrack: was.audioTrack, textTrack: was.textTrack }
        : { ...before, resume };
      // A live stream starts at its live edge; anything else where it was.
      await load(
        was.live
          ? { ...source, startAt: undefined, live: true }
          : { ...source, startAt: opened ? was.position : source.startAt },
        undefined,
        kept,
      );
      const started = generation;
      const select = async (capability, field, items, call) => {
        const id = kept[field];
        if (
          id === undefined ||
          !capabilities[capability] ||
          snapshot[field] === id ||
          (id === null
            ? field === 'audioTrack' || !from.canDisableTextTrack
            : !snapshot[items].some((item) => item.id === id))
        )
          return;
        if (started !== generation) throw aborted();
        await run(started, () => engine[call](id));
      };
      await select(
        'audioTracks',
        'audioTrack',
        'audioTracks',
        'selectAudioTrack',
      );
      await select('textTracks', 'textTrack', 'textTracks', 'selectTextTrack');
      if (started !== generation) throw aborted();
      if (resume) await play();
    },
    play,
    async pause() {
      loaded();
      await run(generation, () => engine.pause());
    },
    async seek(seconds) {
      loaded();
      if (!Number.isFinite(seconds))
        throw new PlayerError('seek-failed', 'Not a position: ' + seconds);
      const range = snapshot.seekableRange;
      if (!range)
        throw new PlayerError('unsupported', 'The source is not seekable');
      const target = Math.max(range.start, Math.min(seconds, range.end));
      await run(generation, () => engine.seek(target));
    },
    async seekToLive() {
      loaded();
      // The vendored shape reports no live edge.
      throw new PlayerError(
        'unsupported',
        snapshot.live
          ? 'This engine reports no live edge'
          : 'The source is not live',
      );
    },
    async stop() {
      alive();
      generation++;
      refused = null;
      await run(generation, () => engine.stop());
      publish(engine.snapshot);
    },
    async dispose() {
      if (disposed) return;
      generation++;
      disposed = true;
      unsubscribe();
      unwatch?.();
      unwatchSource?.();
      held.pip = false;
      try {
        await run(generation, () => engine.dispose());
      } finally {
        publish(engine.snapshot);
        listeners.clear();
      }
    },

    setRate: (rate) => hold('rate', rate),
    async setVolume(level) {
      need('volume');
      alive();
      const next = Math.max(0, Math.min(1, level));
      if (LOADED.includes(snapshot.state))
        await run(generation, () => engine.setVolume(next));
      volume = next;
      publish(engine.snapshot);
    },
    async setMuted(value) {
      need('mute');
      alive();
      if (LOADED.includes(snapshot.state))
        await run(generation, () => engine.setMuted(!!value));
      muted = !!value;
      publish(engine.snapshot);
    },
    async selectAudioTrack(id) {
      need('audioTracks');
      loaded();
      listed(snapshot.audioTracks, id);
      await run(generation, () => engine.selectAudioTrack(id));
    },
    async selectTextTrack(id) {
      need('textTracks');
      loaded();
      if (id !== null) listed(snapshot.textTracks, id);
      else if (!from.canDisableTextTrack)
        throw new PlayerError('unsupported', 'Captions cannot be turned off');
      await run(generation, () => engine.selectTextTrack(id));
    },
    async selectQuality(id) {
      need('quality');
      loaded();
      if (id !== null) listed(snapshot.qualities, id);
      // The engine chooses already; a plain file has no choice to give back.
      else if (snapshot.quality === null) return;
      await run(generation, () => engine.selectQuality(id ?? 'auto'));
    },

    async enterPip() {
      need('pip');
      loaded();
      await run(generation, () => features.pip.enter());
    },
    async exitPip() {
      need('pip');
      alive();
      await run(generation, () => features.pip.exit());
    },
    setAutoPip: (enabled) => hold('autoPip', !!enabled),
    setBackgroundAudio: (enabled) => hold('backgroundAudio', !!enabled),
  };
}
