/**
 * A player with no engine, for tests: a driver behind `createPlayer`, so a
 * test of the fake exercises the contract's core. It has every capability
 * unless told otherwise, and its clock moves only when the test calls
 * `advance`. It schedules nothing.
 *
 * A live source has a window that ends at its live edge; the edge moves on
 * with `advance` whether the source plays or not. `outage` takes the
 * connection down: playback that needs it fails with `network`.
 */
import { PlayerError } from './contract.mjs';
import { createPlayer } from './player.mjs';

const LOADED = ['playing', 'paused', 'buffering', 'ended'];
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
  const windows = options.live ?? {};
  const lists = {
    audioTracks: options.audioTracks ?? [],
    textTracks: options.textTracks ?? [],
    qualities: options.qualities ?? [],
  };
  // The report of the source in place; none between sources.
  let report = null;
  let pip = () => {};
  // The live source in place: the length of its window, and its end.
  let live = null;
  let down = false;
  const tell = (patch) => report?.(patch);
  const start = () => live.edge - live.window;
  const moved = () => ({
    seekableRange: { start: start(), end: live.edge },
    liveEdge: live.edge,
  });
  const lost = () =>
    tell({
      state: 'error',
      error: { code: 'network', message: 'The connection is down' },
    });

  const player = createPlayer({
    capabilities: { ...EVERYTHING, ...options.capabilities },
    connect(listener) {
      pip = listener;
    },
    async load(request, signal, reporter) {
      report = null;
      live = null;
      await null;
      if (signal.aborted) return;
      const code = down ? 'network' : failures[request.src];
      if (code) throw new PlayerError(code, 'Cannot load ' + request.src);
      report = reporter;
      const window = windows[request.src];
      if (window !== undefined || request.live)
        live = { window: window ?? 0, edge: window ?? 0 };
      // Ready at once: one snapshot for the source, at its start.
      tell({
        state: request.play ? 'playing' : 'paused',
        ...(live
          ? { position: live.edge, duration: null, ...moved() }
          : {
              position: Math.min(request.startAt, duration),
              duration,
              seekableRange: { start: 0, end: duration },
            }),
        live: live !== null,
        ...lists,
        audioTrack: lists.audioTracks[0]?.id ?? null,
      });
    },
    play() {
      const position = player.snapshot.position;
      // A live stream that moved on past the position plays from its window.
      tell({
        state: 'playing',
        position: live ? Math.max(position, start()) : position,
      });
    },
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

  /**
   * Lets `seconds` pass. Playback moves on while playing; a live window
   * moves on in any loaded state.
   */
  player.advance = (seconds) => {
    const s = player.snapshot;
    if (!LOADED.includes(s.state)) return;
    if (live) live.edge += seconds;
    if (s.state !== 'playing') return void (live && tell(moved()));
    if (down) return lost();
    const position = s.position + seconds * s.rate;
    if (live)
      tell({
        position: Math.min(Math.max(position, start()), live.edge),
        ...moved(),
      });
    else if (position >= duration) tell({ position: duration, state: 'ended' });
    else tell({ position });
  };
  /**
   * Takes the connection down, or brings it back. While it is down, loads
   * fail and playback fails at the next `advance`, both with `network`.
   */
  player.outage = (isDown) => {
    down = isDown === true;
  };
  return player;
}
