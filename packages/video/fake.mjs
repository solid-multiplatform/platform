/**
 * A player with no engine, for tests: it implements the contract directly,
 * has every capability unless told otherwise, and its clock moves only when
 * the test calls `advance`. It schedules nothing.
 */
import { CapabilityError, IDLE_SNAPSHOT, PlayerError } from './contract.mjs';

const EVERYTHING = {
  engine: 'fake',
  rate: true,
  volume: true,
  mute: true,
  audioTracks: true,
  textTracks: true,
  quality: true,
  headers: true,
  drm: ['widevine'],
  pip: true,
  autoPip: true,
  backgroundAudio: true,
};
const LOADED = ['playing', 'paused', 'buffering', 'ended'];

export function createFakePlayer(options = {}) {
  const duration = options.duration ?? 10;
  const failures = options.failures ?? {};
  const capabilities = Object.freeze({
    ...EVERYTHING,
    ...options.capabilities,
  });
  const lists = {
    audioTracks: Object.freeze(options.audioTracks ?? []),
    textTracks: Object.freeze(options.textTracks ?? []),
    qualities: Object.freeze(options.qualities ?? []),
  };
  const listeners = new Set();
  let snapshot = IDLE_SNAPSHOT;
  let generation = 0;

  const set = (patch) => {
    let changed = false;
    for (const key in patch) if (patch[key] !== snapshot[key]) changed = true;
    if (!changed) return;
    snapshot = Object.freeze({ ...snapshot, ...patch });
    for (const listener of Array.from(listeners)) listener(snapshot);
  };
  // What the app set stays; everything about the source goes.
  const unloaded = (state) => ({
    ...IDLE_SNAPSHOT,
    state,
    rate: snapshot.rate,
    volume: snapshot.volume,
    muted: snapshot.muted,
    autoPip: snapshot.autoPip,
    backgroundAudio: snapshot.backgroundAudio,
  });
  const need = (capability) => {
    if (!capabilities[capability]) throw new CapabilityError(capability);
  };
  const alive = () => {
    if (snapshot.state === 'disposed')
      throw new PlayerError('invalid-state', 'The player is disposed');
  };
  const loaded = () => {
    alive();
    if (!LOADED.includes(snapshot.state))
      throw new PlayerError('invalid-state', 'No source is loaded');
  };
  const listed = (list, id) => {
    if (!list.some((item) => item.id === id))
      throw new PlayerError('unsupported', 'The source has no ' + id);
  };

  return {
    capabilities,
    get snapshot() {
      return snapshot;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** Lets `seconds` of playback pass. Does nothing unless playing. */
    advance(seconds) {
      if (snapshot.state !== 'playing') return;
      const position = snapshot.position + seconds * snapshot.rate;
      if (snapshot.duration !== null && position >= snapshot.duration)
        set({ position: snapshot.duration, state: 'ended' });
      else set({ position });
    },

    async load(source) {
      if (source.headers && Object.keys(source.headers).length) need('headers');
      if (
        source.drm &&
        !Object.keys(source.drm).some((system) =>
          capabilities.drm.includes(system),
        )
      )
        throw new CapabilityError('drm');
      alive();
      const started = ++generation;
      set(unloaded('loading'));
      await null;
      if (started !== generation)
        throw new PlayerError(
          'aborted',
          'A later load, stop or dispose took its place',
        );
      const code = failures[source.src];
      if (code) {
        const error = new PlayerError(code, 'Cannot load ' + source.src);
        set({ state: 'error', error: { code, message: error.message } });
        throw error;
      }
      const live = source.live === true;
      set({
        state: 'paused',
        position: live ? 0 : Math.min(source.startAt ?? 0, duration),
        duration: live ? null : duration,
        seekable: !live,
        live,
        ...lists,
        audioTrack: lists.audioTracks[0]?.id ?? null,
      });
    },
    async play() {
      loaded();
      set({
        state: 'playing',
        position: snapshot.state === 'ended' ? 0 : snapshot.position,
      });
    },
    async pause() {
      loaded();
      set({ state: 'paused' });
    },
    async seek(seconds) {
      loaded();
      if (!Number.isFinite(seconds))
        throw new PlayerError('seek-failed', 'Not a position: ' + seconds);
      if (!snapshot.seekable)
        throw new PlayerError('unsupported', 'The source is not seekable');
      set({ position: Math.max(0, Math.min(seconds, snapshot.duration)) });
    },
    async stop() {
      alive();
      generation++;
      set(unloaded('idle'));
    },
    async dispose() {
      if (snapshot.state === 'disposed') return;
      generation++;
      set(unloaded('disposed'));
      listeners.clear();
    },

    async setRate(rate) {
      need('rate');
      alive();
      set({ rate });
    },
    async setVolume(level) {
      need('volume');
      alive();
      set({ volume: Math.max(0, Math.min(1, level)) });
    },
    async setMuted(muted) {
      need('mute');
      alive();
      set({ muted: !!muted });
    },
    async selectAudioTrack(id) {
      need('audioTracks');
      loaded();
      listed(snapshot.audioTracks, id);
      set({ audioTrack: id });
    },
    async selectTextTrack(id) {
      need('textTracks');
      loaded();
      if (id !== null) listed(snapshot.textTracks, id);
      set({ textTrack: id });
    },
    async selectQuality(id) {
      need('quality');
      loaded();
      if (id !== null) listed(snapshot.qualities, id);
      set({ quality: id });
    },

    async enterPip() {
      need('pip');
      loaded();
      set({ pip: true });
    },
    async exitPip() {
      need('pip');
      alive();
      set({ pip: false });
    },
    async setAutoPip(enabled) {
      need('autoPip');
      alive();
      set({ autoPip: !!enabled });
    },
    async setBackgroundAudio(enabled) {
      need('backgroundAudio');
      alive();
      set({ backgroundAudio: !!enabled });
    },
  };
}
