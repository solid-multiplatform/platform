/**
 * A player with no engine, for tests: a driver behind `createPlayer`, so a
 * test of the fake exercises the contract's core. It has every capability
 * unless told otherwise, and its clock moves only when the test calls
 * `advance`. It schedules nothing.
 */
import { PlayerError } from './contract.mjs';
import { createPlayer } from './player.mjs';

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

export function createFakePlayer(options = {}) {
  const duration = options.duration ?? 10;
  const failures = options.failures ?? {};
  const lists = {
    audioTracks: options.audioTracks ?? [],
    textTracks: options.textTracks ?? [],
    qualities: options.qualities ?? [],
  };
  // The report of the source in place; none between sources.
  let report = null;
  let pip = () => {};
  const tell = (patch) => report?.(patch);

  const player = createPlayer({
    capabilities: { ...EVERYTHING, ...options.capabilities },
    connect(listener) {
      pip = listener;
    },
    async load(request, signal, reporter) {
      report = null;
      await null;
      if (signal.aborted) return;
      const code = failures[request.src];
      if (code) throw new PlayerError(code, 'Cannot load ' + request.src);
      report = reporter;
      const live = request.live;
      // Ready at once: one snapshot for the source, as `paused`.
      tell({
        state: 'paused',
        position: live ? 0 : Math.min(request.startAt, duration),
        duration: live ? null : duration,
        seekable: !live,
        live,
        ...lists,
        audioTrack: lists.audioTracks[0]?.id ?? null,
      });
    },
    play: () => tell({ state: 'playing' }),
    pause: () => tell({ state: 'paused' }),
    seek: (seconds) => tell({ position: seconds }),
    stop() {
      report = null;
    },
    dispose() {
      report = null;
    },
    setRate() {},
    setVolume() {},
    setMuted() {},
    selectAudioTrack: (id) => tell({ audioTrack: id }),
    selectTextTrack: (id) => tell({ textTrack: id }),
    selectQuality: (id) => tell({ quality: id }),
    enterPip: () => pip({ pip: true }),
    exitPip: () => pip({ pip: false }),
    setAutoPip() {},
    setBackgroundAudio() {},
  });

  /** Lets `seconds` of playback pass. Does nothing unless playing. */
  player.advance = (seconds) => {
    const s = player.snapshot;
    if (s.state !== 'playing') return;
    const position = s.position + seconds * s.rate;
    if (s.duration !== null && position >= s.duration)
      tell({ position: s.duration, state: 'ended' });
    else tell({ position });
  };
  return player;
}
