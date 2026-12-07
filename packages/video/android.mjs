import { Application, View } from '@nativescript/core';
import { adaptPlayer } from './adapt.mjs';
import { PlayerError } from './contract.mjs';
import { NativePlayer, PlayerOperationError } from './native.mjs';
import { pendingAndroidDriver } from './android-driver.mjs';

const AUDIO = 1;
const VIDEO = 2;
const TEXT = 3;
const MIME = { hls: 'application/x-mpegURL', dash: 'application/dash+xml' };

function drmSchemes() {
  const common = androidx.media3.common.C;
  return {
    widevine: common.WIDEVINE_UUID,
    playready: common.PLAYREADY_UUID,
    clearkey: common.CLEARKEY_UUID,
  };
}

function mediaItem(url, { metadata, drm, deliveryFormat }) {
  const { MediaItem, MediaMetadata } = androidx.media3.common;
  const mimeType = MIME[deliveryFormat];
  if (!metadata && !drm && !mimeType) return MediaItem.fromUri(url);
  const item = new MediaItem.Builder().setUri(url);
  if (mimeType) item.setMimeType(mimeType);
  if (metadata) {
    const details = new MediaMetadata.Builder().setTitle(metadata.title);
    if (metadata.artist !== undefined) details.setArtist(metadata.artist);
    if (metadata.album !== undefined) details.setAlbumTitle(metadata.album);
    const artwork = metadata.artwork?.[0]?.src;
    if (artwork) details.setArtworkUri(android.net.Uri.parse(artwork));
    item.setMediaMetadata(details.build());
  }
  if (drm) {
    const config = new MediaItem.DrmConfiguration.Builder(
      drmSchemes()[drm.system],
    )
      .setLicenseUri(drm.license.licenseUrl)
      .setForceDefaultLicenseUri(true);
    const headers = Object.entries(drm.license.headers ?? {});
    if (headers.length) {
      const map = new java.util.HashMap();
      for (const [name, value] of headers) map.put(name, value);
      config.setLicenseRequestHeaders(map);
    }
    item.setDrmConfiguration(config.build());
  }
  return item.build();
}

function bindEngine(
  root,
  bounds,
  context,
  player,
  emit,
  preparedView,
  playback,
  request,
) {
  class Surface extends View {
    createNativeView() {
      if (preparedView) {
        const initial = preparedView;
        preparedView = undefined;
        return initial;
      }
      const layout = context
        .getResources()
        .getIdentifier(
          'solid_multiplatform_video_player',
          'layout',
          context.getPackageName(),
        );
      // Hosts which bundle the JS adapter without its Android resources can
      // still provide Media3 themselves.
      return layout
        ? android.view.LayoutInflater.from(context).inflate(layout, null)
        : new androidx.media3.ui.PlayerView(context);
    }
  }
  const view = new Surface();
  // The player sits behind the Solid canvas. It must never take input focus
  // from the scene when it stays resident across previews.
  view.android?.setFocusable?.(false);
  view.android?.setClickable?.(false);
  let disposed = false;
  if (bounds) {
    view.horizontalAlignment = 'left';
    view.verticalAlignment = 'top';
    Object.assign(view, {
      marginLeft: bounds.x,
      marginTop: bounds.y,
      width: bounds.width,
      height: bounds.height,
    });
  }
  const loaded = () => {
    if (disposed) return;
    view.android.setUseController(false);
    view.android.setPlayer(player);
  };
  let ready,
    failed,
    timer,
    volume = 1,
    muted = false;
  const time = () =>
    emit({
      time: {
        positionSeconds: Math.max(0, player.getCurrentPosition() / 1000),
        durationSeconds:
          player.getDuration() > 0 ? player.getDuration() / 1000 : null,
        seekable: player.isCurrentMediaItemSeekable(),
      },
    });
  let trackMap = new Map();
  let selectedQualityId;
  const tracks = () => {
    const groups = player.getCurrentTracks().getGroups();
    const snapshot = {
      audio: [],
      text: [],
      selectedAudioId: null,
      selectedTextId: null,
    };
    const qualities = [];
    trackMap = new Map();
    for (let g = 0; g < groups.size(); g++) {
      const group = groups.get(g),
        type = group.getType();
      if (type !== AUDIO && type !== VIDEO && type !== TEXT) continue;
      for (let i = 0; i < group.length; i++) {
        const f = group.getTrackFormat(i),
          kind = type === AUDIO ? 'audio' : type === TEXT ? 'text' : 'video',
          id = kind + ':' + g + ':' + i;
        const available = group.isTrackSupported(i);
        trackMap.set(id, { group, i, type, available });
        if (kind === 'video') {
          if (available && f.width > 0 && f.height > 0)
            qualities.push({
              id,
              label: f.label ?? f.height + 'p',
              width: f.width,
              height: f.height,
              bitrate: Math.max(0, f.averageBitrate ?? 0, f.peakBitrate ?? 0),
            });
          continue;
        }
        snapshot[kind].push({
          id,
          label: f.label ?? f.language ?? kind,
          language: f.language ?? undefined,
          available,
        });
        if (group.isTrackSelected(i))
          snapshot[type === AUDIO ? 'selectedAudioId' : 'selectedTextId'] = id;
      }
    }
    if (!qualities.some((quality) => quality.id === selectedQualityId))
      selectedQualityId = undefined;
    emit({ tracks: snapshot, qualities, selectedQualityId });
  };
  const select = (type, id) => {
    const builder = player
      .getTrackSelectionParameters()
      .buildUpon()
      .clearOverridesOfType(type);
    if (id === null) builder.setTrackTypeDisabled(type, type !== VIDEO);
    else {
      const found = trackMap.get(id);
      if (!found?.available || found.type !== type)
        throw new PlayerOperationError(
          'unsupported-operation',
          'Unavailable track',
        );
      builder
        .setTrackTypeDisabled(type, false)
        .setOverrideForType(
          new androidx.media3.common.TrackSelectionOverride(
            found.group.getMediaTrackGroup(),
            found.i,
          ),
        );
    }
    player.setTrackSelectionParameters(builder.build());
  };
  // Media3 has no position event: the position is read once a second, and
  // only while it moves. A paused or ended player holds no timer.
  const poll = (on) => {
    clearInterval(timer);
    timer = on ? setInterval(time, 1000) : undefined;
  };
  const listener = new androidx.media3.common.Player.Listener({
    onTracksChanged: tracks,
    // A seek: the one way the position changes without playing.
    onPositionDiscontinuity: time,
    onPlaybackStateChanged(state) {
      if (state === 3) {
        time();
        ready?.();
      } else if (state === 4) emit({ state: 'ended' });
      // Media3 buffers after every seek, paused or not. Only a player that
      // is meant to be playing is `buffering`; a paused one stays paused.
      else if (state === 2 && player.getPlayWhenReady())
        emit({ state: 'buffering' });
    },
    onIsPlayingChanged(playing) {
      poll(playing);
      if (playing) emit({ state: 'playing' });
      else {
        // Where it stopped, which the last tick may not have seen.
        time();
        if (player.getPlaybackState() === 3) emit({ state: 'paused' });
      }
    },
    onPlayerError() {
      const e = new PlayerOperationError(
        'prepare-failed',
        'Media3 playback failed',
      );
      emit({ state: 'error', error: e.toFailure() });
      failed?.(e);
    },
  });
  return {
    prepare(url) {
      return new Promise((resolve, reject) => {
        ready = resolve;
        failed = reject;
        root.insertChild(view, 0);
        if (disposed) return;
        if (view.android) loaded();
        else view.once('loaded', loaded);
        player.addListener(listener);
        player.setMediaItem(mediaItem(url, request));
        playback?.attach(player);
        if (!disposed) player.prepare();
      });
    },
    selectAudioTrack: (id) => select(AUDIO, id),
    selectTextTrack: (id) => select(TEXT, id),
    selectQuality(id) {
      const quality = id === 'auto' ? null : id;
      select(VIDEO, quality);
      selectedQualityId = quality ?? undefined;
      emit({ selectedQualityId });
    },
    play() {
      if (playback && !playback.canPlay())
        throw new PlayerError('not-allowed', 'Background playback is disabled');
      player.play();
    },
    pause: () => player.pause(),
    seek(s) {
      player.seekTo(Math.round(s * 1000));
      // Media3 answers with the target at once, but reports the seek in a
      // callback that can come after the caller has moved on.
      time();
    },
    setRate: (rate) => player.setPlaybackSpeed(rate),
    setPictureMode(mode) {
      view.android.setResizeMode(mode === 'fill' ? 4 : 0);
    },
    setVolume(v) {
      volume = v;
      player.setVolume(muted ? 0 : v);
    },
    setMuted(v) {
      muted = v;
      player.setVolume(v ? 0 : volume);
    },
    counters() {
      const counter = player.getVideoDecoderCounters?.();
      if (!counter) return {};
      counter.ensureUpdated();
      return {
        rendered: counter.renderedOutputBufferCount,
        dropped: counter.droppedBufferCount,
        skipped: counter.skippedOutputBufferCount,
      };
    },
    // A preview that is opened repeatedly can keep one engine and PlayerView
    // alive and simply detach it between sessions. This avoids inflating a
    // new PlayerView (and its first attach traversal) inside a key frame.
    detach() {
      if (view.parent === root) root.removeChild(view);
    },
    attach() {
      if (view.parent !== root) root.insertChild(view, 0);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      clearInterval(timer);
      failed?.(
        new PlayerOperationError('invalid-state', 'Playback interrupted'),
      );
      failed = ready = undefined;
      playback?.detach(player);
      player.removeListener(listener);
      view.off('loaded', loaded);
      // Detach and stop pulling frames first. Media3's release() blocks on its
      // playback thread; running it inside an input frame stalls the compositor
      // for 60-115 ms. Keep main-looper ownership but defer the blocking part
      // until the current frame has been presented.
      if (view.parent === root) root.removeChild(view);
      const engine = player;
      const nativeView = view.android;
      // setPlayer(null) also detaches the surface and can block while the
      // player is playing. Move it out of the input frame together with the
      // blocking release.
      setTimeout(() => {
        nativeView?.setPlayer(null);
        engine.release();
      }, 0);
    },
  };
}

export function createAndroidPlayer(
  root,
  { target = 'android', bounds, playback } = {},
) {
  // Kept across sources: each source has an ExoPlayer of its own.
  let rate = 1;
  // The ExoPlayer of the source that is loaded.
  let media3;
  const player = new NativePlayer(
    target,
    'media3',
    (request, emit) => {
      const context = Application.android.context;
      const bind = (engine, view) => {
        if (rate !== 1) engine.setPlaybackSpeed(rate);
        media3 = engine;
        return bindEngine(
          root,
          bounds,
          context,
          engine,
          emit,
          view,
          playback,
          request,
        );
      };
      const factory =
        globalThis.dev?.solidmultiplatform?.video?.AndroidPlayerFactory;
      if (factory) {
        return pendingAndroidDriver(
          (ready, failed) =>
            factory.create(context, new factory.Callback({ ready, failed })),
          bind,
        );
      }
      const player = new androidx.media3.exoplayer.ExoPlayer.Builder(
        context,
      ).build();
      try {
        return bind(player);
      } catch (error) {
        player.release();
        throw error;
      }
    },
    {
      canSetVolume: true,
      canSelectTextTrack: true,
      canDisableTextTrack: true,
      canSelectAudioTrack: true,
    },
  );
  player.selectQuality = (id) => player.perform('selectQuality', id);
  /** Playback speed, for the loaded source and every later one. */
  player.setRate = async (value) => {
    rate = value;
    try {
      await player.perform('setRate', value);
    } catch (error) {
      // No source is loaded: the next one starts at this rate.
      if (!['invalid-state', 'unsupported-operation'].includes(error.code))
        throw error;
    }
  };
  /** The loaded video's size in pixels; undefined before it is known. */
  player.videoSize = () => {
    const size = media3?.getVideoSize();
    return size && size.width > 0 && size.height > 0
      ? { width: size.width, height: size.height }
      : undefined;
  };
  return player;
}

function backgroundPlayback(app) {
  const service = globalThis.dev?.solidmultiplatform?.video?.PlaybackService;
  const available = !!service?.isDeclared(app.context);
  let enabled = false;
  let stopped = false;
  let current;
  const mainActivity = () => app.startActivity ?? app.foregroundActivity;
  const onStarted = ({ activity }) => {
    if (activity === mainActivity()) stopped = false;
  };
  const onStopped = ({ activity }) => {
    if (activity !== mainActivity() || activity.isInPictureInPictureMode?.())
      return;
    stopped = true;
    if (!enabled) current?.pause();
  };
  app.on('activityStarted', onStarted);
  app.on('activityStopped', onStopped);
  const share = (engine) => {
    try {
      service.attach(app.context, engine);
    } catch (cause) {
      throw new PlayerError(
        'not-allowed',
        'Could not start background playback',
        cause,
      );
    }
  };
  return {
    available,
    attach(engine) {
      current = engine;
      if (enabled) share(engine);
    },
    detach(engine) {
      if (current !== engine) return;
      if (enabled) service.detach(engine);
      current = undefined;
    },
    canPlay: () => enabled || !stopped,
    set(value) {
      if (enabled === value) return;
      if (current) {
        if (value) share(current);
        else {
          if (stopped) current.pause();
          service.detach(current);
        }
      }
      enabled = value;
    },
    dispose() {
      app.off('activityStarted', onStarted);
      app.off('activityStopped', onStopped);
    },
  };
}

// ActivityInfo.FLAG_SUPPORTS_PICTURE_IN_PICTURE, which is hidden.
const SUPPORTS_PICTURE_IN_PICTURE = 0x400000;
// Intent.FLAG_ACTIVITY_REORDER_TO_FRONT | FLAG_ACTIVITY_SINGLE_TOP
const TO_FRONT = 0x00020000 | 0x20000000;
// The narrowest and the widest window the system accepts.
const WIDEST = 2.39;

/**
 * Picture-in-picture for one player, when the device has it and the app's
 * activity declares it (`android:supportsPictureInPicture`, which the CLI
 * writes for `video.pictureInPicture` in the app's config). Otherwise
 * nothing: the player reports the capability as absent.
 *
 * The system shrinks the whole activity. So that the small window shows the
 * video and nothing else, the host's surface takes the window over while
 * the mode lasts (`surface.fullWindow`). The host pauses the scene by itself:
 * the activity is paused in picture-in-picture.
 */
function pictureInPicture(engine, surface) {
  const app = Application.android;
  const activity = () => app.foregroundActivity ?? app.startActivity;
  const sdk = android.os.Build.VERSION.SDK_INT;
  const start = activity();
  if (
    sdk < 26 ||
    !start ||
    !app.context
      .getPackageManager()
      .hasSystemFeature('android.software.picture_in_picture') ||
    !(
      start.getPackageManager().getActivityInfo(start.getComponentName(), 0)
        .flags & SUPPORTS_PICTURE_IN_PICTURE
    )
  )
    return {};

  let auto = false;
  let playing = false;
  const params = () => {
    const builder = new android.app.PictureInPictureParams.Builder();
    const size = engine.videoSize();
    if (size) {
      const ratio = Math.max(
        1 / WIDEST,
        Math.min(WIDEST, size.width / size.height),
      );
      builder.setAspectRatio(
        new android.util.Rational(Math.round(ratio * 1000), 1000),
      );
    }
    // Where the video is now: the system animates the window from there.
    const view = surface.container.android;
    const rect = new android.graphics.Rect();
    if (view?.getGlobalVisibleRect(rect)) builder.setSourceRectHint(rect);
    // Entering by itself is for a video that is playing: a paused one stays
    // behind when the app is left.
    if (sdk >= 31) builder.setAutoEnterEnabled(auto && playing);
    return builder.build();
  };
  const refresh = () => activity().setPictureInPictureParams(params());

  const features = {
    pip: {
      enter() {
        let entered = false;
        try {
          entered = activity().enterPictureInPictureMode(params());
        } catch {
          // The activity is not in a state to enter (not resumed).
        }
        if (!entered)
          throw new PlayerError(
            'not-allowed',
            'The system did not enter picture-in-picture',
          );
      },
      // There is no call that leaves the mode: the task is brought back to
      // the front, which is what the window's own expand button does.
      exit() {
        const current = activity();
        if (!current.isInPictureInPictureMode()) return;
        const intent = new android.content.Intent(current, current.getClass());
        intent.addFlags(TO_FRONT);
        current.startActivity(intent);
      },
      subscribe(listener) {
        const current = activity();
        const consumer = new androidx.core.util.Consumer({
          accept(info) {
            const active = info.isInPictureInPictureMode();
            surface.fullWindow?.(active);
            listener(active);
          },
        });
        current.addOnPictureInPictureModeChangedListener(consumer);
        // While auto-enter is wanted, the params follow play and pause.
        const unsubscribe = engine.subscribe((snapshot) => {
          const now = snapshot.state === 'playing';
          if (now === playing) return;
          playing = now;
          if (auto) refresh();
        });
        return () => {
          unsubscribe();
          current.removeOnPictureInPictureModeChangedListener(consumer);
          if (auto && sdk >= 31) {
            auto = false;
            refresh();
          }
        };
      },
    },
  };
  // Before Android 12 an app enters from `onUserLeaveHint` itself; not done.
  if (sdk >= 31)
    features.autoPip = {
      set(enabled) {
        auto = enabled;
        refresh();
      },
    };
  return features;
}

/**
 * The Media3 engine as the `videoPlayer` service: its PlayerView fills the
 * host's surface, under the scene.
 */
export const androidVideo = {
  create(surface) {
    const playback = backgroundPlayback(Application.android);
    const engine = createAndroidPlayer(surface.container, { playback });
    const dispose = engine.dispose.bind(engine);
    engine.dispose = () => {
      playback.dispose();
      return dispose();
    };
    const drm = Object.entries(drmSchemes())
      .filter(([, uuid]) =>
        androidx.media3.exoplayer.drm.FrameworkMediaDrm.isCryptoSchemeSupported(
          uuid,
        ),
      )
      .map(([system]) => system);
    return adaptPlayer(engine, {
      drm,
      rate: { set: (rate) => engine.setRate(rate) },
      ...(playback.available && {
        backgroundAudio: { set: playback.set },
        systemControls: true,
      }),
      ...pictureInPicture(engine, surface),
    });
  },
};
