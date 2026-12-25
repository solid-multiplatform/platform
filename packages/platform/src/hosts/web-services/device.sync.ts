/**
 * The browser's device services that cannot be loaded on first use. Importing
 * this module runs nothing: every port is an object whose methods read their
 * browser API only when called.
 *
 * Two kinds of service are here:
 *
 * - The ones a browser allows only while it is handling a user gesture
 *   (clipboard, share sheet, new tab, notification prompt, orientation and
 *   wake locks). Each method calls its browser API before its first `await`,
 *   so the call happens in the same turn as the app's.
 * - The ones a synchronous SDK function reads (memory, connectivity, system
 *   bars, locale, colour scheme, key events, accessibility preferences,
 *   speech).
 */
import type {
  ClipboardPort,
  KeepAwakePort,
  MemoryPort,
  OpenExternalPort,
  OrientationPort,
  SharePort,
  SystemBarsPort,
} from '../../sdk/device.js';
import type { SpeechPort } from '../../sdk/a11y.js';
import type { LocalePort } from '../../sdk/i18n.js';
import type { Preferences, PreferencesPort } from '../../sdk/preferences.js';
import { CapabilityError } from '../../sdk/registry.js';
import type {
  ConnectionQuality,
  ConnectionType,
  ConnectivityPort,
  NotificationsPort,
  Permission,
} from '../../sdk/services.js';
import type { KeyEventsPort } from '../../sdk/shortcuts.js';
import type { ColorSchemePort } from '../../sdk/theme.jsx';

const writeWithLegacyCopy = (text: string): void => {
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.append(area);
  area.select();
  const copied =
    typeof document.execCommand === 'function' && document.execCommand('copy');
  area.remove();
  if (!copied) throw new CapabilityError('clipboard');
};

// The Clipboard API is absent on insecure origins and old TV browsers.
const asyncClipboard = (): ClipboardPort | undefined =>
  (navigator as { clipboard?: ClipboardPort }).clipboard;

export const clipboard: ClipboardPort = {
  async readText() {
    const api = asyncClipboard();
    if (!api) throw new CapabilityError('clipboard.readText');
    return api.readText();
  },
  async writeText(text) {
    const api = asyncClipboard();
    if (api) return api.writeText(text);
    writeWithLegacyCopy(text);
  },
};

export const share: SharePort = {
  // Not `async`: a browser with no share sheet must refuse before returning,
  // so that `share()` can still copy to the clipboard inside the gesture.
  share(options) {
    if (typeof navigator.share !== 'function')
      throw new CapabilityError('share');
    const data: ShareData = {
      title: options.title,
      text: options.text,
      url: options.url,
    };
    // Blobs become Files, shared only where the browser says it can.
    if (options.files?.length && typeof File === 'function') {
      const files: File[] = [];
      for (const file of options.files) {
        if (!file.blob) continue;
        const type = file.mimeType ?? file.blob.type;
        files.push(new File([file.blob], file.name ?? 'file', { type }));
      }
      if (files.length && navigator.canShare?.({ files })) data.files = files;
    }
    return navigator.share(data).then(
      () => 'shared',
      (error: unknown) => {
        if ((error as { name?: string }).name === 'AbortError')
          return 'dismissed';
        throw error;
      },
    );
  },
};

export const openExternal: OpenExternalPort = {
  async open(url) {
    const opened = window.open(url, '_blank', 'noopener,noreferrer');
    if (!opened) throw new CapabilityError('openExternal');
    opened.opener = null;
  },
};

export const orientation: OrientationPort = {
  async lock(value) {
    const target = (
      screen as {
        orientation?: {
          lock?(orientation: string): Promise<void>;
          unlock?(): void;
        };
      }
    ).orientation;
    if (value === 'any') {
      target?.unlock?.();
      return;
    }
    if (!target?.lock) throw new CapabilityError('orientation');
    await target.lock(value);
  },
};

interface WakeLockSentinelLike {
  release(): Promise<void>;
  addEventListener(
    type: 'release',
    listener: () => void,
    options: { once: true },
  ): void;
}
interface WakeLockLike {
  request(type: 'screen'): Promise<WakeLockSentinelLike>;
}

/** The Screen Wake Lock API, where the browser has it. */
export const wakeLockApi = (): WakeLockLike | undefined =>
  (navigator as { wakeLock?: WakeLockLike }).wakeLock;

// Whether the app holds keepAwake: from `set(true)` to `set(false)`.
let wakeWanted = false;
// The browser's lock while it lasts: it releases it when the page is hidden.
let wakeSentinel: WakeLockSentinelLike | undefined;
// A request the browser has not answered yet.
let wakeRequest: Promise<void> | undefined;

/** Asks for the lock. The request is made before this returns. */
function requestWakeLock(api: WakeLockLike): Promise<void> {
  const pending = api
    .request('screen')
    .then((sentinel) => {
      // `set(false)` came first: give back what it asked for.
      if (!wakeWanted) return sentinel.release();
      wakeSentinel = sentinel;
      sentinel.addEventListener(
        'release',
        () => {
          if (wakeSentinel === sentinel) wakeSentinel = undefined;
        },
        { once: true },
      );
    })
    .finally(() => {
      if (wakeRequest === pending) wakeRequest = undefined;
    });
  wakeRequest = pending;
  return pending;
}

// Attached only while keepAwake is held: the page is shown again after the
// browser released the lock, so the lock is asked for again.
const reacquireWakeLock = () => {
  const api = wakeLockApi();
  if (document.hidden || !wakeWanted || wakeSentinel || wakeRequest || !api)
    return;
  // Nobody is waiting to hear of a refusal; the next `set(true)` asks again.
  requestWakeLock(api).catch(() => {});
};

const stopWanting = () => {
  wakeWanted = false;
  document.removeEventListener('visibilitychange', reacquireWakeLock);
};

/**
 * The screen wake lock, held from `set(true)` to `set(false)`. A browser
 * releases it when the page is hidden and refuses it to a hidden page; while
 * it is held, it is asked for again when the page is shown.
 */
export const keepAwake: KeepAwakePort = {
  async set(active) {
    const api = wakeLockApi();
    if (!api) throw new CapabilityError('keepAwake');
    if (!active) {
      if (!wakeWanted) return;
      stopWanting();
      const held = wakeSentinel;
      wakeSentinel = undefined;
      await held?.release();
      return;
    }
    if (!wakeWanted) {
      wakeWanted = true;
      document.addEventListener('visibilitychange', reacquireWakeLock);
    }
    if (wakeSentinel) return;
    // A hidden page is refused the lock: it is taken when the page is shown.
    if (document.hidden && !wakeRequest) return;
    try {
      await (wakeRequest ?? requestWakeLock(api));
    } catch (error) {
      // Refused (a permissions policy, no screen): nothing is held.
      stopWanting();
      throw error;
    }
  },
};

/** Samsung's `webapis.appcommon`, the part keepAwake uses. */
export interface TizenAppCommon {
  AppCommonScreenSaverState: {
    SCREEN_SAVER_OFF: unknown;
    SCREEN_SAVER_ON: unknown;
  };
  setScreenSaver(
    state: unknown,
    onSuccess?: () => void,
    onError?: (error: unknown) => void,
  ): void;
}

/**
 * The TV's screen saver switch on Tizen, present when the app loads Samsung's
 * `$WEBAPIS/webapis/webapis.js`.
 */
export const tizenAppCommon = (): TizenAppCommon | undefined => {
  const common = (
    globalThis as { webapis?: { appcommon?: Partial<TizenAppCommon> } }
  ).webapis?.appcommon;
  return typeof common?.setScreenSaver === 'function' &&
    common.AppCommonScreenSaverState !== undefined
    ? (common as TizenAppCommon)
    : undefined;
};

/** keepAwake on a Samsung TV: its screen saver is off while held. */
export function tizenKeepAwake(common: TizenAppCommon): KeepAwakePort {
  return {
    set: (active) =>
      new Promise((resolve, reject) => {
        const states = common.AppCommonScreenSaverState;
        common.setScreenSaver(
          active ? states.SCREEN_SAVER_OFF : states.SCREEN_SAVER_ON,
          () => resolve(),
          reject,
        );
      }),
  };
}

const permissionOf = (value: NotificationPermission): Permission =>
  value === 'default' ? 'prompt' : value;

/**
 * Notifications through the service worker when the app has one (the only way
 * on Android browsers), otherwise through the page.
 */
export function notificationsThrough(
  worker?: ServiceWorkerRegistration,
): NotificationsPort {
  return {
    async permission() {
      return typeof Notification === 'undefined'
        ? 'unavailable'
        : permissionOf(Notification.permission);
    },
    async request() {
      return typeof Notification === 'undefined'
        ? 'unavailable'
        : permissionOf(await Notification.requestPermission());
    },
    async show({ title, body, id: tag, data }) {
      if (typeof Notification === 'undefined')
        throw new CapabilityError('notifications');
      if (Notification.permission !== 'granted')
        throw new Error('Notification permission required');
      if (worker) await worker.showNotification(title, { body, tag, data });
      else new Notification(title, { body, tag, data });
    },
  };
}

export const notifications: NotificationsPort = notificationsThrough();

// A browser sends no memory pressure event: no `subscribe`.
export const memory: MemoryPort = {
  get() {
    // Chromium only; other browsers report no signal.
    const gb = (navigator as { deviceMemory?: number }).deviceMemory;
    return { deviceMemoryGb: gb, lowMemory: false };
  },
};

/** The Network Information API (Chromium); `type` on Android and ChromeOS only. */
interface NetworkInformationLike {
  type?: string;
  effectiveType?: string;
  saveData?: boolean;
  addEventListener(type: 'change', listener: () => void): void;
  removeEventListener(type: 'change', listener: () => void): void;
}

const networkInformation = (): NetworkInformationLike | undefined =>
  (navigator as { connection?: NetworkInformationLike }).connection;

const connectionTypes: Record<string, ConnectionType> = {
  wifi: 'wifi',
  cellular: 'cellular',
  ethernet: 'ethernet',
  none: 'none',
  bluetooth: 'other',
  wimax: 'other',
  mixed: 'other',
  other: 'other',
};

/** What the Network Information API says; it has no metered flag. */
function qualityOf(
  connection: NetworkInformationLike | undefined,
): ConnectionQuality | undefined {
  if (!connection) return undefined;
  const quality: ConnectionQuality = {};
  if (typeof connection.saveData === 'boolean')
    quality.saveData = connection.saveData;
  const effective = connection.effectiveType;
  if (typeof effective === 'string')
    quality.constrained = effective === 'slow-2g' || effective === '2g';
  const type = connection.type && connectionTypes[connection.type];
  if (type) quality.type = type;
  return quality;
}

const sameQuality = (
  a: ConnectionQuality | undefined,
  b: ConnectionQuality | undefined,
): boolean =>
  a?.saveData === b?.saveData &&
  a?.constrained === b?.constrained &&
  a?.type === b?.type;

/**
 * `navigator.onLine` and the Network Information API. A subscriber holds the
 * window's `online` and `offline` listeners and the connection's `change`
 * listener; a `change` reaches it only when the quality reported changes,
 * not for every new bandwidth estimate.
 */
export const connectivity: ConnectivityPort = {
  online: () => navigator.onLine,
  quality: () => qualityOf(networkInformation()),
  subscribe(listener) {
    const reachability = () => listener(navigator.onLine);
    window.addEventListener('online', reachability);
    window.addEventListener('offline', reachability);
    const connection = networkInformation();
    let last = qualityOf(connection);
    const changed = () => {
      const next = qualityOf(connection);
      if (sameQuality(next, last)) return;
      last = next;
      listener(navigator.onLine);
    };
    connection?.addEventListener('change', changed);
    return () => {
      window.removeEventListener('online', reachability);
      window.removeEventListener('offline', reachability);
      connection?.removeEventListener('change', changed);
    };
  },
};

/**
 * The browser has one system bar colour: the theme-color meta tag, taken from
 * `statusBar.color`. A page cannot choose the glyph colour or hide the bar;
 * the browser picks glyphs that contrast with the theme colour.
 */
export const systemBars: SystemBarsPort = {
  apply(style) {
    const statusBarColor = style.statusBar?.color;
    const existing = document.querySelector('meta[name="theme-color"]');
    const previous = existing?.getAttribute('content') ?? null;
    let meta: HTMLMetaElement | null = existing as HTMLMetaElement | null;
    let created = false;
    if (statusBarColor !== undefined) {
      const color = `#${(statusBarColor >>> 8).toString(16).padStart(6, '0')}`;
      if (!meta) {
        const createdMeta = document.createElement('meta');
        createdMeta.name = 'theme-color';
        meta = createdMeta;
        document.head.append(meta);
        created = true;
      }
      meta.setAttribute('content', color);
    }
    return () => {
      if (created) meta?.remove();
      else if (meta && previous !== null)
        meta.setAttribute('content', previous);
    };
  },
};

/** The browser's language, mirrored on the page's root element. */
export const locale: LocalePort = {
  current: () => navigator.language,
  apply(tag, direction) {
    document.documentElement.lang = tag;
    document.documentElement.dir = direction;
  },
  subscribe(listener) {
    window.addEventListener('languagechange', listener);
    return () => window.removeEventListener('languagechange', listener);
  },
};

// Absent in some embedded browsers: the scheme is then `light`, unchanging.
const darkQuery = (): MediaQueryList | undefined =>
  typeof matchMedia === 'function'
    ? matchMedia('(prefers-color-scheme: dark)')
    : undefined;

export const colorScheme: ColorSchemePort = {
  current: () => (darkQuery()?.matches ? 'dark' : 'light'),
  subscribe(listener) {
    const query = darkQuery();
    const update = () => listener(query?.matches ? 'dark' : 'light');
    query?.addEventListener?.('change', update);
    return () => query?.removeEventListener?.('change', update);
  },
};

export const keyEvents: KeyEventsPort = {
  target: () => window,
  primaryModifier: () =>
    /Mac|iPhone|iPad/.test(navigator.platform) ? 'meta' : 'ctrl',
};

/**
 * Listens to a media query's changes until the returned function is called:
 * through `addListener` in the TV browsers whose MediaQueryList is no event
 * target yet.
 */
function onQueryChange(list: MediaQueryList, listener: () => void) {
  if (typeof list.addEventListener === 'function') {
    list.addEventListener('change', listener);
    return () => list.removeEventListener('change', listener);
  }
  list.addListener(listener);
  return () => list.removeListener(listener);
}

/** A media query the browser understands; undefined without `matchMedia`. */
const understood = (query: string): MediaQueryList | undefined => {
  if (typeof matchMedia !== 'function') return undefined;
  const list = matchMedia(query);
  // An unknown feature parses as `not all`, which never matches.
  return list.media === 'not all' ? undefined : list;
};

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';
const MORE_CONTRAST = '(prefers-contrast: more)';

/**
 * `prefers-reduced-motion` and `prefers-contrast`. A browser does not tell a
 * page the system's text size or bold text, so those are left out (the
 * app's own `setTextScale` stands). A subscriber holds a `change` listener
 * on each query.
 */
export const preferences: PreferencesPort = {
  get() {
    const result: Preferences = {};
    const motion = understood(REDUCED_MOTION);
    if (motion) result.reducedMotion = motion.matches;
    const contrast = understood(MORE_CONTRAST);
    if (contrast) result.highContrast = contrast.matches;
    return result;
  },
  subscribe(listener) {
    const changed = () => listener();
    const stops = [understood(REDUCED_MOTION), understood(MORE_CONTRAST)].map(
      (list) => (list ? onQueryChange(list, changed) : () => {}),
    );
    return () => stops.forEach((stop) => stop());
  },
};

/**
 * The Web Speech API's synthesis, where the browser has it: webOS has
 * neither global, and evaluating an undeclared one throws, so both are read
 * through `typeof`.
 */
export const speechSynthesisApi = (): SpeechSynthesis | undefined =>
  typeof speechSynthesis !== 'undefined' &&
  typeof SpeechSynthesisUtterance !== 'undefined'
    ? speechSynthesis
    : undefined;

/**
 * The utterances the browser has, with what resolves each. Chrome may
 * collect one that nothing refers to and never send its `end`, and an old
 * browser sends no event for what `cancel()` drops.
 */
const utterances = new Map<SpeechSynthesisUtterance, () => void>();

/** Cancels speech, unless there is none: an idle engine is left alone. */
function silence(synth: SpeechSynthesis): void {
  if (!synth.speaking && !synth.pending && utterances.size === 0) return;
  synth.cancel();
  for (const cutOff of Array.from(utterances.values())) cutOff();
}

/**
 * The browser's speech synthesis. An utterance cut off by `cancel()` or an
 * interrupting phrase resolves; a `network` failure is transient. A browser
 * cannot tell whether a screen reader runs: no `active`.
 */
export const speech: SpeechPort = {
  speak(text, { lang, voice, interrupt = true } = {}) {
    const synth = speechSynthesisApi();
    if (synth === undefined) return Promise.resolve();
    if (interrupt) silence(synth);
    return new Promise<void>((resolve, reject) => {
      const utterance = new SpeechSynthesisUtterance(text);
      if (lang !== undefined) utterance.lang = lang;
      if (voice !== undefined) {
        const voices = synth.getVoices();
        const chosen = voices.find((each) => each.name === voice) ?? voices[0];
        if (chosen) utterance.voice = chosen;
      }
      const done = () => {
        utterances.delete(utterance);
        resolve();
      };
      utterances.set(utterance, done);
      utterance.onend = done;
      utterance.onerror = (event) => {
        if (event.error === 'interrupted' || event.error === 'canceled') {
          done();
          return;
        }
        utterances.delete(utterance);
        reject(
          Object.assign(new Error(`Speech synthesis error: ${event.error}`), {
            transient: event.error === 'network',
          }),
        );
      };
      synth.speak(utterance);
    });
  },
  cancel() {
    const synth = speechSynthesisApi();
    if (synth) silence(synth);
  },
};
