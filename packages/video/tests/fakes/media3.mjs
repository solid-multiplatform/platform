// Stands in for the Media3 classes android.mjs calls, with an ExoPlayer that
// plays a ten-second title on a clock the test moves. It follows ExoPlayer
// where the adapter depends on it, as seen on an emulator: callbacks come
// from `prepare` on a later turn; `play` at the end does nothing until a
// seek; a seek answers with its target at once, goes through BUFFERING
// whether the player is paused or not, and reports its discontinuity and
// READY after the caller has moved on.
const BUFFERING = 2;
const READY = 3;
const ENDED = 4;
const AUDIO = 1;
const TEXT = 3;

export function installMedia3({ duration = 10, failures = [] } = {}) {
  const players = [];

  class ExoPlayer {
    listeners = new Set();
    state = 1;
    position = 0;
    playWhenReady = false;
    playing = false;
    speed = 1;
    volume = 1;
    released = false;
    selected = { [AUDIO]: 0, [TEXT]: -1 };
    emit(name, ...args) {
      for (const listener of Array.from(this.listeners))
        listener[name]?.(...args);
    }
    addListener(listener) {
      this.listeners.add(listener);
    }
    removeListener(listener) {
      this.listeners.delete(listener);
    }
    setMediaItem(item) {
      this.uri = item.uri;
    }
    prepare() {
      queueMicrotask(() => {
        if (this.released) return;
        if (failures.includes(this.uri)) return this.emit('onPlayerError');
        this.state = READY;
        this.emit('onTracksChanged');
        this.emit('onPlaybackStateChanged', READY);
      });
    }
    settle() {
      const playing = this.playWhenReady && this.state === READY;
      if (playing === this.playing) return;
      this.playing = playing;
      this.emit('onIsPlayingChanged', playing);
    }
    play() {
      this.playWhenReady = true;
      this.settle();
    }
    pause() {
      this.playWhenReady = false;
      this.settle();
    }
    seekTo(ms) {
      this.position = Math.min(ms, duration * 1000);
      this.state = BUFFERING;
      this.settle();
      this.emit('onPlaybackStateChanged', BUFFERING);
      const seek = (this.seeks = (this.seeks ?? 0) + 1);
      setImmediate(() => {
        if (this.released || seek !== this.seeks) return;
        this.emit('onPositionDiscontinuity');
        this.state = READY;
        this.emit('onPlaybackStateChanged', READY);
        this.settle();
      });
    }
    getPlayWhenReady() {
      return this.playWhenReady;
    }
    /** Lets `seconds` of the clock pass. */
    advance(seconds) {
      if (!this.playing) return;
      this.position += seconds * 1000 * this.speed;
      if (this.position < duration * 1000) return;
      this.position = duration * 1000;
      this.state = ENDED;
      this.emit('onPlaybackStateChanged', ENDED);
      this.settle();
    }
    getCurrentPosition() {
      return this.position;
    }
    getDuration() {
      return this.state === 1 ? 0 : duration * 1000;
    }
    isCurrentMediaItemSeekable() {
      return true;
    }
    getPlaybackState() {
      return this.state;
    }
    setVolume(volume) {
      this.volume = volume;
    }
    setPlaybackSpeed(speed) {
      this.speed = speed;
    }
    release() {
      this.released = true;
    }
    getCurrentTracks() {
      const group = (type, formats) => ({
        length: formats.length,
        getType: () => type,
        getTrackFormat: (i) => formats[i],
        isTrackSupported: () => true,
        isTrackSelected: (i) => this.selected[type] === i,
        getMediaTrackGroup: () => type,
      });
      const groups = [
        group(AUDIO, [
          { label: 'English', language: 'en' },
          { label: 'Deutsch', language: 'de' },
        ]),
        group(TEXT, [{ label: 'English', language: 'en' }]),
      ];
      return {
        getGroups: () => ({ size: () => groups.length, get: (i) => groups[i] }),
      };
    }
    getTrackSelectionParameters() {
      const change = {};
      const builder = {
        clearOverridesOfType: () => builder,
        setTrackTypeDisabled(type, disabled) {
          if (disabled) change[type] = -1;
          return builder;
        },
        setOverrideForType(override) {
          change[override.group] = override.index;
          return builder;
        },
        build: () => change,
      };
      return { buildUpon: () => builder };
    }
    setTrackSelectionParameters(change) {
      Object.assign(this.selected, change);
      this.emit('onTracksChanged');
    }
  }

  globalThis.androidx = {
    media3: {
      exoplayer: {
        ExoPlayer: {
          Builder: class {
            build() {
              const player = new ExoPlayer();
              players.push(player);
              return player;
            }
          },
        },
      },
      ui: {
        PlayerView: class {
          setFocusable() {}
          setClickable() {}
          setUseController() {}
          setPlayer(player) {
            this.player = player;
          }
          setResizeMode() {}
        },
      },
      common: {
        Player: {
          Listener: function (callbacks) {
            return callbacks;
          },
        },
        MediaItem: { fromUri: (uri) => ({ uri }) },
        TrackSelectionOverride: class {
          constructor(group, index) {
            this.group = group;
            this.index = index;
          }
        },
      },
    },
  };

  return {
    players,
    /** The engine of the source loaded last. */
    get current() {
      return players.findLast((player) => !player.released);
    },
  };
}
