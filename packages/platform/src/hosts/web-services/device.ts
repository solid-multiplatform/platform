/**
 * The browser's device and application services that can wait for their code.
 * Loaded on first use of any of them (see ./device.manifest.ts); nothing here
 * runs at import. The ones a browser allows only inside a user gesture are in
 * ./device.sync.ts instead.
 *
 * Every port reads its browser API when an operation is called, never when the
 * port is built.
 */
import type {
  BatteryPort,
  DeviceInfoPort,
  HapticsPort,
} from '../../sdk/device.js';
import {
  subscribeEvent,
  type ConnectivityPort,
  type JobsPort,
  type LifecyclePort,
  type LinksPort,
  type PushPort,
  type RequestOptions,
  type RequestPort,
  type Store,
} from '../../sdk/services.js';
import { boundedFetch, wholeResponse } from '../../sdk/network.js';
import { subscribeLocationMoves } from '../web-history.js';

// The web host installs haptics only where `navigator.vibrate` exists
// (./device.manifest.ts); a host that installs it anyway gets a no-op.
const vibrateWeb = (milliseconds: number): void => {
  if (typeof navigator.vibrate === 'function') navigator.vibrate(milliseconds);
};

export const haptics: HapticsPort = {
  async impact(style) {
    vibrateWeb(style === 'light' ? 10 : style === 'heavy' ? 35 : 20);
  },
  async vibrate(milliseconds) {
    vibrateWeb(milliseconds);
  },
};

export const deviceInfo: DeviceInfoPort = {
  async get() {
    return {
      platform: 'web',
      model: navigator.userAgent,
      userAgent: navigator.userAgent,
    };
  },
};

interface BatteryManagerLike {
  level: number;
  charging: boolean;
  addEventListener?(type: string, listener: () => void): void;
  removeEventListener?(type: string, listener: () => void): void;
}

const batteryManager = (): Promise<BatteryManagerLike> | undefined => {
  const nav = navigator as {
    getBattery?(): Promise<BatteryManagerLike>;
  };
  return typeof nav.getBattery === 'function' ? nav.getBattery() : undefined;
};

const stateOf = (battery: BatteryManagerLike) => ({
  level: battery.level,
  charging: battery.charging,
});

export const battery: BatteryPort = {
  async get() {
    const pending = batteryManager();
    return pending ? stateOf(await pending) : undefined;
  },
  subscribe(listener) {
    const pending = batteryManager();
    if (!pending) return () => {};
    let disposed = false;
    let stop = () => {};
    void pending.then(
      (manager) => {
        if (disposed) return;
        const update = () => listener(stateOf(manager));
        for (const type of ['levelchange', 'chargingchange'])
          manager.addEventListener?.(type, update);
        stop = () => {
          for (const type of ['levelchange', 'chargingchange'])
            manager.removeEventListener?.(type, update);
        };
      },
      () => {},
    );
    return () => {
      disposed = true;
      stop();
    };
  },
};

/**
 * The browser's fetch, the body read to its end before the response is
 * given: the deadline and the signal of `boundedFetch` then cover the whole
 * transfer, as on the hosts whose transports deliver a body whole, and a
 * body that stalls after its headers cannot hang the app.
 */
async function wholeFetch(
  input: RequestInfo | URL,
  { timeoutMs: _deadline, ...init }: RequestOptions,
): Promise<Response> {
  const response = await fetch(input, init);
  // An opaque response has no body to read, and a status (0) no Response
  // can be made with; a response without a body cannot stall.
  if (
    response.body === null ||
    response.type === 'opaque' ||
    response.type === 'opaqueredirect'
  )
    return response;
  return wholeResponse(await response.arrayBuffer(), response);
}

export const request: RequestPort = { fetch: boundedFetch(wholeFetch) };

/** `localStorage` under the application's namespace. */
export function settings(namespace: string): Store {
  const key = (name: string) => namespace + ':' + name;
  return {
    async get(name) {
      return localStorage.getItem(key(name));
    },
    async set(name, value) {
      localStorage.setItem(key(name), value);
    },
    async remove(name) {
      localStorage.removeItem(key(name));
    },
  };
}

const onWindow = (events: string[], listener: () => void) => {
  const releases = events.map((type) => subscribeEvent(window, type, listener));
  return () => releases.forEach((release) => release());
};

export const lifecycle: LifecyclePort = {
  active: () => !document.hidden,
  subscribe: (listener) =>
    subscribeEvent(document, 'visibilitychange', () =>
      listener(!document.hidden),
    ),
};

/** One link per move of the location: a hash Back raises two events. */
export const links: LinksPort = {
  initial: () => location.href,
  subscribe: (listener) =>
    subscribeLocationMoves(() => listener(location.href)),
};

export const connectivity: ConnectivityPort = {
  online: () => navigator.onLine,
  subscribe: (listener) =>
    onWindow(['online', 'offline'], () => listener(navigator.onLine)),
};

export function push(worker: ServiceWorkerRegistration): PushPort {
  return {
    async register(publicKey) {
      const existing = await worker.pushManager.getSubscription();
      const bytes = Uint8Array.from(
        atob(publicKey.replace(/-/g, '+').replace(/_/g, '/')),
        (c) => c.charCodeAt(0),
      );
      if (existing) {
        const previous = existing.options.applicationServerKey;
        if (
          previous &&
          bytes.length === previous.byteLength &&
          bytes.every((v, i) => v === new Uint8Array(previous)[i])
        )
          return existing.toJSON();
        throw new Error('Push subscription uses another application key');
      }
      return (
        await worker.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: bytes,
        })
      ).toJSON();
    },
    async unregister() {
      const subscription = await worker.pushManager.getSubscription();
      if (subscription && !(await subscription.unsubscribe()))
        throw new Error('Push unsubscribe failed');
    },
  };
}

/** Background Sync: Chromium only, so the caller checks for `worker.sync`. */
export function jobs(sync: { register(tag: string): Promise<void> }): JobsPort {
  return { schedule: (id) => sync.register(id) };
}
