/**
 * The services entry point for hosts and apps: the registry functions, and the
 * ports of the application services every host may provide (storage,
 * lifecycle, connectivity, links, notifications, push, background jobs and
 * network requests).
 *
 * A host installs providers with `installServices`; an app reads a service
 * with `loadService('settings')`, or `useService` where it cannot wait.
 */
import { peekService } from './registry.js';

export {
  CapabilityError,
  installServices,
  installedServices,
  loadService,
  peekService,
  resetServices,
  serviceAvailable,
  useService,
  type Availability,
  type ProviderMap,
  type ServiceName,
  type ServiceProvider,
  type ServiceProviders,
} from './registry.js';

export type Permission = 'granted' | 'denied' | 'prompt' | 'unavailable';
export interface Store {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}
export interface NotificationMessage {
  title: string;
  body?: string;
  id?: string;
  data?: Record<string, string>;
}
export interface LifecyclePort {
  active(): boolean;
  subscribe(listener: (active: boolean) => void): () => void;
}
/** The link the device uses to reach the network. */
export type ConnectionType =
  | 'wifi'
  | 'cellular'
  | 'ethernet'
  | 'other'
  | 'none';

/**
 * What the system says about the network in use, for choosing how much to
 * download (image sizes, stream quality, prefetching). Use less when any of
 * `metered`, `saveData` or `constrained` is true. A field the system does
 * not report is absent: absent is unknown, never false.
 */
export interface ConnectionQuality {
  /**
   * The network may charge by use: Android's metered networks (mobile data,
   * a hotspot, a Wi-Fi the user marked), iOS's expensive paths (cellular,
   * a personal hotspot).
   */
  metered?: boolean;
  /**
   * The user asked apps to use less data: Android's Data Saver, iOS's Low
   * Data Mode, the browser's Save-Data. Roku has no such setting: false.
   */
  saveData?: boolean;
  /**
   * The link is limited: iOS's Low Data Mode (Apple's constrained path), a
   * browser's effective type of 2G or slower.
   */
  constrained?: boolean;
  type?: ConnectionType;
}

export interface ConnectivityPort {
  online(): boolean;
  /**
   * What the system says about the network in use; undefined while the host
   * does not know. Hosts without such information leave this out.
   */
  quality?(): ConnectionQuality | undefined;
  /**
   * Calls `listener` with `online()` when reachability changes, and when the
   * quality does (with the same `online` value), until the returned function
   * is called. The host listens to the system only while subscribed.
   */
  subscribe(listener: (online: boolean) => void): () => void;
}
export interface LinksPort {
  initial(): string | null;
  subscribe(listener: (link: string) => void): () => void;
}
export interface NotificationsPort {
  permission(): Promise<Permission>;
  request(): Promise<Permission>;
  show(value: NotificationMessage): Promise<void>;
}
export interface PushPort {
  register(publicKey: string): Promise<unknown>;
  unregister(): Promise<void>;
}
export interface JobsPort {
  schedule(id: string): Promise<void>;
}
/** `fetch`'s options, and the request's deadline. */
export interface RequestOptions extends RequestInit {
  /**
   * The most the whole request may take, body included, in milliseconds.
   * Default 30 000; `Infinity` sets none. Past it the request rejects with
   * an error named `TimeoutError`.
   */
  timeoutMs?: number;
}

/**
 * HTTP requests with the same behaviour on every host (`request` in
 * `./network.ts`, and docs/services.md "Network requests"): a deadline,
 * cancellation through `signal`, the redirect and cache modes, a response
 * that arrives whole. Hosts make the port with `boundedFetch`.
 */
export interface RequestPort {
  fetch(input: RequestInfo | URL, init?: RequestOptions): Promise<Response>;
}

declare module './registry.js' {
  interface ServiceProviders {
    settings: Store;
    secureStorage: Store;
    lifecycle: LifecyclePort;
    connectivity: ConnectivityPort;
    links: LinksPort;
    notifications: NotificationsPort;
    push: PushPort;
    jobs: JobsPort;
    request: RequestPort;
  }
}

/**
 * What the system says about the network in use: metered, Data Saver or a
 * constrained link, and the link's type. Undefined where the host has no
 * connectivity service, its system does not say, or it does not know yet;
 * the connectivity service's subscribers are called when it changes.
 */
export function connectionQuality(): ConnectionQuality | undefined {
  return peekService('connectivity')?.quality?.();
}

export function subscribeEvent(
  target: EventTarget,
  type: string,
  listener: EventListener,
) {
  target.addEventListener(type, listener);
  return () => target.removeEventListener(type, listener);
}
