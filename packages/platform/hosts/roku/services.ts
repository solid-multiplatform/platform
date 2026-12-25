/**
 * The Roku host's device services, for `installServices`. Every entry is a
 * function: nothing touches the device until an app first uses that service.
 * A service the device cannot back is left out and reports `unavailable`.
 */
import {
  getAppInfo,
  getDeviceInfo,
  getRegistry,
} from '@roku-sdk/rsg-ts/runtime';
import type {
  DeviceInfo,
  MemoryPressure,
} from '@solid-multiplatform/platform/device';
import type { LaunchPort } from '@solid-multiplatform/platform/launch';
import { boundedFetch } from '@solid-multiplatform/platform/network';
import type {
  ConnectionQuality,
  ConnectionType,
  ProviderMap,
  Store,
} from '@solid-multiplatform/platform/services';
import type { RokuKeySource } from './keys';
import {
  rokuMediaCapabilities,
  rokuVideoFeatures,
  type RokuMediaAnswers,
} from './media-capabilities';
import { reportError } from './report';
import { rokuVideoSurface, type RokuVideoBridge } from './video-surface';
import { postRokuTask } from './worker-task';

export {
  rokuMediaCapabilities,
  rokuVideoFeatures,
  type RokuMediaAnswers,
} from './media-capabilities';

/** The host's media session actions, the shape `src/sdk/media.ts` declares. */
type RokuMediaAction =
  | 'play'
  | 'pause'
  | 'stop'
  | 'seekbackward'
  | 'seekforward'
  | 'seekto'
  | 'nexttrack'
  | 'previoustrack';
type RokuMediaHandler = (details: { seekTime: number }) => void;
interface RokuMediaSessionPort {
  setMetadata(metadata: unknown): void;
  setPlaybackState(state: 'none' | 'paused' | 'playing'): void;
  setPositionState(state: unknown): void;
  setActionHandler(
    action: RokuMediaAction,
    handler: RokuMediaHandler | undefined,
  ): void;
}

// ---- the firmware's runtime objects the SDK exports no plain getter for ----

type Params = Record<string, string>;
interface LaunchConfig {
  setLaunchParamsUpdateHandler(
    handler: ((params: Params) => void) | null,
  ): void;
}
interface Input {
  setInputHandler(handler: ((params: Params) => void) | null): void;
}
type Beacon = 'AppLaunchComplete' | 'AppDialogInitiate' | 'AppDialogComplete';
interface SignalBeacon {
  signal(name: Beacon): void;
}
interface DeviceEvents {
  setInternetStatusHandler(handler: ((online: boolean) => void) | null): void;
  setLowGeneralMemoryHandler(handler: ((level: number) => void) | null): void;
}
interface Lifecycle {
  setSuspendHandler(handler: (() => void) | null): void;
  setResumeHandler(
    handler: ((resume: { launchParams?: Params }) => void) | null,
  ): void;
  completeSuspend(): void;
  completeResume(): void;
}
interface DeviceCrypto {
  encrypt(data: ArrayBuffer, type: string): ArrayBuffer;
  decrypt(data: ArrayBuffer, type: string): ArrayBuffer;
}
interface FirmwareRequestInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}
/** The firmware's Response (rsg-sdk fetch-spec-deviations.md RS1-RS6). */
interface FirmwareResponse {
  status: number;
  ok: boolean;
  headers: { keys(): string[]; get(name: string): string | null | undefined };
  text(): Promise<string>;
}

/**
 * Headers as the plain record the firmware's `Request` takes (it throws on
 * pairs and its own `Headers` cannot be iterated: `fetch-spec-deviations.md`
 * H2, H8), names in lower case. Repeated names are joined as `Headers` joins
 * them.
 */
function headerRecord(headers: unknown): Record<string, string> {
  const record: Record<string, string> = {};
  const add = (name: string, value: unknown): void => {
    const key = name.toLowerCase();
    record[key] = Object.prototype.hasOwnProperty.call(record, key)
      ? record[key] + ', ' + String(value)
      : String(value);
  };
  if (Array.isArray(headers)) {
    for (const [name, value] of headers as [string, unknown][])
      add(name, value);
    return record;
  }
  const list = headers as {
    keys?(): Iterable<string>;
    get?(name: string): string | null | undefined;
  };
  if (typeof list.keys === 'function' && typeof list.get === 'function') {
    // The firmware's `keys()` is an array, the standard's an iterator.
    for (const name of Array.from(list.keys())) {
      const value = list.get(name);
      if (value != null) add(name, value);
    }
    return record;
  }
  for (const name of Object.keys(headers as object))
    add(name, (headers as Record<string, unknown>)[name]);
  return record;
}

/**
 * The firmware's fetch as the `request` service's transport. The firmware
 * takes no signal (A1-A3), so `boundedFetch` drops an aborted request's late
 * result; it has no redirect option (RQ2), so only `follow` is accepted; it
 * sends a string body only. Its headers match names by case (H3) and its
 * Response lacks most of the standard's members (RS4), so the response
 * given is a small one of the standard's shape, its body read as text
 * before it is given, within the deadline.
 */
async function firmwareFetch(
  input: RequestInfo | URL,
  init: RequestInit,
): Promise<Response> {
  // A firmware Request carries its address; a URL object is one.
  const made =
    typeof input === 'object' &&
    typeof (input as { url?: unknown }).url === 'string';
  const url = made ? (input as { url: string }).url : String(input);
  if ((init.redirect ?? 'follow') !== 'follow')
    throw new TypeError(
      `The Roku firmware follows redirects; redirect "${init.redirect}" is not available`,
    );
  if (init.body != null && typeof init.body !== 'string')
    throw new TypeError('The Roku firmware sends a string body only');
  const scope = globalThis as unknown as {
    fetch(request: unknown): Promise<FirmwareResponse>;
    Request(url: string, init: FirmwareRequestInit): unknown;
  };
  // Only what the firmware's Request reads, and only what was given.
  const sent: FirmwareRequestInit = {};
  if (init.method) sent.method = init.method.toUpperCase();
  if (init.headers) sent.headers = headerRecord(init.headers);
  if (init.body != null) sent.body = init.body;
  // A URL, or a firmware Request the call adds nothing to, is sent as is.
  const raw = await (Object.keys(sent).length
    ? scope.fetch(scope.Request(url, sent))
    : scope.fetch(made ? input : url));
  const body = await raw.text();
  const headers = new Map<string, string>();
  for (const name of raw.headers.keys()) {
    const value = raw.headers.get(name);
    if (value != null) headers.set(name.toLowerCase(), value);
  }
  const view = {
    get: (name: string) => headers.get(name.toLowerCase()) ?? null,
    has: (name: string) => headers.has(name.toLowerCase()),
    forEach(each: (value: string, name: string, parent: unknown) => void) {
      headers.forEach((value, name) => each(value, name, view));
    },
    keys: () => headers.keys(),
    values: () => headers.values(),
    entries: () => headers.entries(),
    [Symbol.iterator]: () => headers.entries(),
  };
  let used = false;
  const read = <T>(as: (text: string) => T): Promise<T> => {
    if (used)
      return Promise.reject(new TypeError('The body has already been read'));
    used = true;
    try {
      return Promise.resolve(as(body));
    } catch (error) {
      return Promise.reject(error);
    }
  };
  return {
    status: raw.status,
    ok: raw.ok,
    statusText: '',
    url,
    redirected: false,
    type: 'basic',
    headers: view,
    get bodyUsed() {
      return used;
    },
    text: () => read((text) => text),
    json: () => read((text) => JSON.parse(text) as unknown),
    arrayBuffer: () =>
      read((text) => new TextEncoder().encode(text).buffer as ArrayBuffer),
  } as unknown as Response;
}
interface RokuRuntime {
  getRuntimeSingletonSync<T>(name: string): T;
  getRuntimeSingleton<T>(name: string): Promise<T>;
  DeviceCryptoHostFunc(): DeviceCrypto;
  /** Names to level codes; `normal` is the level with nothing to report. */
  MemoryLevel: Record<string, unknown>;
}

const roku = (): RokuRuntime =>
  (globalThis as unknown as { roku: RokuRuntime }).roku;

/** Sends one of the firmware's certification beacons. */
function signal(name: Beacon): void {
  try {
    roku().getRuntimeSingletonSync<SignalBeacon>('SignalBeacon').signal(name);
  } catch (error) {
    reportError('ROKU_BEACON ' + name + ' not sent', error);
  }
}

/**
 * When the launch is complete: when the scene has written its first frame
 * (`first-frame`), or when the app calls `launchReady()` (`manual`).
 */
export type RokuLaunchMode = 'first-frame' | 'manual';

/**
 * The video layer's events as the anchor receives them, one write of its
 * input field at a time (an array of events, or one); returns the
 * unsubscribe.
 */
export type RokuVideoEvents = (
  listener: (event: unknown) => void,
) => () => void;

/** The launch beacons of one app run. */
export interface RokuLaunch {
  /** The `launch` service's port. */
  readonly port: LaunchPort;
  /** The scene wrote its first frame: the launch is complete in `first-frame` mode. */
  firstFrame(): void;
  /**
   * Completes the launch now, in either mode: the app could not start, and
   * its error screen is the first screen.
   */
  complete(): void;
}

/**
 * `AppLaunchComplete` once, and the dialog beacons before it. In `manual`
 * mode it follows the video layer's state until the launch is complete, so
 * that `ready({ after: 'playback' })` can wait for playback; nothing else
 * listens or waits, and nothing does after the launch.
 */
export function createRokuLaunch(
  mode: RokuLaunchMode = 'first-frame',
  videoEvents?: RokuVideoEvents,
): RokuLaunch {
  let done = false;
  let dialogOpen = false;
  let playing = false;
  let afterPlayback = false;
  let unsubscribe: (() => void) | undefined;
  const misuse = (message: string) => reportError('ROKU_LAUNCH', message);
  // Any other value would leave no way to complete the launch.
  if (mode !== 'first-frame' && mode !== 'manual') {
    misuse(
      `launch: ${String(mode)} is not 'first-frame' or 'manual'; the first frame completes the launch`,
    );
    mode = 'first-frame';
  }
  const complete = () => {
    if (done) return;
    done = true;
    unsubscribe?.();
    unsubscribe = undefined;
    if (dialogOpen) {
      // The firmware times a dialog from its start to its end: close it
      // rather than leave the launch measured to a dialog that never ended.
      misuse('the launch completed while a dialog was open; it is ended here');
      dialogOpen = false;
      signal('AppDialogComplete');
    }
    signal('AppLaunchComplete');
  };
  if (mode === 'manual' && videoEvents)
    // components/SolidVideo.brs writes a JSON array of events per handler.
    // An open ends with `ready` in the state the source starts in (no
    // `state` event comes before it); `state` events follow.
    unsubscribe = videoEvents((events) => {
      for (const event of Array.isArray(events) ? events : [events]) {
        const { type, state } = (event ?? {}) as {
          type?: unknown;
          state?: unknown;
        };
        if (type !== 'state' && type !== 'ready') continue;
        playing = state === 'playing';
        if (playing && afterPlayback) return complete();
      }
    });
  return {
    port: {
      ready(options) {
        // In first-frame mode the scene's first frame completes the launch.
        if (mode !== 'manual' || done) return;
        if (options?.after === 'playback' && !playing) afterPlayback = true;
        else complete();
      },
      dialog(phase) {
        if (phase !== 'start' && phase !== 'end')
          return misuse(`dialog(${String(phase)}): the phase is start or end`);
        if (done)
          return misuse(
            `dialog('${phase}') after the launch completed: dialog beacons mark a dialog before home` +
              (mode === 'manual'
                ? ''
                : "; the first frame completed it (rokuHost({ launch: 'manual' }) lets the app complete it)"),
          );
        if ((phase === 'start') === dialogOpen)
          return misuse(
            phase === 'start'
              ? "dialog('start') while a dialog is open"
              : "dialog('end') with no dialog open",
          );
        dialogOpen = phase === 'start';
        signal(dialogOpen ? 'AppDialogInitiate' : 'AppDialogComplete');
      },
    },
    firstFrame() {
      if (mode === 'first-frame') complete();
    },
    complete,
  };
}

/** What `deviceInfo()` returns on Roku: the port's fields and the video mode. */
export interface RokuDeviceInfo extends DeviceInfo {
  /** The display mode in use, such as `1080p`. */
  displayMode?: string;
}

/**
 * A deep link as one string: `roku://deeplink?contentId=…&mediaType=…`, with
 * every parameter the firmware passed. Null when it names no content.
 */
function linkOf(params: Params | null | undefined): string | null {
  if (!params || (!params.contentId && !params.mediaType)) return null;
  const query: string[] = [];
  for (const key of Object.keys(params))
    query.push(
      encodeURIComponent(key) + '=' + encodeURIComponent(String(params[key])),
    );
  return 'roku://deeplink?' + query.join('&');
}

/** A string store on one registry section. Writes are flushed before they resolve. */
async function registryStore(
  name: string,
  write: (value: string) => string,
  read: (stored: string) => string,
): Promise<Store> {
  const registry = await getRegistry();
  const section = registry.create(name);
  return {
    // A key never written reads as an empty string, not null.
    get: (key) =>
      Promise.resolve(section.exists(key) ? read(section.read(key)!) : null),
    async set(key, value) {
      if (!section.write(key, write(value)) || !(await registry.flush()))
        throw new Error('The Roku registry rejected the write.');
    },
    async remove(key) {
      section.delete(key);
      await registry.flush();
    },
  };
}

const same = (value: string): string => value;

/**
 * A firmware memory level as the SDK's pressure: `LOW` is moderate,
 * `CRITICAL` critical; `NORMAL`, and a level the firmware does not name,
 * none.
 */
export function memoryPressure(
  levels: Record<string, unknown>,
  level: number,
): MemoryPressure | undefined {
  const name = Object.keys(levels).find((each) => levels[each] === level);
  if (name === undefined) return undefined;
  if (/^low$/i.test(name)) return 'moderate';
  if (/^critical$/i.test(name)) return 'critical';
  return undefined;
}

/** The WorkerTask's `network-info` answer. */
interface RokuNetworkInfo {
  online?: unknown;
  /** `WiFiConnection`, `WiredConnection`, or empty without a link. */
  connection?: unknown;
}

function linkType(connection: unknown): ConnectionType | undefined {
  if (typeof connection !== 'string') return undefined;
  if (connection === 'WiFiConnection') return 'wifi';
  if (connection === 'WiredConnection') return 'ethernet';
  return connection === '' ? 'none' : 'other';
}

// Text to the bytes the device cipher takes, and its output as registry text.
function seal(value: string): string {
  const utf8 = unescape(encodeURIComponent(value));
  const bytes = new Uint8Array(utf8.length);
  for (let i = 0; i < utf8.length; i++) bytes[i] = utf8.charCodeAt(i);
  const sealed = new Uint8Array(
    roku().DeviceCryptoHostFunc().encrypt(bytes.buffer, 'channel'),
  );
  let hex = '';
  for (let i = 0; i < sealed.length; i++)
    hex += (sealed[i]! < 16 ? '0' : '') + sealed[i]!.toString(16);
  return hex;
}
function unseal(hex: string): string {
  const sealed = new Uint8Array(hex.length / 2);
  for (let i = 0; i < sealed.length; i++)
    sealed[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  const bytes = new Uint8Array(
    roku().DeviceCryptoHostFunc().decrypt(sealed.buffer, 'channel'),
  );
  let utf8 = '';
  for (let i = 0; i < bytes.length; i++) utf8 += String.fromCharCode(bytes[i]!);
  return decodeURIComponent(escape(utf8));
}

/**
 * The device's media answers, asked once per session on the Task thread
 * (WorkerTask `media-capabilities`). The `mediaCapabilities` service and the
 * video adapter's `features()` share one.
 */
export interface RokuMediaQuery {
  /** Asks on the first call; the same promise after. Undefined: the query failed. */
  answers(): Promise<RokuMediaAnswers | undefined>;
  /**
   * The video adapter's feature record, every key true or false. Undefined
   * until the answers are in; the first call asks.
   */
  videoFeatures(): Record<string, boolean> | undefined;
}

export function createRokuMediaQuery(): RokuMediaQuery {
  let asked: Promise<RokuMediaAnswers | undefined> | undefined;
  let features: Record<string, boolean> | undefined;
  const answers = () =>
    (asked ??= postRokuTask<RokuMediaAnswers | null>(
      { op: 'media-capabilities' },
      { timeoutMs: 2500 },
    ).result.then(
      (given) => {
        const known =
          given !== null && typeof given === 'object' ? given : undefined;
        features = rokuVideoFeatures(known);
        return known;
      },
      (error: unknown) => {
        reportError('ROKU_MEDIA_CAPABILITIES query failed', error);
        features = rokuVideoFeatures(undefined);
        return undefined;
      },
    ));
  return {
    answers,
    videoFeatures() {
      if (!features) void answers();
      return features;
    },
  };
}

/**
 * The W3C Media Session port, backed by the remote's transport keys. No
 * handler is installed until an app (the video adapter) registers one, so an
 * app that does not play media pays no listener. `src/sdk/media.ts` declares
 * the same port; this module does not import it because a host build
 * type-checks that file without its `shortcuts` augmentation.
 */
function rokuMediaSession(keys: RokuKeySource): RokuMediaSessionPort {
  const handlers = new Map<RokuMediaAction, RokuMediaHandler>();
  let playbackState: 'none' | 'paused' | 'playing' = 'none';
  const emit = (action: RokuMediaAction, seekTime = 0) => {
    const handler = handlers.get(action);
    if (!handler) return;
    try {
      handler({ seekTime });
    } catch (error) {
      reportError('ROKU_MEDIA_SESSION handler failed', error);
    }
  };
  const onKey = (event: { key?: string }) => {
    switch (event.key) {
      case 'MediaPlayPause':
        emit(playbackState === 'playing' ? 'pause' : 'play');
        break;
      case 'MediaPlay':
        emit('play');
        break;
      case 'MediaPause':
        emit('pause');
        break;
      case 'MediaStop':
        emit('stop');
        break;
      case 'MediaRewind':
      case 'InstantReplay':
        emit('seekbackward');
        break;
      case 'MediaFastForward':
        emit('seekforward');
        break;
      case 'MediaTrackNext':
        emit('nexttrack');
        break;
      case 'MediaTrackPrevious':
        emit('previoustrack');
        break;
    }
  };
  let listening = false;
  const listen = (on: boolean) => {
    if (on === listening) return;
    listening = on;
    if (on) keys.addEventListener('keydown', onKey);
    else keys.removeEventListener('keydown', onKey);
  };
  return {
    setMetadata(_metadata: unknown) {},
    setPlaybackState(state) {
      playbackState = state;
    },
    setPositionState(_state: unknown) {},
    setActionHandler(action, handler) {
      if (handler) handlers.set(action, handler);
      else handlers.delete(action);
      listen(handlers.size > 0);
    },
  };
}

/**
 * `video` is the anchor's bridge to the scene's Video layer: with it, the
 * map has the `videoSurface` `<Video>` takes.
 */
export function rokuServices(
  namespace: string,
  keys: RokuKeySource,
  media: RokuMediaQuery = createRokuMediaQuery(),
  launch: RokuLaunch = createRokuLaunch(),
  video?: RokuVideoBridge,
): ProviderMap {
  const linkListeners = new Set<(link: string) => void>();
  const emitLink = (params: Params | undefined) => {
    const link = linkOf(params);
    if (link !== null) linkListeners.forEach((each) => each(link));
  };
  const providers: ProviderMap = {
    // One registry section per app namespace.
    settings: () => registryStore(namespace, same, same),
    // The same, with each value encrypted by the device under the channel's
    // key (roDeviceCrypto): another channel or device cannot read it.
    secureStorage: () => registryStore(namespace + '.secure', seal, unseal),
    deviceInfo: () => ({
      get(): Promise<RokuDeviceInfo> {
        const device = getDeviceInfo();
        const os = device?.osVersion;
        return Promise.resolve({
          platform: 'roku',
          model: device?.model,
          osVersion: os && `${os.major}.${os.minor}.${os.revision}`,
          appVersion: getAppInfo()?.version,
          displayMode: device?.videoMode,
        });
      },
    }),
    locale: () => ({
      // The firmware reports `en_US`; BCP 47 separates with a hyphen.
      current: () =>
        (getDeviceInfo()?.currentLocale || 'en-US').replace(/_/g, '-'),
    }),
    // The firmware raises an event when the general memory level changes.
    // Its handler is set on first use and kept, since `get()` reports the
    // last level; it runs only when the level changes, and passes a low or
    // critical level on to subscribers.
    memory: () => {
      let low = false;
      const listeners = new Set<(pressure: MemoryPressure) => void>();
      const levels = roku().MemoryLevel;
      roku()
        .getRuntimeSingletonSync<DeviceEvents>('DeviceInfo')
        .setLowGeneralMemoryHandler((level) => {
          const pressure = memoryPressure(levels, level);
          low = pressure !== undefined;
          if (pressure)
            for (const listener of Array.from(listeners)) listener(pressure);
        });
      return {
        get: () => ({ lowMemory: low }),
        subscribe(listener) {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
      };
    },
    // Internet reachability and the link, asked of the device once on the
    // Task thread when the service is first used, so that a TV that started
    // offline says so before anything subscribes. Until the answer comes the
    // device counts as online and the quality is unknown. The firmware's
    // reachability handler is set only while someone is subscribed.
    connectivity: () => {
      let online = true;
      let heard = false;
      let quality: ConnectionQuality | undefined;
      const listeners = new Set<(online: boolean) => void>();
      const events = () =>
        roku().getRuntimeSingletonSync<DeviceEvents>('DeviceInfo');
      postRokuTask<RokuNetworkInfo | null>(
        { op: 'network-info' },
        { timeoutMs: 2500 },
      ).result.then(
        (info) => {
          if (info === null || typeof info !== 'object') return;
          // A firmware event since the question is newer than its answer.
          if (!heard && typeof info.online === 'boolean') online = info.online;
          // Roku has no metered networks or Data Saver to report.
          quality = { saveData: false, type: linkType(info.connection) };
          // The quality is new: subscribers hear of it, and of `online`.
          for (const listener of Array.from(listeners)) listener(online);
        },
        (error: unknown) => reportError('ROKU_NETWORK_INFO failed', error),
      );
      return {
        online: () => online,
        quality: () => quality,
        subscribe(listener) {
          if (listeners.size === 0)
            events().setInternetStatusHandler((now) => {
              heard = true;
              online = now;
              listeners.forEach((each) => each(now));
            });
          listeners.add(listener);
          return () => {
            if (listeners.delete(listener) && listeners.size === 0)
              events().setInternetStatusHandler(null);
          };
        },
      };
    },
    // Launch parameters, and `roInput` events while running. The input
    // handler is set only while someone is subscribed.
    links: () => {
      let initial: string | null = null;
      // The firmware calls the handler with the launch parameters as it is set.
      const launch =
        roku().getRuntimeSingletonSync<LaunchConfig>('LaunchConfig');
      launch.setLaunchParamsUpdateHandler((params) => {
        initial = linkOf(params);
      });
      launch.setLaunchParamsUpdateHandler(null);
      // The firmware hands out its input object asynchronously.
      let input: Promise<Input> | undefined;
      const listen = (on: boolean) => {
        input ??= roku().getRuntimeSingleton<Input>('Input');
        void input.then(
          (port) => {
            // Subscribers may have come or gone while it was on its way.
            if (on !== linkListeners.size > 0) return;
            port.setInputHandler(on ? emitLink : null);
          },
          (error: unknown) => reportError('ROKU_INPUT unavailable', error),
        );
      };
      return {
        initial: () => initial,
        subscribe(listener) {
          linkListeners.add(listener);
          if (linkListeners.size === 1) listen(true);
          return () => {
            if (linkListeners.delete(listener) && linkListeners.size === 0)
              listen(false);
          };
        },
      };
    },
    request: () => ({ fetch: boundedFetch(firmwareFetch) }),
    keyEvents: () => ({
      target: () => keys as unknown as EventTarget,
    }),
    // What the device decodes and protects, as `roDeviceInfo` answers on the
    // Task thread, asked once; the documented baseline when it cannot answer.
    mediaCapabilities: () => ({
      get: () => media.answers().then(rokuMediaCapabilities),
    }),
    // The certification beacons: the launch's end and dialogs before it.
    launch: launch.port,
    ...(video && { videoSurface: () => rokuVideoSurface(video) }),
  };
  // `mediaSession` is a port `src/sdk/media.ts` also declares. It is added
  // here rather than in the literal because this host build must not pull that
  // module into its type graph (see `rokuMediaSession`).
  (providers as unknown as Record<string, unknown>).mediaSession = () =>
    rokuMediaSession(keys);
  // Suspend and resume exist only for a channel whose manifest opts in to
  // Instant Resume. Without it the app is in front for as long as it runs:
  // always active, and no event ever comes.
  if (getAppInfo()?.getManifestValue('sdk_instant_resume') !== '1')
    return {
      ...providers,
      lifecycle: () => ({ active: () => true, subscribe: () => () => {} }),
    };
  return {
    ...providers,
    lifecycle: async () => {
      const api = await roku().getRuntimeSingleton<Lifecycle>('LifecycleAPI');
      let active = true;
      const listeners = new Set<(active: boolean) => void>();
      const change = (now: boolean) => {
        active = now;
        listeners.forEach((each) => each(now));
      };
      api.setSuspendHandler(() => {
        // A key held as the app leaves never sends its release here.
        keys.releaseAll();
        change(false);
        api.completeSuspend();
      });
      api.setResumeHandler((resume) => {
        change(true);
        // A deep link that resumed the app, to the links subscribers.
        emitLink(resume.launchParams);
        api.completeResume();
      });
      return {
        active: () => active,
        subscribe(listener) {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
      };
    },
  };
}
