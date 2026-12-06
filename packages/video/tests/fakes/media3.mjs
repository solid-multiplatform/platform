import { Application } from './nativescript-core.mjs';

// Stands in for the Media3 classes android.mjs calls, with an ExoPlayer that
// plays a ten-second title on a clock the test moves. It follows ExoPlayer
// where the adapter depends on it, as seen on an emulator: callbacks come
// from `prepare` on a later turn; `play` at the end does nothing until a
// seek; a seek answers with its target at once, goes through BUFFERING
// whether the player is paused or not, and reports its discontinuity and
// READY after the caller has moved on.
const BUFFERING = 2;
const READY = 3;
// ActivityInfo.FLAG_SUPPORTS_PICTURE_IN_PICTURE
const SUPPORTS_PICTURE_IN_PICTURE = 0x400000;
const ENDED = 4;
const AUDIO = 1;
const VIDEO = 2;
const TEXT = 3;

/**
 * `pip`: the device has picture-in-picture; `declared`: the app's activity
 * declares it in its manifest; `sdk`: the Android API level.
 */
export function installMedia3({
  duration = 10,
  failures = [],
  pip = false,
  declared = pip,
  background = false,
  drm = [],
  sdk = 36,
} = {}) {
  const players = [];
  globalThis.java = {
    util: {
      HashMap: class extends Map {
        put(key, value) {
          this.set(key, value);
        }
      },
    },
  };
  const playback = {
    current: undefined,
    isDeclared: () => background,
    attach(_context, player) {
      playback.current = player;
    },
    detach(player) {
      if (playback.current === player) playback.current = undefined;
    },
  };
  globalThis.dev = {
    solidmultiplatform: { video: { PlaybackService: playback } },
  };

  // The activity, as far as picture-in-picture goes.
  const activity = {
    mode: false,
    params: undefined,
    listeners: new Set(),
    started: [],
    getComponentName: () => 'test/.Activity',
    getClass: () => 'Activity',
    getPackageManager: () => ({
      getActivityInfo: () => ({
        flags: declared ? SUPPORTS_PICTURE_IN_PICTURE : 0,
      }),
    }),
    isInPictureInPictureMode: () => activity.mode,
    setPictureInPictureParams(params) {
      activity.params = params;
    },
    /** The mode changes, by the app's call or by the system. */
    change(mode) {
      if (activity.mode === mode) return;
      activity.mode = mode;
      for (const listener of Array.from(activity.listeners))
        listener.accept({ isInPictureInPictureMode: () => mode });
    },
    enterPictureInPictureMode(params) {
      activity.params = params;
      activity.change(true);
      return true;
    },
    // Bringing the task to the front is how the mode is left.
    startActivity(intent) {
      activity.started.push(intent);
      activity.change(false);
    },
    addOnPictureInPictureModeChangedListener(listener) {
      activity.listeners.add(listener);
    },
    removeOnPictureInPictureModeChangedListener(listener) {
      activity.listeners.delete(listener);
    },
  };
  Application.android.pictureInPicture = pip;
  Application.android.foregroundActivity = activity;
  globalThis.android = {
    os: { Build: { VERSION: { SDK_INT: sdk } } },
    net: { Uri: { parse: (value) => value } },
    app: {
      PictureInPictureParams: {
        Builder: class {
          params = {};
          setAspectRatio(ratio) {
            this.params.aspectRatio = ratio;
            return this;
          }
          setSourceRectHint(rect) {
            this.params.sourceRectHint = rect;
            return this;
          }
          setAutoEnterEnabled(enabled) {
            this.params.autoEnter = enabled;
            return this;
          }
          build() {
            return this.params;
          }
        },
      },
    },
    util: {
      Rational: class {
        constructor(numerator, denominator) {
          this.value = numerator / denominator;
        }
      },
    },
    graphics: { Rect: class {} },
    content: {
      Intent: class {
        addFlags(flags) {
          this.flags = flags;
        }
      },
    },
  };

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
      this.metadata = item.metadata;
      this.mediaItem = item;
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
    getVideoSize() {
      return this.state === 1
        ? { width: 0, height: 0 }
        : { width: 160, height: 90 };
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
        group(VIDEO, [
          { width: 320, height: 180, averageBitrate: 350000 },
          { width: 640, height: 360, averageBitrate: 800000 },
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
        clearOverridesOfType(type) {
          if (type === VIDEO) change[type] = 0;
          return builder;
        },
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
        drm: {
          FrameworkMediaDrm: {
            isCryptoSchemeSupported: (uuid) => drm.includes(uuid),
          },
        },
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
        C: {
          WIDEVINE_UUID: 'widevine',
          PLAYREADY_UUID: 'playready',
          CLEARKEY_UUID: 'clearkey',
        },
        Player: {
          Listener: function (callbacks) {
            return callbacks;
          },
        },
        MediaItem: {
          fromUri: (uri) => ({ uri }),
          DrmConfiguration: {
            Builder: class {
              constructor(scheme) {
                this.config = { scheme };
              }
              setLicenseUri(uri) {
                this.config.licenseUri = uri;
                return this;
              }
              setForceDefaultLicenseUri(enabled) {
                this.config.forceDefaultLicenseUri = enabled;
                return this;
              }
              setLicenseRequestHeaders(headers) {
                this.config.headers = Object.fromEntries(headers);
                return this;
              }
              build() {
                return this.config;
              }
            },
          },
          Builder: class {
            setUri(uri) {
              this.uri = uri;
              return this;
            }
            setMediaMetadata(metadata) {
              this.metadata = metadata;
              return this;
            }
            setMimeType(type) {
              this.type = type;
              return this;
            }
            setDrmConfiguration(drm) {
              this.drm = drm;
              return this;
            }
            build() {
              return {
                uri: this.uri,
                metadata: this.metadata,
                type: this.type,
                drm: this.drm,
              };
            }
          },
        },
        MediaMetadata: {
          Builder: class {
            metadata = {};
            setTitle(value) {
              this.metadata.title = value;
              return this;
            }
            setArtist(value) {
              this.metadata.artist = value;
              return this;
            }
            setAlbumTitle(value) {
              this.metadata.album = value;
              return this;
            }
            setArtworkUri(value) {
              this.metadata.artwork = value;
              return this;
            }
            build() {
              return this.metadata;
            }
          },
        },
        TrackSelectionOverride: class {
          constructor(group, index) {
            this.group = group;
            this.index = index;
          }
        },
      },
    },
  };

  globalThis.androidx.core = {
    util: {
      Consumer: function (callbacks) {
        return callbacks;
      },
    },
  };

  return {
    players,
    activity,
    playback,
    lifecycle(eventName) {
      Application.android.notify({ eventName, activity });
    },
    /** The engine of the source loaded last. */
    get current() {
      return players.findLast((player) => !player.released);
    },
  };
}
