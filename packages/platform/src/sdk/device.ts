import {
  CapabilityError,
  loadService,
  peekService,
  serviceAvailable,
  useService,
  withService,
} from './registry.js';

export type DevicePlatform =
  | 'web'
  | 'android'
  | 'ios'
  | 'desktop'
  | 'tv'
  | 'roku';

/**
 * The operating system under the host. `platform` names the kind of host
 * (`desktop`, `tv`, ...); this names what it runs on, which `platform` alone
 * cannot say for a desktop or a browser TV.
 */
export type DeviceOS =
  | 'linux'
  | 'windows'
  | 'macos'
  | 'android'
  | 'ios'
  | 'tvos'
  | 'roku'
  | 'tizen'
  | 'webos'
  | (string & {});

export interface DeviceInfo {
  platform: DevicePlatform;
  /** The operating system, when the host knows it. */
  os?: DeviceOS;
  /** The CPU architecture as the host names it (`x64`, `arm64`). */
  arch?: string;
  /** Hardware model or browser name. */
  model?: string;
  osVersion?: string;
  appVersion?: string;
  userAgent?: string;
}

export interface BatteryState {
  /** 0..1, matching the Battery Status API. */
  level: number;
  charging: boolean;
}

export interface DeviceMemoryInfo {
  /** Approximate physical memory in GiB, when the host reports it. */
  deviceMemoryGb?: number;
  /**
   * The memory the system lets this app use, in MiB, where it says: on
   * Android the per-app heap limit (`ActivityManager.getMemoryClass()`, or
   * `getLargeMemoryClass()` for a `largeHeap` app); on iOS and tvOS what the
   * app can still allocate before the system ends it, at the moment of the
   * read (`os_proc_available_memory()`). Absent elsewhere.
   */
  appLimitMb?: number;
  /** True at or below the low-memory threshold. */
  lowMemory: boolean;
}

/**
 * How hard the system asks the app to free memory: `critical` when it will
 * end the app otherwise, `moderate` for an earlier request (the app's screen
 * left, or the device running low while the app runs).
 */
export type MemoryPressure = 'moderate' | 'critical';

/**
 * What a system bar draws over the app: its icons and text. `light` is light
 * glyphs, for a dark background; `dark` is dark glyphs, for a light one.
 */
export type SystemBarContent = 'light' | 'dark';

/** One bar. A field left out is left as it is. */
export interface SystemBarAppearance {
  content?: SystemBarContent;
  /**
   * The bar's own background, a scene colour (`0xRRGGBBAA`). Only where the
   * host paints the bar: the browser's theme colour, and Android below 15.
   * Where the app draws edge to edge the bar is transparent, and the colour
   * behind it is whatever the scene draws there.
   */
  color?: number;
  /** Hide the bar. The system shows it again for a moment on a swipe. */
  hidden?: boolean;
  /**
   * The navigation bar only: `false` removes the translucent scrim Android
   * 10 and later draw behind three-button navigation to keep its buttons
   * legible, so the scene shows through the bar as it does under the gesture
   * handle. Ignored for the status bar and where there is no scrim.
   */
  scrim?: boolean;
}

export interface SystemBarStyle {
  /** The bar with the clock, at the top. */
  statusBar?: SystemBarAppearance;
  /** The bar with Back and Home, or the gesture handle. */
  navigationBar?: SystemBarAppearance;
}

export interface SystemBarsPort {
  /** Apply the style; the returned function restores the previous one. */
  apply(style: SystemBarStyle): () => void;
  /**
   * Runs `change` (a restore, then usually an apply) as one update, so a bar
   * the change shows and hides again is left as it is. A host whose bars
   * animate on every show or hide (Android) provides it. Optional.
   */
  batch?(change: () => void): void;
}

/**
 * A file to share: its `path` on a native host, or its `blob` where the host
 * shares from memory (web). A host skips a file it has no way to read.
 */
export interface ShareFile {
  path?: string;
  blob?: Blob;
  name?: string;
  mimeType?: string;
}

export interface ShareOptions {
  title?: string;
  text?: string;
  url?: string;
  files?: readonly ShareFile[];
}

/** `shared` when the OS sheet accepted it, `copied` for the web fallback. */
export type ShareResult = 'shared' | 'copied' | 'dismissed';

export type HapticStyle = 'light' | 'medium' | 'heavy';
/** The outcome a notification feedback reports, as iOS names them. */
export type HapticNotification = 'success' | 'warning' | 'error';
export type OrientationLock = 'portrait' | 'landscape' | 'any';

export interface ClipboardPort {
  readText(): Promise<string>;
  writeText(text: string): Promise<void>;
}

export interface HapticsPort {
  impact(style: HapticStyle): Promise<void>;
  vibrate(milliseconds: number): Promise<void>;
  /**
   * A selection tick. Optional, so a port written before it still fits: the
   * SDK plays `impact('light')` where it is missing.
   */
  selection?(): Promise<void>;
  /**
   * The feedback for an outcome. Optional: the SDK plays `impact('heavy')` for
   * an error and `impact('medium')` otherwise where it is missing.
   */
  notification?(type: HapticNotification): Promise<void>;
}

export interface SharePort {
  share(options: ShareOptions): Promise<ShareResult>;
}

export interface DeviceInfoPort {
  get(): Promise<DeviceInfo>;
}

export interface BatteryPort {
  /** Undefined when the device has no battery to report. */
  get(): Promise<BatteryState | undefined>;
  /**
   * Calls `listener` whenever the level or charging state changes, until the
   * returned function is called. Hosts that only report on request omit it;
   * nothing polls.
   */
  subscribe?(listener: (state: BatteryState | undefined) => void): () => void;
}

export interface MemoryPort {
  get(): DeviceMemoryInfo;
  /**
   * Calls `listener` when the system asks the app to free memory:
   * `critical` when it will end the app otherwise (iOS's memory warning),
   * `moderate` for an earlier request. Registered with the system only while
   * subscribed; returns the function that stops listening. A host whose
   * system sends no such event leaves this out.
   */
  subscribe?(listener: (pressure: MemoryPressure) => void): () => void;
}

export interface KeepAwakePort {
  set(active: boolean): Promise<void>;
}

export interface OpenExternalPort {
  open(url: string): Promise<void>;
}

export interface OrientationPort {
  lock(orientation: OrientationLock): Promise<void>;
}

export interface AppReviewPort {
  request(): Promise<boolean>;
}

declare module './registry.js' {
  interface ServiceProviders {
    clipboard: ClipboardPort;
    share: SharePort;
    haptics: HapticsPort;
    deviceInfo: DeviceInfoPort;
    battery: BatteryPort;
    memory: MemoryPort;
    keepAwake: KeepAwakePort;
    openExternal: OpenExternalPort;
    orientation: OrientationPort;
    systemBars: SystemBarsPort;
    appReview: AppReviewPort;
  }
}

let appVersion: string | undefined;

/** Record the app version reported by `deviceInfo()`. */
export function setAppVersion(version: string | undefined): void {
  appVersion = version;
}

export async function readClipboard(): Promise<string> {
  return withService('clipboard', (port) => port.readText());
}

export async function writeClipboard(text: string): Promise<void> {
  return withService('clipboard', (port) => port.writeText(text));
}

/**
 * Open the platform share sheet. Where there is no share service, or it
 * reports that it cannot share here (most desktop browsers), the payload is
 * copied to the clipboard and the result is `copied` — the same graceful
 * fallback used by Capacitor.
 */
export async function share(options: ShareOptions): Promise<ShareResult> {
  if (serviceAvailable('share') === 'available') {
    try {
      // No tick before the port where it is already there, and none before
      // the copy below when the port refuses at once: the share sheet and the
      // clipboard both need the user's gesture.
      const port = peekService('share') ?? (await loadService('share'));
      return await port.share(options);
    } catch (error) {
      if (!(error instanceof CapabilityError)) throw error;
    }
  }
  const fallback = [options.title, options.text, options.url]
    .filter(Boolean)
    .join('\n');
  await writeClipboard(fallback);
  return 'copied';
}

/** Short physical feedback. A silent no-op on targets without haptics. */
export async function impact(style: HapticStyle = 'medium'): Promise<void> {
  if (serviceAvailable('haptics') === 'unavailable') return;
  return withService('haptics', (port) => port.impact(style));
}

/**
 * The tick for a changed selection (a picker value, a toggled option), as
 * iOS's `UISelectionFeedbackGenerator`. A silent no-op without haptics.
 */
export async function selectionFeedback(): Promise<void> {
  if (serviceAvailable('haptics') === 'unavailable') return;
  return withService('haptics', (port) =>
    port.selection ? port.selection() : port.impact('light'),
  );
}

/**
 * The feedback for a task's outcome, as iOS's
 * `UINotificationFeedbackGenerator`. A silent no-op without haptics.
 */
export async function notificationFeedback(
  type: HapticNotification,
): Promise<void> {
  if (serviceAvailable('haptics') === 'unavailable') return;
  return withService('haptics', (port) =>
    port.notification
      ? port.notification(type)
      : port.impact(type === 'error' ? 'heavy' : 'medium'),
  );
}

/** Vibration pattern in milliseconds, as in the Vibration API. */
export async function vibrate(milliseconds = 20): Promise<void> {
  if (serviceAvailable('haptics') === 'unavailable') return;
  return withService('haptics', (port) => port.vibrate(milliseconds));
}

/** What the host reports about the device, plus the app version. */
export async function deviceInfo(): Promise<DeviceInfo> {
  const info = await withService('deviceInfo', (port) => port.get());
  return appVersion
    ? { ...info, appVersion: info.appVersion ?? appVersion }
    : info;
}

/**
 * Low-RAM signal for image cache/list window budgets. Android hosts can map
 * `ActivityManager.isLowRamDevice()`; the web host reports
 * `navigator.deviceMemory`. `appLimitMb` is the app's own share where the
 * system states one. A host with no memory service reports no signal.
 */
export function deviceMemory(thresholdGb = 2): DeviceMemoryInfo {
  const info = peekService('memory')?.get();
  return {
    deviceMemoryGb: info?.deviceMemoryGb,
    appLimitMb: info?.appLimitMb,
    lowMemory:
      info !== undefined &&
      (info.lowMemory ||
        (info.deviceMemoryGb !== undefined &&
          info.deviceMemoryGb <= thresholdGb)),
  };
}

/**
 * Calls `listener` each time the system asks the app to free memory, until
 * the returned function is called. The host registers with the system only
 * while something listens. Where the system sends no such request (a
 * browser, desktop), or there is no memory service, the returned function
 * does nothing and `listener` is never called.
 */
export function onMemoryPressure(
  listener: (pressure: MemoryPressure) => void,
): () => void {
  const port = peekService('memory');
  if (port?.subscribe === undefined) return () => {};
  return port.subscribe(listener);
}

/** Battery level/charging state, or `undefined` when the host has no API. */
export async function batteryState(): Promise<BatteryState | undefined> {
  if (serviceAvailable('battery') === 'unavailable') return undefined;
  return withService('battery', (port) => port.get());
}

/**
 * Keep the screen awake (video playback, recipes, dashboards). Mirrors Expo
 * `KeepAwake` / the Screen Wake Lock API. Repeated calls are reference-free:
 * `true` acquires once, `false` releases.
 */
export async function keepAwake(active: boolean): Promise<void> {
  return withService('keepAwake', (port) => port.set(active));
}

/** Lock orientation where the host supports it (Expo ScreenOrientation). */
export async function lockOrientation(
  orientation: OrientationLock,
): Promise<void> {
  // Nothing can hold a lock where there is no service, so releasing is done.
  if (
    orientation === 'any' &&
    serviceAvailable('orientation') === 'unavailable'
  )
    return;
  return withService('orientation', (port) => port.lock(orientation));
}

/** What the app has asked of one host's bars, oldest first. */
const barRequests = new WeakMap<
  SystemBarsPort,
  { styles: SystemBarStyle[]; restore?: () => void }
>();

function mergeBars(styles: readonly SystemBarStyle[]): SystemBarStyle {
  const merged: SystemBarStyle = {};
  for (const style of styles)
    for (const bar of ['statusBar', 'navigationBar'] as const) {
      const from = style[bar];
      if (from === undefined) continue;
      const to = (merged[bar] ??= {});
      if (from.content !== undefined) to.content = from.content;
      if (from.color !== undefined) to.color = from.color;
      if (from.hidden !== undefined) to.hidden = from.hidden;
      if (from.scrim !== undefined) to.scrim = from.scrim;
    }
  return merged;
}

/**
 * Style the status and navigation bars: the glyph colour (`content`), the
 * bar's background where the host paints one, and whether the bar is shown.
 * Returns a function that withdraws this style.
 *
 * Styles stack. Each call adds one, a later one wins field by field, and
 * withdrawing any of them, in any order, leaves the bars as the remaining
 * ones ask; with none left the bars are as the host had them. A screen can
 * therefore hide the status bar over an app-wide `content` without knowing
 * about it, and two screens may swap in either order.
 *
 * A target with no bars to style (a TV, a desktop window) does nothing.
 */
export function applySystemBarStyle(style: SystemBarStyle): () => void {
  if (serviceAvailable('systemBars') === 'unavailable') return () => {};
  const port = useService('systemBars');
  let requests = barRequests.get(port);
  if (requests === undefined)
    barRequests.set(port, (requests = { styles: [] }));
  const { styles } = requests;
  const update = () => {
    const restore = requests.restore;
    requests.restore = undefined;
    restore?.();
    if (styles.length > 0) requests.restore = port.apply(mergeBars(styles));
  };
  // Restoring and applying again in one update: a bar both styles hide (a
  // player's status bar as fullscreen ends) is never shown in between.
  const sync = () => (port.batch ? port.batch(update) : update());
  // A copy: this call's own entry, whatever object the caller passed.
  const entry = { ...style };
  styles.push(entry);
  try {
    sync();
  } catch (error) {
    styles.pop();
    throw error;
  }
  return () => {
    const at = styles.indexOf(entry);
    if (at < 0) return;
    styles.splice(at, 1);
    sync();
  };
}

/**
 * What the app asks of the bars at this moment: every applied style, merged.
 * Empty when it has asked for nothing. A host that restyles the bars itself
 * (NativeScript does, when the system theme changes) reads it to keep the
 * app's choice.
 */
export function systemBarStyle(): SystemBarStyle {
  const port = peekService('systemBars');
  return mergeBars((port && barRequests.get(port)?.styles) ?? []);
}

/**
 * Ask the store/host for an in-app review. Returns false when the host has no
 * review flow or declined to show it.
 */
export async function requestAppReview(): Promise<boolean> {
  if (serviceAvailable('appReview') === 'unavailable') return false;
  return withService('appReview', (port) => port.request());
}

/**
 * Open a URL in the system browser / in-app browser. Apps pass an https URL;
 * hosts decide whether to use `Linking.openURL` or an in-app browser tab.
 */
export async function openExternal(url: string): Promise<void> {
  return withService('openExternal', (port) => port.open(url));
}
