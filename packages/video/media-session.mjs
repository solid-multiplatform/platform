/**
 * A player in the system's media controls (a lock screen, a notification,
 * headset keys, a remote's transport keys), through a W3C-shaped media
 * session port: the host's `mediaSession` service. `<Video>` (`scene.mjs`)
 * binds its player with it. It uses the player contract only, so it serves
 * every engine, Roku's included.
 */

const STEP = 10;

/**
 * Wires `session`'s actions to `player` and tells it the player's state.
 * `report` gets the failure of an action. Returns the function that takes
 * the player out again.
 */
export function bindMediaSession(player, session, metadata, report) {
  const by = (delta) => player.seek(player.snapshot.position + delta);
  const actions = {
    play: () => player.play(),
    pause: () => player.pause(),
    stop: () => player.stop(),
    seekto: (details) => player.seek(details.seekTime),
    seekbackward: () => by(-STEP),
    seekforward: () => by(STEP),
  };
  for (const action of Object.keys(actions))
    session.setActionHandler(action, (details) => {
      actions[action](details).catch(report);
    });
  session.setMetadata(metadata);
  let last = {};
  const publish = (s) => {
    const state =
      s.state === 'playing' || s.state === 'buffering'
        ? 'playing'
        : s.state === 'paused' || s.state === 'ended'
          ? 'paused'
          : 'none';
    if (state !== last.state) session.setPlaybackState(state);
    // The system moves a playing position forward by itself. It is told
    // when playback starts or stops, changes speed or length, or jumps:
    // not on every tick.
    if (
      s.duration !== null &&
      (state !== last.state ||
        s.rate !== last.rate ||
        s.duration !== last.duration ||
        (state === 'playing'
          ? Math.abs(s.position - last.position) > 2.5
          : s.position !== last.position))
    )
      session.setPositionState?.({
        duration: s.duration,
        position: Math.min(s.position, s.duration),
        playbackRate: s.rate,
      });
    last = { state, rate: s.rate, duration: s.duration, position: s.position };
  };
  publish(player.snapshot);
  const unsubscribe = player.subscribe(publish);
  return () => {
    unsubscribe();
    for (const action of Object.keys(actions))
      session.setActionHandler(action, undefined);
    session.setPlaybackState('none');
  };
}
