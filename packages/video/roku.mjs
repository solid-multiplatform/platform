/**
 * The Roku engine: a driver of `player.mjs` over the host's video bridge.
 *
 * The Roku host owns one SceneGraph `Video` node, a layer of the scene below
 * the app's tree, and runs it from BrightScript
 * (`hosts/roku/components/SolidVideo.brs`). This driver talks to it through
 * two string fields of the SolidApp anchor:
 *
 * - commands out: the commands of one turn of the event loop are written
 *   once, as one JSON array, each with a number that only grows (`seq`). The
 *   render thread runs every command of every write, in order.
 * - events back: each handler of the host writes one JSON array of events.
 *
 * A source is known by the `seq` of its `open`. Every other command names the
 * source it is for, and every event the source it is about, so a later
 * source, or another player on the same bridge, never takes a command or an
 * event that is not its own.
 *
 * Everything about a source travels in its `open`: the stream format, the
 * request headers, DRM, live, the start position, and whether it opens
 * playing or paused. A paused open is unseen and unheard until the host says
 * it is ready, paused where it starts.
 *
 * The player has what the firmware has: mute but no volume, no rate (the
 * Video node has no speed), no quality choice, no picture-in-picture. A live
 * source reports no window and no live edge yet, so it cannot seek. Nothing
 * here holds a timer: the host reports the position once a second while the
 * node plays.
 */
import { PlayerError } from './contract.mjs';
import { bindMediaSession } from './media-session.mjs';
import { createPlayer } from './player.mjs';

// The commands of one turn of the event loop, per bridge: one field write.
// The numbers are the runtime's, not a bridge's: the host knows a source by
// its open's number, and two wrappers of one bridge (a traced one, a
// surface's) must never give two sources the same.
const queues = new WeakMap();
let seq = 0;
function commands(bridge) {
  let send = queues.get(bridge);
  if (send) return send;
  let pending = null;
  send = (command) => {
    if (!pending) {
      pending = [];
      queueMicrotask(() => {
        const batch = pending;
        pending = null;
        bridge.send(JSON.stringify(batch));
      });
    }
    pending.push({ ...command, seq: ++seq });
    return seq;
  };
  queues.set(bridge, send);
  return send;
}

// A file's `streamFormat` (the SDK's StreamFormat), by its type, else by
// its extension. The firmware plays no other file.
const FILE_TYPES = {
  'video/mp4': 'mp4',
  'video/quicktime': 'mp4',
  'video/x-m4v': 'mp4',
  'audio/mp4': 'mp4',
  'audio/x-m4a': 'mp4',
  'video/x-matroska': 'mkv',
  'audio/x-matroska': 'mka',
  'audio/mpeg': 'mp3',
  'application/vnd.ms-sstr+xml': 'ism',
};
const FILE_EXTENSIONS = {
  mp4: 'mp4',
  m4v: 'mp4',
  mov: 'mp4',
  m4a: 'mp4',
  mkv: 'mkv',
  mka: 'mka',
  mp3: 'mp3',
  ism: 'ism',
  isml: 'ism',
};

function streamFormat({ src, format, mime }) {
  if (format !== 'progressive') return format;
  const type = mime?.split(';')[0].trim();
  if (type && (type in FILE_TYPES || /^(video|audio)\//.test(type))) {
    if (FILE_TYPES[type]) return FILE_TYPES[type];
    throw new PlayerError('unsupported-format', 'Roku does not play ' + type);
  }
  const path = String(src).split(/[?#]/)[0].toLowerCase();
  const extension = /\.([a-z0-9]+)$/.exec(path)?.[1];
  if (FILE_EXTENSIONS[extension]) return FILE_EXTENSIONS[extension];
  throw new PlayerError(
    'unsupported-format',
    extension
      ? `Roku does not play .${extension} files`
      : 'The source names no format: give its type',
  );
}

/**
 * The firmware sends one set of headers with every request of a source, the
 * licence's included: `name:value` strings. The licence's headers win.
 */
function httpHeaders({ headers, drm }) {
  const all = { ...headers, ...drm?.license.headers };
  const list = Object.keys(all).map((name) => name + ':' + all[name]);
  return list.length ? list : undefined;
}

function openCommand(request, muted) {
  const drm = request.drm;
  return {
    op: 'open',
    url: request.src,
    streamFormat: streamFormat(request),
    httpHeaders: httpHeaders(request),
    // The key system names are the contract's, in the firmware's spelling.
    drmParams: drm
      ? { keySystem: drm.system, licenseServerURL: drm.license.licenseUrl }
      : undefined,
    live: request.live,
    // A live stream starts at its live edge.
    startAt: request.live ? 0 : request.startAt,
    paused: !request.play,
    mute: muted,
  };
}

// The Video node's `errorCode`.
const HTTP = -1;
const TIMEOUT = -2;
const MEDIA = -5;
const DRM = -6;

/**
 * The HTTP status of a failed request: the firmware gives it only in the
 * debug message of its `http` category. Roku OS 16.1 writes
 * `HTTP response code said error response code:(404):404:…`; a status
 * after "HTTP" or "status" is read too, a URL's port (`:443`) is not.
 */
const HTTP_STATUS = [
  /response code:\(([1-5]\d\d)\)/i,
  /\b(?:http|status)\b[^\d:/]{0,16}([1-5]\d\d)\b/i,
];
function httpStatus(info) {
  if (info.category !== 'http') return undefined;
  const message = String(info.dbgmsg ?? '');
  for (const pattern of HTTP_STATUS) {
    const found = pattern.exec(message);
    if (found) return Number(found[1]);
  }
  return undefined;
}

/** The host's error event (`errorCode`, `errorMsg`, `errorInfo`) as the contract's. */
function failure(event) {
  const info = {};
  for (const key in event.info ?? {}) info[key.toLowerCase()] = event.info[key];
  const code = Number(event.code);
  const status = httpStatus(info);
  const kind =
    code === DRM || Number(info.drmerrcode)
      ? 'drm'
      : status === 401 || status === 403
        ? 'unauthorized'
        : status === 404 || status === 410
          ? 'not-found'
          : code === HTTP || code === TIMEOUT
            ? 'network'
            : code === MEDIA
              ? 'unsupported-format'
              : 'load-failed';
  const message =
    [event.message, info.dbgmsg].filter(Boolean).join(': ') ||
    'Roku error ' + code;
  return new PlayerError(
    kind,
    message,
    { errorCode: code, errorInfo: event.info ?? null },
    status,
  );
}

function tracks(list) {
  return Array.isArray(list)
    ? list.map(({ id, label, language }) =>
        language ? { id, label, language } : { id, label },
      )
    : [];
}

/** The key systems the firmware has, by the host's answers: Widevine and PlayReady unless it said no. */
function keySystems(features) {
  return ['widevine', 'playready'].filter((name) => features?.[name] ?? true);
}

function rokuDriver(bridge) {
  const send = commands(bridge);
  let muted = false;
  // The source in place: its id, its report, and what the driver knows of it.
  let source = null;

  const time = (own) =>
    own.live
      ? { duration: null, seekableRange: null, live: true, liveEdge: null }
      : {
          duration: own.duration,
          seekableRange:
            own.duration === null ? null : { start: 0, end: own.duration },
          live: false,
        };
  const state = (own, event) => {
    switch (event.state) {
      case 'playing':
        own.playing = true;
        return 'playing';
      case 'paused':
        own.playing = false;
        return 'paused';
      // After a paused seek the node waits for data too: it stays paused.
      case 'buffering':
        return own.playing ? 'buffering' : undefined;
      case 'finished':
        own.playing = false;
        return 'ended';
    }
  };
  const position = (event) =>
    Number.isFinite(event.position) ? { position: event.position } : {};

  const receive = (event) => {
    const own = source;
    if (!own || !event || event.source !== own.id) return;
    switch (event.type) {
      case 'ready': {
        own.ready = true;
        own.playing = event.state === 'playing';
        if (event.duration > 0) own.duration = event.duration;
        own.report({
          state: own.playing ? 'playing' : 'paused',
          ...position(event),
          ...time(own),
          ...own.tracks,
        });
        return own.settle();
      }
      case 'state': {
        if (!own.ready) return;
        const next = state(own, event);
        if (next === 'ended')
          own.report({
            state: next,
            position: own.duration ?? event.position,
          });
        else if (next) own.report({ state: next, ...position(event) });
        return;
      }
      case 'position':
        if (own.ready) own.report(position(event));
        return;
      case 'duration':
        if (!(event.duration > 0) || event.duration === own.duration) return;
        own.duration = event.duration;
        if (own.ready) own.report(time(own));
        return;
      case 'tracks':
        own.tracks = {
          audioTracks: tracks(event.audio),
          textTracks: tracks(event.text),
          audioTrack: event.audiotrack || null,
          textTrack: event.texttrack || null,
        };
        return own.report(own.tracks);
      case 'error': {
        const error = failure(event);
        if (!own.ready) return own.fail(error);
        return own.report({
          state: 'error',
          error: {
            code: error.code,
            message: error.message,
            ...(error.status && { status: error.status }),
          },
        });
      }
    }
  };
  const unsubscribe = bridge.subscribe((events) => {
    for (const event of Array.isArray(events) ? events : [events])
      receive(event);
  });
  // A command for the source in place; none without one.
  const command = (op, fields) => {
    if (source) send({ op, source: source.id, ...fields });
  };
  const release = () => {
    command('stop');
    source = null;
  };

  return {
    capabilities: {
      engine: 'scenegraph',
      mute: true,
      audioTracks: true,
      textTracks: true,
      headers: true,
      drm: keySystems(bridge.features?.()),
    },
    load(request, signal, report) {
      let open;
      try {
        open = openCommand(request, muted);
      } catch (error) {
        release();
        throw error;
      }
      return new Promise((resolve, reject) => {
        const own = {
          id: send(open),
          report,
          live: request.live,
          duration: null,
          playing: request.play,
          ready: false,
          tracks: {},
          settle() {
            signal.removeEventListener('abort', abandon);
            resolve();
          },
          // The source stays in place until a load, stop or dispose
          // releases it.
          fail(error) {
            signal.removeEventListener('abort', abandon);
            reject(error);
          },
        };
        function abandon() {
          own.fail(
            new PlayerError(
              'aborted',
              'A later load, stop or dispose took its place',
            ),
          );
        }
        source = own;
        signal.addEventListener('abort', abandon);
      });
    },
    play() {
      if (source) source.playing = true;
      command('play');
    },
    pause() {
      if (source) source.playing = false;
      command('pause');
    },
    seek(seconds) {
      command('seek', { seconds });
      // The node reports where it is once it gets there.
      source?.report({ position: seconds });
    },
    stop: release,
    dispose() {
      release();
      unsubscribe();
    },
    setMuted(value) {
      muted = value;
      command('mute', { value });
    },
    selectAudioTrack: (id) => command('audioTrack', { id }),
    // `null` turns captions off; there is no 'off' track.
    selectTextTrack: (id) => command('textTrack', { id }),
  };
}

const ignore = (error) => {
  if (error?.name !== 'PlayerError' && error?.name !== 'CapabilityError')
    throw error;
};

/**
 * A player on the Roku host's `Video` layer. `host` is the bridge
 * `hosts/roku` installs (the default). With `mediaSession`, the remote's
 * transport keys (the host's `mediaSession` service) drive the player.
 */
export function createRokuPlayer(options = {}) {
  const bridge = options.host ?? globalThis.__smpRokuVideoHost;
  if (!bridge)
    throw new PlayerError(
      'engine-unavailable',
      'No Roku video bridge: the Roku host installs one when the app starts',
    );
  const player = createPlayer(rokuDriver(bridge));
  const session = options.mediaSession && bridge.mediaSession;
  if (session) {
    const unbind = bindMediaSession(
      player,
      session,
      options.mediaSession,
      ignore,
    );
    player.subscribe((snapshot) => {
      if (snapshot.state === 'disposed') unbind();
    });
  }
  return player;
}
