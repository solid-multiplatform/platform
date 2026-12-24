import { getRenderer } from '@solid-multiplatform/platform';
import { adaptPlayer } from './adapt.mjs';
import { NativePlayer, PlayerOperationError } from './native.mjs';

const unavailable = () =>
  new PlayerOperationError(
    'engine-unavailable',
    'Embedded libmpv is unavailable',
  );

function mediaPath(source, appDir) {
  if (
    /^(https?|file):\/\//i.test(source) ||
    /^(?:[a-z]:[\\/]|[\\/])/i.test(source)
  )
    return source;
  if (/^[a-z][a-z0-9+.-]*:/i.test(source)) {
    throw new PlayerOperationError(
      'unsupported-format',
      'Unsupported desktop media URL scheme',
    );
  }
  return `${appDir}/${source}`;
}

// The desktop's scene and video share the window's drawing surface. Publish
// textures rather than cutting a hole for an operating-system video view.
function makeSurface() {
  const listeners = new Set();
  let dimensions;
  let render;
  let hasFrame = false;
  let released = false;
  const publish = (texture) => {
    for (const listener of listeners) listener(texture);
  };
  const redraw = () => {
    if (released || !hasFrame || !render || !dimensions) return;
    const { width, height } = dimensions;
    const pixels = render(width, height);
    const texture = getRenderer().createTexture('ImageTexture', {
      src: { width, height, data: new Uint8ClampedArray(pixels) },
      premultiplyAlpha: false,
    });
    publish(texture);
  };
  const target = {
    bind(draw) {
      render = draw;
      hasFrame = false;
      publish(undefined);
    },
    nextFrame() {
      hasFrame = true;
      redraw();
    },
  };
  return {
    container: target,
    place(box) {
      if (!(box.width > 0 && box.height > 0)) return;
      // Keep the preview's CPU raster size bounded, preserving its aspect.
      const scale = Math.min(1, 1280 / box.width, 720 / box.height);
      const width = Math.max(1, Math.round(box.width * scale));
      const height = Math.max(1, Math.round(box.height * scale));
      if (width === dimensions?.width && height === dimensions?.height) return;
      dimensions = { width, height };
      redraw();
    },
    subscribeTexture(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    release() {
      released = true;
      render = undefined;
      listeners.clear();
    },
  };
}

function mpvDriver(mpv, appDir, target, emit, currentRate) {
  let open;
  let loaded = false;
  let disposed = false;
  let position = 0;
  let duration = null;
  let seekable = false;
  let paused = true;
  let buffering = false;
  let ticket = 0;
  const pending = new Map();
  const time = () =>
    emit({
      time: { positionSeconds: position, durationSeconds: duration, seekable },
    });
  const state = () => {
    if (loaded)
      emit({ state: paused ? 'paused' : buffering ? 'buffering' : 'playing' });
  };
  const failed = () =>
    new PlayerOperationError(
      'prepare-failed',
      'Embedded libmpv could not play this source',
    );
  const failPlayback = () => {
    const error = failed();
    loaded = false;
    open?.reject(error);
    open = undefined;
    for (const request of pending.values()) request.reject(error);
    pending.clear();
    emit({ state: 'error', error: error.toFailure() });
  };
  function receive(events) {
    for (const event of events) {
      if (disposed) return;
      switch (event.kind) {
        case 'loaded':
          loaded = true;
          open?.resolve();
          open = undefined;
          break;
        case 'reply': {
          const request = pending.get(event.ticket);
          pending.delete(event.ticket);
          if (event.error < 0)
            request?.reject(
              new PlayerOperationError(
                'unsupported-operation',
                'libmpv rejected the playback command',
              ),
            );
          else request?.resolve();
          break;
        }
        case 'property':
          switch (event.name) {
            case 'time-pos':
              if (typeof event.value === 'number') position = event.value;
              time();
              break;
            case 'duration':
              duration = event.value > 0 ? event.value : null;
              time();
              break;
            case 'seekable':
              seekable = event.value === true;
              time();
              break;
            case 'pause':
              paused = event.value !== false;
              state();
              break;
            case 'paused-for-cache':
              buffering = event.value === true;
              state();
              break;
          }
          break;
        case 'frame':
          target.nextFrame();
          break;
        case 'end':
          if (event.error < 0) failPlayback();
          else if (event.reason === 0) {
            loaded = false;
            emit({ state: 'ended' });
          }
          break;
        case 'failure':
          failPlayback();
          break;
      }
    }
  }

  let id;
  try {
    id = mpv.create(receive);
  } catch {
    throw unavailable();
  }
  target.bind((w, h) => mpv.frame(id, w, h));

  function send(args) {
    if (disposed) return Promise.reject(unavailable());
    return new Promise((resolve, reject) => {
      const serial = ++ticket;
      pending.set(serial, { resolve, reject });
      try {
        mpv.command(id, serial, args);
      } catch {
        pending.delete(serial);
        reject(unavailable());
      }
    });
  }

  return {
    async prepare(source) {
      const url = mediaPath(source, appDir);
      const rate = currentRate();
      if (rate !== 1) await send(['set', 'speed', String(rate)]);
      return new Promise((resolve, reject) => {
        open = { resolve, reject };
        send(['loadfile', url, 'replace']).catch((error) => {
          open = undefined;
          reject(error);
        });
      });
    },
    play: () => send(['set', 'pause', 'no']),
    pause: () => send(['set', 'pause', 'yes']),
    seek: (seconds) => send(['seek', String(seconds), 'absolute+exact']),
    rate: (rate) => send(['set', 'speed', String(rate)]),
    setVolume: (volume) => send(['set', 'volume', String(volume * 100)]),
    setMuted: (muted) => send(['set', 'mute', muted ? 'yes' : 'no']),
    dispose() {
      if (disposed) return;
      disposed = true;
      const error = unavailable();
      open?.reject(error);
      open = undefined;
      for (const request of pending.values()) request.reject(error);
      pending.clear();
      target.bind(undefined);
      mpv.dispose(id);
    },
  };
}

/** Install the embedded libmpv engine and its texture surface on desktop. */
export function desktopVideo(runtime = globalThis.__solid) {
  if (!runtime?.mpv?.available()) return {};
  const { mpv, appDir } = runtime;
  return {
    videoSurface: { create: makeSurface },
    videoPlayer: {
      create(surface) {
        let rate = 1;
        const engine = new NativePlayer(
          'desktop',
          'libmpv',
          (_request, emit) =>
            mpvDriver(mpv, appDir, surface.container, emit, () => rate),
          { canSetVolume: true },
        );
        return adaptPlayer(engine, {
          rate: {
            async set(value) {
              if (!(value > 0) || !Number.isFinite(value))
                throw new PlayerOperationError(
                  'unsupported-operation',
                  'Playback rate must be positive and finite',
                );
              try {
                await engine.perform('rate', value);
              } catch (error) {
                // A rate chosen before load applies when the driver opens.
                if (error.code !== 'invalid-state') throw error;
              }
              rate = value;
            },
          },
        });
      },
    },
  };
}
