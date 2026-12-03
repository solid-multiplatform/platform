// A NativePlayer over a simulated driver: a ten-second title whose clock
// moves only when the test calls `elapse`.
import { NativePlayer, PlayerOperationError } from '../native.mjs';

export const AUDIO = [
  { id: 'audio:en', label: 'English', language: 'en', available: true },
  { id: 'audio:fr', label: 'Français', language: 'fr', available: true },
  { id: 'audio:dts', label: 'DTS', available: false },
];
export const TEXT = [
  { id: 'text:en', label: 'English', language: 'en', available: true },
];

export function nativeSim({ duration = 10, features, failures = {} } = {}) {
  let active;
  const opened = [];
  const calls = [];
  const player = new NativePlayer(
    'android',
    'sim',
    (request, emit) => {
      opened.push(request);
      let position = 0;
      let playing = false;
      let tracks = {
        audio: AUDIO,
        text: TEXT,
        selectedAudioId: 'audio:en',
        selectedTextId: null,
      };
      const time = () =>
        emit({
          time: { positionSeconds: position, durationSeconds: duration },
        });
      const driver = {
        async prepare(url) {
          if (failures[url])
            throw new PlayerOperationError(failures[url], 'Cannot open ' + url);
          time();
          emit({ tracks });
        },
        play() {
          playing = true;
          emit({ state: 'playing' });
        },
        pause() {
          playing = false;
          emit({ state: 'paused' });
        },
        seek(seconds) {
          position = seconds;
          time();
        },
        setVolume: (level) => calls.push(['volume', level]),
        setMuted: (muted) => calls.push(['muted', muted]),
        selectAudioTrack(id) {
          emit({ tracks: (tracks = { ...tracks, selectedAudioId: id }) });
        },
        selectTextTrack(id) {
          emit({ tracks: (tracks = { ...tracks, selectedTextId: id }) });
        },
        dispose() {
          if (active === driver) active = undefined;
        },
        advance(seconds) {
          if (!playing) return;
          position = Math.min(duration, position + seconds);
          time();
          if (position === duration) {
            playing = false;
            emit({ state: 'ended' });
          }
        },
      };
      return (active = driver);
    },
    {
      canSetVolume: true,
      canSelectAudioTrack: true,
      canSelectTextTrack: true,
      canDisableTextTrack: true,
      ...features,
    },
  );
  return {
    player,
    opened,
    calls,
    async elapse(seconds) {
      active?.advance(seconds);
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}
