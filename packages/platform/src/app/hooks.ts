/**
 * Hooks an app calls instead of taking the host, plugins and services as
 * props. The service hooks subscribe while the calling component is mounted
 * and report `undefined` on a host without the service; none of them throws.
 */
import { createSignal, onCleanup, useContext, type Accessor } from 'solid-js';
import {
  useCapabilities,
  type PlatformCapabilities,
  type PlatformTarget,
} from '../sdk/capabilities.js';
import type { BatteryState } from '../sdk/device.js';
import type { WindowChrome } from '../sdk/chrome.js';
import { locale } from '../sdk/i18n.js';
import {
  loadService,
  peekService,
  serviceAvailable,
  type ServiceName,
  type ServiceProviders,
} from '../sdk/registry.js';
// The ports `useConnectivity` and `useLifecycle` read are declared here.
import type {} from '../sdk/services.js';
import {
  bindColorScheme,
  useColorScheme as rawColorScheme,
  type ColorScheme,
} from '../sdk/theme.jsx';
import { viewport } from '../sdk/viewport.js';
import { AppScope, HostScope, type DesignSize } from './context.js';

export interface HostInfo {
  /** The target the app was built for, such as `web` or `android-tv`. */
  readonly target: PlatformTarget;
  /** What the host declares it can do: inputs, colour scheme, focus visibility. */
  readonly capabilities: PlatformCapabilities;
  /** The host's native root (a view, a window), where the target has one. */
  readonly native: unknown;
  /** The window's title bar, where the host has one: the desktop target. */
  readonly chrome?: WindowChrome;
}

/** The host the app runs on. */
export function useHost(): HostInfo {
  const scope = useContext(HostScope);
  return {
    get target() {
      return scope?.target ?? useCapabilities().target;
    },
    get capabilities() {
      return useCapabilities();
    },
    native: scope?.native,
    get chrome() {
      return scope?.chrome;
    },
  };
}

/** The project's plugins built for this target, by name. */
export function usePlugins<T = unknown>(): Record<string, T> {
  return (useContext(AppScope)?.plugins ?? {}) as Record<string, T>;
}

/** One plugin, or `undefined` when it is not built for this target. */
export function usePlugin<T = unknown>(name: string): T | undefined {
  return usePlugins<T>()[name];
}

/** The viewport: size, scale, safe area and keyboard inset. Reactive. */
export const useViewport = viewport;

/**
 * The design space `Screen` scales to the viewport (the project's
 * `app.designSize`, which the generated entry passes on TV targets), or
 * `undefined` where screens lay out in the viewport's own units. With the
 * viewport's scale it says how many device pixels a design unit covers,
 * which is what an image request is sized by.
 */
export function useDesignSize(): DesignSize | undefined {
  return useContext(AppScope)?.designSize;
}

/**
 * Where the target serves the app's media: its `assets/media` folder, which
 * the build stages beside the fonts (`./media` on browsers and the desktop,
 * `file:///app/media` on Android and iOS, `pkg:/media` on Roku). `./media`
 * for an app started without the generated entry.
 */
export function useMediaBase(): string {
  return useContext(AppScope)?.media ?? './media';
}

/** True when the host provides the service: `if (available('share')) …`. */
export function available(name: ServiceName): boolean {
  return serviceAvailable(name) === 'available';
}

/**
 * A value a service reports, kept current while the caller is mounted.
 * `undefined` when the host has no such service or it failed to start.
 */
function watch<K extends ServiceName, T>(
  name: K,
  start: (
    port: ServiceProviders[K],
    set: (value: T | undefined) => void,
  ) => (() => void) | void,
): Accessor<T | undefined> {
  const [value, setValue] = createSignal<T | undefined>(undefined);
  if (!available(name)) return value;
  let mounted = true;
  let stop: (() => void) | void;
  const set = (next: T | undefined) => {
    if (mounted) setValue(() => next);
  };
  const run = (port: ServiceProviders[K]) => {
    if (mounted) stop = start(port, set);
  };
  try {
    const port = peekService(name);
    if (port !== undefined) run(port);
    else loadService(name).then(run, () => {});
  } catch {
    // A provider that cannot start reads as an absent service.
  }
  onCleanup(() => {
    mounted = false;
    stop?.();
  });
  return value;
}

/** Whether the device is online; `undefined` when the host cannot tell. */
export function useConnectivity(): Accessor<boolean | undefined> {
  return watch('connectivity', (port, set) => {
    set(port.online());
    return port.subscribe(set);
  });
}

/** Whether the app is in the foreground; `undefined` when the host cannot tell. */
export function useLifecycle(): Accessor<boolean | undefined> {
  return watch('lifecycle', (port, set) => {
    set(port.active());
    return port.subscribe(set);
  });
}

/**
 * The battery level and charging state, kept current while the caller is
 * mounted on a host that reports changes, and read once on a host that only
 * answers on request (nothing polls). `undefined` without a battery.
 */
export function useBattery(): Accessor<BatteryState | undefined> {
  return watch('battery', (port, set) => {
    void port.get().then(set, () => {});
    return port.subscribe?.(set);
  });
}

/**
 * The system's light or dark appearance, followed while the caller is
 * mounted. `light` on a host that does not report one.
 *
 * The package root exports a name of the same spelling as the raw accessor
 * itself; `/app`'s hook returns an accessor and binds the host service for
 * the caller's lifetime. Import `deviceColorScheme` when the raw accessor is
 * what you want.
 */
export function useColorScheme(): Accessor<ColorScheme> {
  onCleanup(bindColorScheme());
  return rawColorScheme;
}

/**
 * The reactive device colour scheme, without binding the service. The same
 * accessor as the package root's `useColorScheme`; named separately here so
 * it cannot be confused with `/app`'s hook.
 */
export const deviceColorScheme: Accessor<ColorScheme> = rawColorScheme;

/** The app's current locale as a BCP 47 tag. */
export function useLocale(): Accessor<string> {
  return locale;
}
