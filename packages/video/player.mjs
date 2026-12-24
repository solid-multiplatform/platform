/**
 * The player contract over one engine. A target writes a driver: the
 * engine's calls, the engine's fixed capabilities, and reports of what the
 * engine does, in the contract's words (`player.d.mts`). What the contract
 * promises beyond that is kept here, once for every engine:
 *
 * - a capability the engine lacks rejects with a `CapabilityError` before
 *   anything changes;
 * - transport needs a loaded source, and a source must list a track or a
 *   quality before it can be selected;
 * - a load, stop or dispose overtakes the load in flight, which rejects with
 *   `aborted`, and what the engine still reports for it is dropped;
 * - a load that fails leaves the player in `error`;
 * - the rate, volume and mute an app sets are kept across sources;
 * - snapshots are frozen, change only when a field does, and a list keeps
 *   its identity until its items change.
 *
 * The driver lives as long as the player: `load` and `stop` never make a new
 * engine. Nothing here holds a timer or polls.
 */
import { CapabilityError, IDLE_SNAPSHOT, PlayerError } from './contract.mjs';

const LOADED = ['playing', 'paused', 'buffering', 'ended'];
// The states a driver reports; `idle` and `disposed` are the player's own.
const REPORTED = ['loading', ...LOADED, 'error'];
const FIELDS = [
  'state',
  'position',
  'duration',
  'buffered',
  'seekable',
  'live',
  'audioTrack',
  'textTrack',
  'quality',
];
const LISTS = {
  audioTracks: ['id', 'label', 'language'],
  textTracks: ['id', 'label', 'language'],
  qualities: ['id', 'label', 'width', 'height', 'bitrate'],
};

// Source.type, by its MIME type; case does not matter.
const FORMAT = {
  'application/vnd.apple.mpegurl': 'hls',
  'application/x-mpegurl': 'hls',
  'audio/mpegurl': 'hls',
  'audio/x-mpegurl': 'hls',
  'application/dash+xml': 'dash',
};

/**
 * What a source is: `hls`, `dash` or a `progressive` file. `type` decides
 * when it names one; without it, the extension of the URL's path does.
 */
export function sourceFormat(src, type) {
  const mime = typeof type === 'string' && type.split(';')[0].trim();
  if (mime) {
    const known = FORMAT[mime.toLowerCase()];
    if (known) return known;
    if (/^(video|audio)\//i.test(mime)) return 'progressive';
  }
  const path = String(src).split(/[?#]/)[0].toLowerCase();
  if (path.endsWith('.m3u8')) return 'hls';
  if (path.endsWith('.mpd')) return 'dash';
  return 'progressive';
}

function request(source, system) {
  if (typeof source?.src !== 'string' || !source.src)
    throw new PlayerError('load-failed', 'The source has no URL');
  const headers =
    source.headers && Object.keys(source.headers).length
      ? Object.freeze({ ...source.headers })
      : null;
  const type = typeof source.type === 'string' ? source.type.trim() : '';
  return Object.freeze({
    src: source.src,
    format: sourceFormat(source.src, type),
    // The type and subtype are case-insensitive; codecs parameters are not.
    mime: type ? type.replace(/^[^;]+/, (name) => name.toLowerCase()) : null,
    headers,
    drm: system ? Object.freeze({ system, license: source.drm[system] }) : null,
    startAt:
      Number.isFinite(source.startAt) && source.startAt > 0
        ? source.startAt
        : 0,
    live: source.live === true,
    metadata: source.metadata ?? null,
  });
}

// `next` as the snapshot keeps it: `previous` itself when no item changed.
function list(previous, next, keys) {
  const items = Array.isArray(next) ? next : [];
  if (
    previous.length === items.length &&
    items.every((item, i) =>
      keys.every((key) => item[key] === previous[i][key]),
    )
  )
    return previous;
  return Object.freeze(
    items.map((item) => {
      const copy = {};
      for (const key of keys)
        if (item[key] !== undefined) copy[key] = item[key];
      return Object.freeze(copy);
    }),
  );
}

const failure = (cause, code) =>
  cause instanceof PlayerError || cause instanceof CapabilityError
    ? cause
    : new PlayerError(code, cause?.message ?? String(cause), cause);

/** Puts a driver behind the player contract; the driver is the player's. */
export function createPlayer(driver) {
  const from = driver.capabilities;
  const capabilities = Object.freeze({
    engine: String(from.engine),
    rate: from.rate === true,
    volume: from.volume === true,
    mute: from.mute === true,
    audioTracks: from.audioTracks === true,
    textTracks: from.textTracks === true,
    quality: from.quality === true,
    headers: from.headers === true,
    drm: Object.freeze([...(from.drm ?? [])]),
    pip: from.pip === true,
    autoPip: from.autoPip === true,
    backgroundAudio: from.backgroundAudio === true,
    ...(from.systemControls === true && { systemControls: true }),
  });

  const listeners = new Set();
  let snapshot = IDLE_SNAPSHOT;
  let disposed = false;
  // Counts load, stop and dispose: a report or a failure that belongs to an
  // older count is an overtaken operation's.
  let generation = 0;
  let current = null;

  const publish = (next) => {
    for (const key in next)
      if (next[key] !== snapshot[key]) {
        snapshot = Object.freeze(next);
        for (const listener of Array.from(listeners)) listener(snapshot);
        return;
      }
  };
  const update = (patch) => publish({ ...snapshot, ...patch });
  // What the app set stays; everything about the source goes.
  const unloaded = (state) => ({
    ...IDLE_SNAPSHOT,
    state,
    rate: snapshot.rate,
    volume: snapshot.volume,
    muted: snapshot.muted,
    pip: snapshot.pip,
    autoPip: snapshot.autoPip,
    backgroundAudio: snapshot.backgroundAudio,
  });
  const failed = (error) =>
    snapshot.error?.code === error.code &&
    snapshot.error.message === error.message
      ? snapshot.error
      : Object.freeze({ code: error.code, message: String(error.message) });

  // A driver's report about the source in place.
  const apply = (patch) => {
    const next = { ...snapshot };
    for (const key of FIELDS) if (key in patch) next[key] = patch[key];
    for (const key in LISTS)
      if (key in patch) next[key] = list(snapshot[key], patch[key], LISTS[key]);
    if (!REPORTED.includes(next.state)) next.state = snapshot.state;
    if (next.state === 'error')
      next.error = failed(
        patch.error ??
          snapshot.error ?? { code: 'unknown', message: 'The engine failed' },
      );
    else next.error = null;
    publish(next);
  };

  const aborted = (cause) =>
    new PlayerError(
      'aborted',
      'A later load, stop or dispose took its place',
      cause,
    );
  // A driver call made under `started`, with its failure as the contract's.
  const run = async (started, call) => {
    try {
      return await call();
    } catch (cause) {
      if (started !== generation && !(cause instanceof CapabilityError))
        throw aborted(cause);
      throw failure(cause, 'unknown');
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
  const listed = (items, id) => {
    if (!items.some((item) => item.id === id))
      throw new PlayerError('unsupported', 'The source has no ' + id);
  };
  // Ends the source in place, or the load in flight.
  const release = () => {
    generation++;
    current?.abort();
    current = null;
  };
  // A setting the engine has taken, kept in the snapshot.
  const hold = async (field, value, call) => {
    alive();
    await run(generation, call);
    if (!disposed) update({ [field]: value });
  };

  driver.connect?.((patch) => {
    if (!disposed && 'pip' in patch) update({ pip: patch.pip === true });
  });

  return {
    capabilities,
    get snapshot() {
      return snapshot;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    async load(source) {
      if (source?.headers && Object.keys(source.headers).length)
        need('headers');
      const system = capabilities.drm.find((name) => source?.drm?.[name]);
      if (source?.drm && !system) throw new CapabilityError('drm');
      alive();
      release();
      const started = generation;
      const controller = (current = new AbortController());
      publish(unloaded('loading'));
      const report = (patch) => {
        if (started === generation && patch) apply(patch);
      };
      try {
        await driver.load(request(source, system), controller.signal, report);
        if (started === generation && snapshot.state === 'error')
          throw new PlayerError(snapshot.error.code, snapshot.error.message);
      } catch (cause) {
        if (started !== generation) throw aborted(cause);
        const error = failure(cause, 'load-failed');
        publish({ ...unloaded('error'), error: failed(error) });
        throw error;
      }
      if (started !== generation) throw aborted();
      if (snapshot.state === 'loading') update({ state: 'paused' });
    },
    async play() {
      loaded();
      const started = generation;
      if (snapshot.state === 'ended') await run(started, () => driver.seek(0));
      await run(started, () => driver.play());
    },
    async pause() {
      loaded();
      await run(generation, () => driver.pause());
    },
    async seek(seconds) {
      loaded();
      if (!Number.isFinite(seconds))
        throw new PlayerError('seek-failed', 'Not a position: ' + seconds);
      if (!snapshot.seekable)
        throw new PlayerError('unsupported', 'The source is not seekable');
      const target = Math.max(
        0,
        Math.min(seconds, snapshot.duration ?? Infinity),
      );
      await run(generation, () => driver.seek(target));
    },
    async stop() {
      alive();
      release();
      publish(unloaded('idle'));
      await run(generation, () => driver.stop());
    },
    async dispose() {
      if (disposed) return;
      release();
      disposed = true;
      publish({ ...unloaded('disposed'), pip: false });
      listeners.clear();
      try {
        await driver.dispose();
      } catch (cause) {
        throw failure(cause, 'unknown');
      }
    },

    async setRate(rate) {
      need('rate');
      await hold('rate', rate, () => driver.setRate(rate));
    },
    async setVolume(level) {
      need('volume');
      const value = Math.max(0, Math.min(1, level));
      await hold('volume', value, () => driver.setVolume(value));
    },
    async setMuted(muted) {
      need('mute');
      const value = !!muted;
      await hold('muted', value, () => driver.setMuted(value));
    },
    async selectAudioTrack(id) {
      need('audioTracks');
      loaded();
      listed(snapshot.audioTracks, id);
      await run(generation, () => driver.selectAudioTrack(id));
    },
    async selectTextTrack(id) {
      need('textTracks');
      loaded();
      if (id !== null) listed(snapshot.textTracks, id);
      await run(generation, () => driver.selectTextTrack(id));
    },
    async selectQuality(id) {
      need('quality');
      loaded();
      if (id !== null) listed(snapshot.qualities, id);
      // The engine chooses already; a plain file has no choice to give back.
      else if (snapshot.quality === null) return;
      await run(generation, () => driver.selectQuality(id));
    },

    async enterPip() {
      need('pip');
      loaded();
      await run(generation, () => driver.enterPip());
    },
    async exitPip() {
      need('pip');
      alive();
      await run(generation, () => driver.exitPip());
    },
    async setAutoPip(enabled) {
      need('autoPip');
      const value = !!enabled;
      await hold('autoPip', value, () => driver.setAutoPip(value));
    },
    async setBackgroundAudio(enabled) {
      need('backgroundAudio');
      const value = !!enabled;
      await hold('backgroundAudio', value, () =>
        driver.setBackgroundAudio(value),
      );
    },
  };
}
