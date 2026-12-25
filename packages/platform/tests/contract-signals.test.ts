// Memory pressure and connection quality, the signals an image-heavy app
// sizes its caches and picks its image quality by (services-matrix-01, -09),
// and the Roku host's connectivity seed and lifecycle (services-matrix-v03,
// -25). Each provider runs against a stand-in for its system and must
// register with it only while something listens.
import * as v from 'vitest';
import { vi } from 'vitest';
import {
  memory as androidMemory,
  trimPressure,
} from '../hosts/nativescript/providers/android/memory.js';
import { connectivity as androidConnectivity } from '../hosts/nativescript/providers/android/connectivity.js';
import type { AndroidApp } from '../hosts/nativescript/providers/android/runtime.js';
import { connectivity as appleConnectivity } from '../hosts/nativescript/providers/apple/connectivity.js';
import { memory as appleMemory } from '../hosts/nativescript/providers/apple/memory.js';
import { createKeySource } from '../hosts/roku/keys.js';
import { memoryPressure, rokuServices } from '../hosts/roku/services.js';
import { setTaskRoot } from '../hosts/roku/worker-task.js';
import {
  connectivity as webConnectivity,
  memory as webMemory,
} from '../src/hosts/web-services/device.sync.js';
import {
  deviceMemory,
  onMemoryPressure,
  type MemoryPort,
  type MemoryPressure,
} from '../src/sdk/device.js';
import {
  connectionQuality,
  installServices,
  type ConnectionQuality,
  type ConnectivityPort,
  type LifecyclePort,
} from '../src/sdk/services.js';

const rokuManifest = vi.hoisted(() => ({
  values: {} as Record<string, string>,
}));
vi.mock('@roku-sdk/rsg-ts/runtime', () => ({
  getAppInfo: () => ({
    getManifestValue: (key: string) => rokuManifest.values[key] ?? '',
  }),
  getDeviceInfo: () => undefined,
  getRegistry: () => Promise.reject(new Error('no registry in this test')),
}));

// The unit project shares one registry between files: remove this file's.
let removeServices: (() => void) | undefined;
v.afterEach(() => {
  removeServices?.();
  removeServices = undefined;
  setTaskRoot(undefined);
  rokuManifest.values = {};
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

v.describe('the SDK functions', () => {
  v.it('onMemoryPressure does nothing without a pressure event', () => {
    const listener = vi.fn();
    // No memory service.
    onMemoryPressure(listener)();
    // A memory service whose system sends no such event (the browser's).
    removeServices = installServices({ memory: webMemory });
    v.expect(webMemory.subscribe).toBeUndefined();
    const stop = onMemoryPressure(listener);
    v.expect(stop).toBeTypeOf('function');
    stop();
    v.expect(listener).not.toHaveBeenCalled();
  });

  v.it("onMemoryPressure passes the port's events on until stopped", () => {
    let emit: ((pressure: MemoryPressure) => void) | undefined;
    const port: MemoryPort = {
      get: () => ({ lowMemory: false }),
      subscribe(listener) {
        emit = listener;
        return () => (emit = undefined);
      },
    };
    removeServices = installServices({ memory: port });
    const seen: MemoryPressure[] = [];
    const stop = onMemoryPressure((pressure) => seen.push(pressure));
    emit!('moderate');
    emit!('critical');
    stop();
    v.expect(emit).toBeUndefined();
    v.expect(seen).toEqual(['moderate', 'critical']);
  });

  v.it("deviceMemory carries the app's limit", () => {
    removeServices = installServices({
      memory: {
        get: () => ({ deviceMemoryGb: 3, appLimitMb: 256, lowMemory: false }),
      },
    });
    v.expect(deviceMemory()).toEqual({
      deviceMemoryGb: 3,
      appLimitMb: 256,
      lowMemory: false,
    });
  });

  v.it(
    "connectionQuality reads the port's quality, undefined without one",
    () => {
      v.expect(connectionQuality()).toBeUndefined();
      const port: ConnectivityPort = {
        online: () => true,
        subscribe: () => () => {},
      };
      removeServices = installServices({ connectivity: port });
      v.expect(connectionQuality()).toBeUndefined();
      port.quality = () => ({
        metered: true,
        saveData: false,
        type: 'cellular',
      });
      v.expect(connectionQuality()).toEqual({
        metered: true,
        saveData: false,
        type: 'cellular',
      });
    },
  );
});

// ---- Android ----

/** The parts of the Android SDK the memory and connectivity providers use. */
function androidDevice(sdk = 35) {
  const capability = {
    NET_CAPABILITY_NOT_METERED: 11,
    NET_CAPABILITY_INTERNET: 12,
    NET_CAPABILITY_TEMPORARILY_NOT_METERED: 25,
    TRANSPORT_CELLULAR: 0,
    TRANSPORT_WIFI: 1,
    TRANSPORT_ETHERNET: 3,
    TRANSPORT_VPN: 4,
  };
  const extend = (implementation: object) =>
    class {
      constructor() {
        Object.assign(this, implementation);
      }
    };
  vi.stubGlobal('android', {
    os: {
      Build: { VERSION: { SDK_INT: sdk } },
      Handler: class {},
      Looper: { getMainLooper: () => ({}) },
    },
    content: {
      Context: {
        ACTIVITY_SERVICE: 'activity',
        CONNECTIVITY_SERVICE: 'connectivity',
        RECEIVER_NOT_EXPORTED: 4,
      },
      ComponentCallbacks2: class {
        constructor(implementation: object) {
          Object.assign(this, implementation);
        }
      },
      BroadcastReceiver: { extend },
      IntentFilter: class {
        constructor(readonly action: string) {}
      },
      pm: { ApplicationInfo: { FLAG_LARGE_HEAP: 0x100000 } },
    },
    app: {
      ActivityManager: {
        MemoryInfo: class {
          totalMem = 0;
          lowMemory = false;
        },
      },
    },
    net: {
      ConnectivityManager: {
        RESTRICT_BACKGROUND_STATUS_DISABLED: 1,
        RESTRICT_BACKGROUND_STATUS_WHITELISTED: 2,
        RESTRICT_BACKGROUND_STATUS_ENABLED: 3,
        ACTION_RESTRICT_BACKGROUND_CHANGED:
          'android.net.conn.RESTRICT_BACKGROUND_CHANGED',
        NetworkCallback: { extend },
      },
      NetworkCapabilities: capability,
      NetworkRequest: {},
    },
  });
  return capability;
}

/** NetworkCapabilities with these capabilities and transports. */
const networkCapabilities = (
  capabilities: number[],
  transports: number[],
): android.net.NetworkCapabilities =>
  ({
    hasCapability: (each: number) => capabilities.includes(each),
    hasTransport: (each: number) => transports.includes(each),
  }) as unknown as android.net.NetworkCapabilities;

v.describe('Android memory', () => {
  function device(flags = 0) {
    androidDevice();
    const registered = new Set<{
      onTrimMemory(level: number): void;
      onLowMemory(): void;
    }>();
    const counts = { register: 0, unregister: 0 };
    const manager = {
      getMemoryInfo(info: { totalMem: number; lowMemory: boolean }) {
        info.totalMem = 4 * 2 ** 30;
        info.lowMemory = false;
      },
      isLowRamDevice: () => false,
      getMemoryClass: () => 256,
      getLargeMemoryClass: () => 512,
    };
    const app = {
      context: {
        getSystemService: () => manager,
        getApplicationInfo: () => ({ flags }),
        registerComponentCallbacks(callbacks: never) {
          counts.register++;
          registered.add(callbacks);
        },
        unregisterComponentCallbacks(callbacks: never) {
          counts.unregister++;
          v.expect(registered.delete(callbacks)).toBe(true);
        },
      },
    } as unknown as AndroidApp;
    return {
      port: androidMemory(app),
      counts,
      trim: (level: number) =>
        registered.forEach((each) => each.onTrimMemory(level)),
      low: () => registered.forEach((each) => each.onLowMemory()),
    };
  }

  v.it('maps each trim level to a pressure', () => {
    // ComponentCallbacks2.TRIM_MEMORY_*.
    const table: [string, number, MemoryPressure | undefined][] = [
      ['RUNNING_MODERATE', 5, 'moderate'],
      ['RUNNING_LOW', 10, 'critical'],
      ['RUNNING_CRITICAL', 15, 'critical'],
      ['UI_HIDDEN', 20, 'moderate'],
      ['BACKGROUND', 40, 'moderate'],
      ['MODERATE', 60, 'moderate'],
      ['COMPLETE', 80, 'critical'],
      ['none', 0, undefined],
    ];
    v.expect(
      table.map(([name, level]) => [name, level, trimPressure(level)]),
    ).toEqual(table);
  });

  v.it(
    'registers one ComponentCallbacks2 from the first subscriber to the last',
    () => {
      const { port, counts, trim, low } = device();
      v.expect(counts).toEqual({ register: 0, unregister: 0 });
      const first: MemoryPressure[] = [];
      const second: MemoryPressure[] = [];
      const stopFirst = port.subscribe!((pressure) => first.push(pressure));
      const stopSecond = port.subscribe!((pressure) => second.push(pressure));
      v.expect(counts).toEqual({ register: 1, unregister: 0 });
      trim(20); // UI_HIDDEN
      trim(0); // not a pressure
      low();
      v.expect(first).toEqual(['moderate', 'critical']);
      stopFirst();
      stopFirst();
      v.expect(counts).toEqual({ register: 1, unregister: 0 });
      trim(80);
      v.expect(first).toEqual(['moderate', 'critical']);
      v.expect(second).toEqual(['moderate', 'critical', 'critical']);
      stopSecond();
      v.expect(counts).toEqual({ register: 1, unregister: 1 });
      // A new subscriber registers again.
      port.subscribe!(() => {})();
      v.expect(counts).toEqual({ register: 2, unregister: 2 });
    },
  );

  v.it("reports the app's memory class as its limit", () => {
    v.expect(device().port.get()).toEqual({
      deviceMemoryGb: 4,
      appLimitMb: 256,
      lowMemory: false,
    });
    // A `largeHeap` app gets the large class.
    v.expect(device(0x100000).port.get().appLimitMb).toBe(512);
  });
});

v.describe('Android connectivity quality', () => {
  function device({
    sdk = 35,
    capabilities = null as android.net.NetworkCapabilities | null,
    restrict = 1,
  } = {}) {
    androidDevice(sdk);
    const state = { capabilities, restrict };
    const network = {};
    const callbacks = new Set<{
      onAvailable(): void;
      onLost(): void;
      onCapabilitiesChanged(
        network: unknown,
        given: android.net.NetworkCapabilities,
      ): void;
    }>();
    const receivers = new Map<{ onReceive(): void }, string>();
    const counts = { callbacks: 0, receivers: 0 };
    const manager = {
      getActiveNetwork: () => (state.capabilities ? network : null),
      getNetworkCapabilities: () => state.capabilities,
      getRestrictBackgroundStatus: () => state.restrict,
      registerDefaultNetworkCallback(callback: never) {
        counts.callbacks++;
        callbacks.add(callback);
      },
      unregisterNetworkCallback(callback: never) {
        v.expect(callbacks.delete(callback)).toBe(true);
      },
    };
    const app = {
      context: {
        getSystemService: () => manager,
        registerReceiver(
          receiver: never,
          filter: { action: string },
          flags?: number,
        ) {
          counts.receivers++;
          // A system broadcast: not exported to other apps from API 33.
          v.expect(flags).toBe(sdk >= 33 ? 4 : undefined);
          receivers.set(receiver, filter.action);
        },
        unregisterReceiver(receiver: never) {
          v.expect(receivers.delete(receiver)).toBe(true);
        },
      },
    } as unknown as AndroidApp;
    return {
      port: androidConnectivity(app),
      state,
      counts,
      live: () => ({ callbacks: callbacks.size, receivers: receivers.size }),
      capabilitiesChanged(next: android.net.NetworkCapabilities) {
        state.capabilities = next;
        callbacks.forEach((each) => each.onCapabilitiesChanged(network, next));
      },
      lost() {
        state.capabilities = null;
        callbacks.forEach((each) => each.onLost());
      },
      /** A default network arrives: available, then its capabilities. */
      available(next: android.net.NetworkCapabilities) {
        state.capabilities = next;
        callbacks.forEach((each) => {
          each.onAvailable();
          each.onCapabilitiesChanged(network, next);
        });
      },
      dataSaver(on: boolean) {
        state.restrict = on ? 3 : 1;
        receivers.forEach((action, each) => {
          v.expect(action).toBe('android.net.conn.RESTRICT_BACKGROUND_CHANGED');
          each.onReceive();
        });
      },
    };
  }

  v.it('reads metered, Data Saver and the transport from the system', () => {
    const c = androidDevice();
    const wifi = networkCapabilities(
      [c.NET_CAPABILITY_INTERNET, c.NET_CAPABILITY_NOT_METERED],
      [c.TRANSPORT_WIFI],
    );
    const cellular = networkCapabilities(
      [c.NET_CAPABILITY_INTERNET],
      [c.TRANSPORT_CELLULAR],
    );
    // A 5G plan the carrier does not count, for now (API 30 and later).
    const unmetered5g = networkCapabilities(
      [c.NET_CAPABILITY_INTERNET, c.NET_CAPABILITY_TEMPORARILY_NOT_METERED],
      [c.TRANSPORT_CELLULAR],
    );
    const ethernet = networkCapabilities(
      [c.NET_CAPABILITY_INTERNET, c.NET_CAPABILITY_NOT_METERED],
      [c.TRANSPORT_ETHERNET],
    );
    const vpn = networkCapabilities(
      [c.NET_CAPABILITY_INTERNET],
      [c.TRANSPORT_VPN],
    );
    const quality = (
      capabilities: android.net.NetworkCapabilities | null,
      options: { sdk?: number; restrict?: number } = {},
    ) => device({ capabilities, ...options }).port.quality!();
    v.expect(quality(wifi)).toEqual({
      metered: false,
      saveData: false,
      type: 'wifi',
    });
    v.expect(quality(cellular, { restrict: 3 })).toEqual({
      metered: true,
      saveData: true,
      type: 'cellular',
    });
    // Exempted from Data Saver by the user: not asked to save.
    v.expect(quality(cellular, { restrict: 2 }).saveData).toBe(false);
    v.expect(quality(unmetered5g).metered).toBe(false);
    v.expect(quality(unmetered5g, { sdk: 29 }).metered).toBe(true);
    v.expect(quality(ethernet).type).toBe('ethernet');
    v.expect(quality(vpn).type).toBe('other');
    v.expect(quality(null)).toEqual({ saveData: false, type: 'none' });
  });

  v.it(
    'tells subscribers of a quality change, listening only while subscribed',
    () => {
      const c = androidDevice();
      const wifi = networkCapabilities(
        [c.NET_CAPABILITY_INTERNET, c.NET_CAPABILITY_NOT_METERED],
        [c.TRANSPORT_WIFI],
      );
      const hotspot = networkCapabilities(
        [c.NET_CAPABILITY_INTERNET],
        [c.TRANSPORT_WIFI],
      );
      const phone = device({ capabilities: wifi });
      v.expect(phone.live()).toEqual({ callbacks: 0, receivers: 0 });
      const seen: [boolean, ConnectionQuality | undefined][] = [];
      const stop = phone.port.subscribe((online) =>
        seen.push([online, phone.port.quality!()]),
      );
      const other = phone.port.subscribe(() => {});
      v.expect(phone.live()).toEqual({ callbacks: 1, receivers: 1 });
      // The same network again (a new signal strength): nothing to tell.
      phone.capabilitiesChanged(wifi);
      v.expect(seen).toEqual([]);
      // The Wi-Fi became metered (a phone's hotspot).
      phone.capabilitiesChanged(hotspot);
      phone.dataSaver(true);
      phone.dataSaver(true);
      v.expect(seen).toEqual([
        [true, { metered: true, saveData: false, type: 'wifi' }],
        [true, { metered: true, saveData: true, type: 'wifi' }],
      ]);
      // Offline and back: one call each, the quality with it.
      seen.length = 0;
      phone.lost();
      phone.available(wifi);
      v.expect(seen).toEqual([
        [false, { saveData: true, type: 'none' }],
        [true, { metered: false, saveData: true, type: 'wifi' }],
      ]);
      stop();
      v.expect(phone.live()).toEqual({ callbacks: 1, receivers: 1 });
      other();
      v.expect(phone.live()).toEqual({ callbacks: 0, receivers: 0 });
      v.expect(phone.counts).toEqual({ callbacks: 1, receivers: 1 });
      // Read from the system again once nothing listens.
      phone.state.restrict = 1;
      v.expect(phone.port.quality!().saveData).toBe(false);
    },
  );

  v.it('reads no Data Saver before API 24, which has none', () => {
    const c = androidDevice(23);
    const phone = device({
      sdk: 23,
      capabilities: networkCapabilities(
        [c.NET_CAPABILITY_INTERNET],
        [c.TRANSPORT_WIFI],
      ),
      restrict: 3,
    });
    v.expect(phone.port.quality!().saveData).toBe(false);
  });
});

// ---- Apple ----

v.describe('Apple connectivity quality', () => {
  interface Path {
    status: number;
    expensive: boolean;
    constrained: boolean;
    interfaces: number[];
  }
  function system() {
    let handler: ((path: Path) => void) | undefined;
    const counts = { started: 0, cancelled: 0 };
    vi.stubGlobal('nw_path_monitor_create', () => ({}));
    vi.stubGlobal('dispatch_get_current_queue', () => ({}));
    vi.stubGlobal('nw_path_monitor_set_queue', () => {});
    vi.stubGlobal(
      'nw_path_monitor_set_update_handler',
      (_monitor: unknown, given: (path: Path) => void) => (handler = given),
    );
    vi.stubGlobal('nw_path_monitor_start', () => counts.started++);
    vi.stubGlobal('nw_path_monitor_cancel', () => {
      counts.cancelled++;
      handler = undefined;
    });
    vi.stubGlobal('nw_path_get_status', (path: Path) => path.status);
    vi.stubGlobal('nw_path_is_expensive', (path: Path) => path.expensive);
    vi.stubGlobal('nw_path_is_constrained', (path: Path) => path.constrained);
    vi.stubGlobal('nw_path_uses_interface_type', (path: Path, type: number) =>
      path.interfaces.includes(type),
    );
    return { counts, update: (path: Path) => handler?.(path) };
  }
  // nw_path_status_t and nw_interface_type_t.
  const satisfied = 1;
  const wifi = 1;
  const cellular = 2;
  const wired = 3;

  v.it(
    'reports the monitor’s paths while subscribed, and starts none for a read',
    () => {
      const device = system();
      const port = appleConnectivity();
      v.expect(port.quality!()).toBeUndefined();
      v.expect(device.counts).toEqual({ started: 0, cancelled: 0 });
      const seen: [boolean, ConnectionQuality | undefined][] = [];
      const stop = port.subscribe((online) =>
        seen.push([online, port.quality!()]),
      );
      v.expect(device.counts.started).toBe(1);
      const path = {
        status: satisfied,
        expensive: false,
        constrained: false,
        interfaces: [wifi],
      };
      device.update(path);
      device.update({ ...path });
      // Low Data Mode turned on for this Wi-Fi.
      device.update({ ...path, constrained: true });
      device.update({
        ...path,
        expensive: true,
        interfaces: [cellular],
      });
      device.update({ ...path, interfaces: [wired] });
      device.update({ ...path, status: 2, interfaces: [] });
      v.expect(seen).toEqual([
        [
          true,
          { metered: false, saveData: false, constrained: false, type: 'wifi' },
        ],
        [
          true,
          { metered: false, saveData: true, constrained: true, type: 'wifi' },
        ],
        [
          true,
          {
            metered: true,
            saveData: false,
            constrained: false,
            type: 'cellular',
          },
        ],
        [
          true,
          {
            metered: false,
            saveData: false,
            constrained: false,
            type: 'ethernet',
          },
        ],
        [
          false,
          { metered: false, saveData: false, constrained: false, type: 'none' },
        ],
      ]);
      stop();
      v.expect(device.counts).toEqual({ started: 1, cancelled: 1 });
      // The last path seen, with no monitor running.
      v.expect(port.quality!()?.type).toBe('none');
    },
  );
});

v.describe('Apple memory', () => {
  v.it('reports what the app may still allocate as its limit', () => {
    vi.stubGlobal('NSProcessInfo', {
      processInfo: { physicalMemory: 4 * 2 ** 30 },
    });
    vi.stubGlobal('os_proc_available_memory', () => 1536 * 2 ** 20 + 5);
    v.expect(appleMemory().get()).toEqual({
      deviceMemoryGb: 4,
      appLimitMb: 1536,
      lowMemory: false,
    });
    // No limit (the simulator): none reported.
    vi.stubGlobal('os_proc_available_memory', () => 0);
    v.expect('appLimitMb' in appleMemory().get()).toBe(false);
  });
});

// ---- Web ----

v.describe('web connectivity quality', () => {
  /** `navigator.connection` as Chromium has it, with its listeners counted. */
  function networkInformation(initial: Record<string, unknown>) {
    const target = new EventTarget();
    const added = vi.spyOn(target, 'addEventListener');
    const removed = vi.spyOn(target, 'removeEventListener');
    const connection = Object.assign(target, initial);
    Object.defineProperty(navigator, 'connection', {
      configurable: true,
      value: connection,
    });
    return {
      connection,
      added,
      removed,
      change(next: Record<string, unknown>) {
        Object.assign(connection, next);
        connection.dispatchEvent(new Event('change'));
      },
    };
  }
  v.afterEach(() => {
    delete (navigator as { connection?: unknown }).connection;
  });

  v.it('is undefined without the Network Information API', () => {
    v.expect('connection' in navigator).toBe(false);
    v.expect(webConnectivity.quality!()).toBeUndefined();
  });

  v.it('reads Save-Data, the effective type and the link type', () => {
    networkInformation({
      saveData: true,
      effectiveType: '2g',
      type: 'cellular',
    });
    v.expect(webConnectivity.quality!()).toEqual({
      saveData: true,
      constrained: true,
      type: 'cellular',
    });
    // A desktop Chromium: no link type; no metered flag anywhere.
    networkInformation({ saveData: false, effectiveType: '4g' });
    v.expect(webConnectivity.quality!()).toEqual({
      saveData: false,
      constrained: false,
    });
    networkInformation({ effectiveType: 'slow-2g', type: 'bluetooth' });
    v.expect(webConnectivity.quality!()).toEqual({
      constrained: true,
      type: 'other',
    });
  });

  v.it(
    'tells subscribers of a quality change, not of a new estimate, while subscribed',
    () => {
      const api = networkInformation({
        saveData: false,
        effectiveType: '4g',
        type: 'wifi',
        downlink: 10,
      });
      v.expect(api.added).not.toHaveBeenCalled();
      const seen: boolean[] = [];
      const stop = webConnectivity.subscribe((online) => seen.push(online));
      v.expect(api.added).toHaveBeenCalledTimes(1);
      api.change({ downlink: 2.5 });
      v.expect(seen).toEqual([]);
      api.change({ effectiveType: '2g' });
      api.change({ saveData: true });
      v.expect(seen).toEqual([navigator.onLine, navigator.onLine]);
      stop();
      v.expect(api.removed).toHaveBeenCalledTimes(1);
      api.change({ type: 'cellular' });
      v.expect(seen).toHaveLength(2);
    },
  );
});

// ---- Roku ----

v.describe('Roku', () => {
  type Node = { type: string; props: Record<string, any>; children: Node[] };

  /** The firmware's DeviceInfo events and a scene the WorkerTask runs under. */
  function tv() {
    const handlers = {
      internet: [] as (((online: boolean) => void) | null)[],
      memory: [] as (((level: number) => void) | null)[],
    };
    const events = {
      setInternetStatusHandler: (handler: ((online: boolean) => void) | null) =>
        handlers.internet.push(handler),
      setLowGeneralMemoryHandler: (handler: ((level: number) => void) | null) =>
        handlers.memory.push(handler),
    };
    vi.stubGlobal('roku', {
      getRuntimeSingletonSync: (name: string) => {
        v.expect(name).toBe('DeviceInfo');
        return events;
      },
      MemoryLevel: { NORMAL: 0, LOW: 1, CRITICAL: 2 },
    });
    const scene: Node = { type: 'Group', props: {}, children: [] };
    setTaskRoot(scene);
    const services = rokuServices('app', createKeySource()) as unknown as {
      connectivity(): ConnectivityPort;
      memory(): MemoryPort;
      lifecycle?(): LifecyclePort | Promise<LifecyclePort>;
    };
    return {
      services,
      scene,
      handlers,
      /** The running WorkerTask's answer. */
      answer(result: unknown) {
        const [task] = scene.children as [Node];
        v.expect(task.props.request).toEqual({ op: 'network-info' });
        task.props.onResponse({ ok: true, error: '', result });
      },
    };
  }
  const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

  v.it(
    'asks the device once, so online() is its answer before anyone subscribes',
    async () => {
      vi.useFakeTimers();
      const device = tv();
      const port = device.services.connectivity();
      v.expect(device.scene.children).toHaveLength(1);
      // The answer's deadline, and nothing else.
      v.expect(vi.getTimerCount()).toBe(1);
      v.expect(port.quality!()).toBeUndefined();
      device.answer({ online: false, connection: 'WiredConnection' });
      await vi.advanceTimersByTimeAsync(0);
      v.expect(port.online()).toBe(false);
      v.expect(port.quality!()).toEqual({ saveData: false, type: 'ethernet' });
      v.expect(device.scene.children).toEqual([]);
      v.expect(vi.getTimerCount()).toBe(0);
      v.expect(device.handlers.internet).toEqual([]);
      // Read, not asked again.
      port.online();
      port.quality!();
      v.expect(device.scene.children).toEqual([]);
    },
  );

  v.it('tells subscribers when the answer changes what they knew', async () => {
    const device = tv();
    const port = device.services.connectivity();
    const seen: boolean[] = [];
    const stop = port.subscribe((online) => seen.push(online));
    v.expect(port.online()).toBe(true);
    device.answer({ online: false, connection: 'WiFiConnection' });
    await settled();
    v.expect(seen).toEqual([false]);
    v.expect(port.quality!()?.type).toBe('wifi');
    // The firmware's events while subscribed.
    device.handlers.internet.at(-1)!(true);
    v.expect(seen).toEqual([false, true]);
    stop();
    v.expect(device.handlers.internet.at(-1)).toBeNull();
  });

  v.it('keeps a firmware event that came before the answer', async () => {
    const device = tv();
    const port = device.services.connectivity();
    const seen: boolean[] = [];
    port.subscribe((online) => seen.push(online));
    device.handlers.internet.at(-1)!(false);
    device.answer({ online: true, connection: '' });
    await settled();
    v.expect(port.online()).toBe(false);
    v.expect(port.quality!()?.type).toBe('none');
    v.expect(seen).toEqual([false, false]);
  });

  v.it(
    'stays online with no quality when the device cannot answer',
    async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const device = tv();
      const port = device.services.connectivity();
      const [task] = device.scene.children as [Node];
      task.props.onResponse({
        ok: false,
        error: 'network info: no',
        result: null,
      });
      await settled();
      v.expect(port.online()).toBe(true);
      v.expect(port.quality!()).toBeUndefined();
      v.expect(error).toHaveBeenCalledWith(
        v.expect.stringContaining('ROKU_NETWORK_INFO'),
      );
    },
  );

  v.it('passes a low or critical memory level on to subscribers', () => {
    const device = tv();
    const port = device.services.memory();
    const handler = device.handlers.memory.at(-1)!;
    const seen: MemoryPressure[] = [];
    const stop = port.subscribe!((pressure) => seen.push(pressure));
    handler(1);
    v.expect(port.get()).toEqual({ lowMemory: true });
    handler(2);
    handler(0);
    v.expect(port.get()).toEqual({ lowMemory: false });
    stop();
    handler(2);
    v.expect(seen).toEqual(['moderate', 'critical']);
    // get() still follows the level: the handler is the provider's own.
    v.expect(port.get()).toEqual({ lowMemory: true });
    v.expect(device.handlers.memory).toHaveLength(1);
  });

  v.it('names the levels as the firmware does, in any case', () => {
    const levels = { NORMAL: 0, Low: 1, critical: 2, UNKNOWN: 3 };
    v.expect(
      [0, 1, 2, 3, 4].map((level) => memoryPressure(levels, level)),
    ).toEqual([undefined, 'moderate', 'critical', undefined, undefined]);
  });

  v.it(
    'has a lifecycle without Instant Resume: active, with no events',
    async () => {
      const device = tv();
      v.expect(device.services.lifecycle).toBeTypeOf('function');
      const lifecycle = await device.services.lifecycle!();
      v.expect(lifecycle.active()).toBe(true);
      const listener = vi.fn();
      lifecycle.subscribe(listener)();
      v.expect(listener).not.toHaveBeenCalled();
    },
  );
});
