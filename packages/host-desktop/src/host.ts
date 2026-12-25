// The desktop host: what the platform needs to run one Solid scene in the
// native runtime's window. `startApp(desktopHost(), App, { fonts })` is an
// app's whole start, as with the web host.
import {
  RendererMain,
  type RendererMainSettings,
} from '@solid-multiplatform/renderer';
import { setDefaultPlatform } from '@solid-multiplatform/renderer/platform';
import type { SceneRenderer } from '@solid-multiplatform/renderer/contracts';
import { bindColorScheme, getRenderer } from '@solid-multiplatform/platform';
// The WebGL backend's default effects (rounded corners, borders, shadows,
// gradients) are shaders an app must otherwise register itself.
import { registerDefaultShaders } from '@solid-multiplatform/platform/shaders';
import type { KeyEventTarget } from '@solid-multiplatform/platform';
import {
  createMemoryHistory,
  type Disposer,
  type HostContext,
  type HostDefinition,
  type WindowChrome,
} from '@solid-multiplatform/platform/host';
import { createBackDispatcher } from '@solid-multiplatform/platform/shortcuts';
import {
  notifyChromeStateChange,
  setChromeRegionSink,
} from '@solid-multiplatform/platform/chrome';
import type { InputKind } from '@solid-multiplatform/platform/capabilities';
import { installServices } from '@solid-multiplatform/platform/services';
import {
  updateViewport,
  zeroInsets,
} from '@solid-multiplatform/platform/viewport';
import { backKeys } from './back.js';
import { desktopEditors } from './editor.js';
import { onNative } from './events.js';
import type { FieldStyle } from './field.jsx';
import { KeySource, keyboardEvent } from './keys.js';
import { DesktopPlatform, windowMetrics } from './platform.js';
import { desktopPointers } from './pointer.js';
import { desktopSemantics } from './semantics.js';
import { primaryModifier } from './services/device.js';
import { desktopServices } from './services/manifest.js';
import { reportReducedMotion } from './services/preferences.js';
import {
  configureHttpCache,
  type HttpCacheOptions,
} from './services/request.js';

export interface DesktopHostOptions {
  /**
   * The app's id, as in `com.example.player`: letters, digits, `.`, `_` and
   * `-`. It names the app's settings file and its directories, and so keeps
   * them apart from other apps'. Defaults to `app`.
   */
  id?: string;
  /** The app's version, as `deviceInfo()` reports it. */
  version?: string;
  /** The window's title. */
  title?: string;
  /** How text fields look. */
  field?: FieldStyle;
  /**
   * The HTTP cache of `fetch` and of the images and files the app loads
   * over http(s): its budgets in bytes (32 MB in memory, 256 MB on disk by
   * default), or `false` for none. The disk tier lives in the app's cache
   * directory, named by `id`.
   */
  httpCache?: HttpCacheOptions;
}

/** The window an app draws in, as the scene sees it. */
export interface DesktopSurface {
  /** Scene units. */
  readonly width: number;
  readonly height: number;
  /** Pixels per scene unit. */
  readonly scale: number;
  setTitle(title: string): void;
  /**
   * The smallest the window can be made, in scene units at any display
   * scale; 0 by 0 removes it. Set before start with `desktop.window` in the
   * app's config, which the window has from its first frame.
   */
  setMinimumSize(width: number, height: number): void;
}

const surface: DesktopSurface = {
  get width() {
    return windowMetrics().width;
  },
  get height() {
    return windowMetrics().height;
  },
  get scale() {
    return windowMetrics().scale;
  },
  setTitle: (title) => __solid.window!.setTitle(title),
  setMinimumSize: (width, height) =>
    __solid.window!.setMinimumSize(width, height),
};

type CloseListener = () => boolean | void;

/**
 * The window's title bar, over the runtime's `__solid.window.chrome`. Its
 * mode is what the runtime started with; if a borderless window or its hit
 * test could not be made, the runtime says `native`. `closing` holds the
 * app's close listeners.
 */
function windowChrome(closing: CloseListener[]): WindowChrome | undefined {
  const native = __solid.window?.chrome;
  if (native === undefined) return undefined;
  return {
    get os() {
      return native.os;
    },
    get mode() {
      return native.mode;
    },
    get hitTestInstalled() {
      return native.hitTestInstalled;
    },
    state: () => native.state(),
    minimize: () => native.minimize(),
    toggleMaximized: () => native.toggleMaximized(),
    setFullscreen: (fullscreen) => native.setFullscreen(fullscreen),
    requestClose: () => native.requestClose(),
    showSystemMenu: (x, y) => native.showSystemMenu(x, y),
    onCloseRequest(listener) {
      closing.push(listener);
      return () => {
        const at = closing.indexOf(listener);
        if (at !== -1) closing.splice(at, 1);
      };
    },
  };
}

/**
 * Whether the app keeps the window open: every close listener is asked, and
 * any that returns false keeps it. One that throws does not: the user asked
 * to close.
 */
function closeRefused(closing: readonly CloseListener[]): boolean {
  let refused = false;
  for (const listener of [...closing]) {
    try {
      if (listener() === false) refused = true;
    } catch (error) {
      console.error('Uncaught in a close listener:', error);
    }
  }
  return refused;
}

/** The system's motion preference as last read; false until it answers. */
let reducedMotion = false;

function applyWindowSize(): void {
  const { width, height, scale } = windowMetrics();
  updateViewport({
    width,
    height,
    scale,
    // A desktop window has no cutouts or bars inside it and no on-screen
    // keyboard.
    safeArea: zeroInsets,
    keyboardInset: 0,
    reducedMotion,
  });
}

/**
 * Reads the system's motion preference off the JavaScript thread and puts
 * it in the viewport when it changed. The app starts with the answer the
 * runtime asked for as it opened the window; this asks again when the
 * window gains focus or the system's theme changes (where a changed setting
 * can show), and as the app starts when that first answer was late; nothing
 * watches in between. One question is in flight at a time: one asked
 * meanwhile is asked once more after it.
 */
function motionReader(): { read(): void; stop(): void } {
  let reading = false;
  let again = false;
  let stopped = false;
  const read = (): void => {
    if (stopped) return;
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    __solid.system.reducedMotion((error, reduced) => {
      reading = false;
      if (stopped) return;
      if (
        error === null &&
        reduced !== undefined &&
        reduced !== reducedMotion
      ) {
        reducedMotion = reduced;
        applyWindowSize();
        reportReducedMotion(reduced);
      }
      if (again) {
        again = false;
        read();
      }
    });
  };
  return {
    read,
    stop: () => {
      stopped = true;
    },
  };
}

/**
 * Runs `run` in the window and returns what ends it: the app's disposer,
 * then the host's own. Closing the window calls it and ends the process,
 * unless a listener of `chrome.onCloseRequest` keeps the window open; the
 * system ending the app (a signal, the session) always does. The context
 * has `semantics` where the runtime can tell assistive technology, an
 * in-memory `history`, and the `back` dispatcher that the mouse's back
 * button, Alt+Left (Cmd+[ on macOS) and a Back key deliver to.
 */
export function launchDesktop(
  options: DesktopHostOptions,
  run: (context: HostContext<DesktopSurface>) => Disposer,
): Disposer {
  // Before anything reads the window: a run without one stops here.
  const metrics = windowMetrics();
  void metrics;
  setDefaultPlatform(DesktopPlatform);
  if (options.title !== undefined) surface.setTitle(options.title);

  const closing: CloseListener[] = [];
  const chrome = windowChrome(closing);
  // Where the scene's title bar publishes what it measured. A host without a
  // window (or one whose runtime has no chrome) leaves it unset.
  const nativeChrome = __solid.window?.chrome;
  if (nativeChrome !== undefined) {
    setChromeRegionSink((regions) => nativeChrome.regions(regions));
  }
  const keys = new KeySource();
  const id = options.id ?? 'app';
  // Before anything is requested; it reads nothing until then.
  configureHttpCache(id, options.httpCache);
  // First: the colour scheme binding below reads its service.
  const removeServices = installServices(
    desktopServices({
      id,
      name: options.title,
      version: options.version,
      keys: keys as unknown as EventTarget,
    }),
  );
  // Before the app runs: its layout reads the viewport from its first line,
  // and an app that animates its way in reads the motion preference there.
  // A system that had not answered by now is asked again, and the
  // preference follows when it does.
  const motionAtStart = __solid.system.reducedMotion();
  reducedMotion = motionAtStart ?? false;
  if (motionAtStart !== undefined) reportReducedMotion(motionAtStart);
  applyWindowSize();
  const motion = motionReader();
  if (motionAtStart === undefined) motion.read();
  const stopScheme = bindColorScheme();
  const editors = desktopEditors(primaryModifier(), options.field);
  // Nothing native starts for it until the app registers a node.
  const semantics = desktopSemantics();
  // The router's stack: a desktop window has no browser history. Back
  // comes from the window's affordances below; at the root it does nothing,
  // since closing the window is what ends a desktop app.
  const history = createMemoryHistory();
  const back = createBackDispatcher();
  const backKey = backKeys(back, __solid.window!.chrome.os);

  let stopped = false;
  let stopApp: Disposer | undefined;
  const key = (native: SolidInputEvent): void => {
    const event = keyboardEvent(native);
    // Back's keys before anything else, as a browser's are.
    if (
      native.type === 'keydown' ? backKey.keydown(event) : backKey.keyup(event)
    )
      return;
    // A field that has the keyboard hears keys first, as an <input> does.
    if (!editors.handleKey(event)) keys.dispatchEvent(event);
  };
  // The app is disposed of, then the process ends.
  const end = (): void => {
    try {
      stop();
    } finally {
      __solid.exit(0);
    }
  };
  const stops = [
    onNative('keydown', key),
    onNative('keyup', key),
    onNative('resize', applyWindowSize),
    // Focus, minimise, maximise, fullscreen: the scene reads the snapshot
    // the runtime updated from the same event; no polling. Focus arrives as
    // its own pair of events, the rest as `windowstate`.
    onNative('focus', notifyChromeStateChange),
    onNative('blur', notifyChromeStateChange),
    onNative('windowstate', notifyChromeStateChange),
    // Where a changed motion setting can show.
    onNative('focus', motion.read),
    onNative('theme', motion.read),
    // The window system dropped the window's contents: draw them again.
    onNative('expose', () =>
      (getRenderer() as SceneRenderer | undefined)?.requestRender(),
    ),
    // The mouse's back button (X1), on its release as browsers act on it.
    onNative('pointerup', (event) => {
      if (event.pointerType === 'mouse' && event.button === 3) back.handle();
    }),
    // The user, or the app's own title bar, asked to close the window: the
    // app may keep it open.
    onNative('close', () => {
      if (!closeRefused(closing)) end();
    }),
    // The system ends the app (a signal, the session ending, the macOS
    // app menu's Quit): nothing can refuse it.
    onNative('quit', end),
  ];
  const release = (): void => {
    motion.stop();
    for (const stopListening of stops) stopListening();
    setChromeRegionSink(undefined);
    semantics?.dispose();
    editors.dispose();
    stopScheme();
    removeServices();
  };
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    try {
      stopApp?.();
    } finally {
      release();
    }
  };

  try {
    stopApp = run({
      target: 'desktop',
      surface,
      native: surface,
      keys: keys as unknown as KeyEventTarget,
      // Listens for nothing until the app is mounted with it.
      pointer: desktopPointers(),
      text: editors,
      history,
      back,
      ...(semantics === undefined ? {} : { semantics }),
      ...(chrome === undefined ? {} : { chrome }),
      createRenderer: (settings) => {
        // The second argument names a page element on the web; the adapter
        // draws in the window whatever it is.
        const renderer = new RendererMain(
          settings as RendererMainSettings,
          'app',
        );
        registerDefaultShaders(renderer);
        return renderer;
      },
    });
  } catch (error) {
    stopped = true;
    release();
    throw error;
  }
  return stop;
}

/**
 * The desktop host. Keyboard and mouse always; touch when a touch device is
 * attached as the app starts.
 */
export function desktopHost(
  options: DesktopHostOptions = {},
): HostDefinition<DesktopSurface> {
  return {
    target: 'desktop',
    get capabilities() {
      const inputs: InputKind[] = ['keyboard', 'mouse'];
      if (__solid.window?.hasTouch()) inputs.push('touch');
      return { inputs };
    },
    launch(run) {
      // Nothing is returned: the window ends the app, not the caller.
      launchDesktop(options, run);
    },
  };
}
