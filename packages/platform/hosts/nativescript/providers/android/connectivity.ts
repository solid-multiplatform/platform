import type {
  ConnectionQuality,
  ConnectivityPort,
} from '../../../../src/sdk/services.js';
import { mainHandler, sdk, type AndroidApp } from './runtime.js';

let Callback:
  | (new () => android.net.ConnectivityManager.NetworkCallback)
  | undefined;
let Receiver: (new () => android.content.BroadcastReceiver) | undefined;
// The one live port's handlers. A Java subclass made by `extend` keeps the
// functions it was first given, so they reach the port through here.
let changed: ((online: boolean) => void) | undefined;
let recapabled:
  | ((capabilities: android.net.NetworkCapabilities) => void)
  | undefined;
let restricted: (() => void) | undefined;

/** What the system says about a network, and the app's Data Saver state. */
export function qualityOf(
  capabilities: android.net.NetworkCapabilities | null,
  restrictBackground: number,
): ConnectionQuality {
  const Capabilities = android.net.NetworkCapabilities;
  const saveData =
    restrictBackground ===
    android.net.ConnectivityManager.RESTRICT_BACKGROUND_STATUS_ENABLED;
  if (!capabilities) return { saveData, type: 'none' };
  const has = (capability: number) => capabilities.hasCapability(capability);
  const over = (transport: number) => capabilities.hasTransport(transport);
  return {
    metered: !(
      has(Capabilities.NET_CAPABILITY_NOT_METERED) ||
      (sdk() >= 30 && has(Capabilities.NET_CAPABILITY_TEMPORARILY_NOT_METERED))
    ),
    saveData,
    type: over(Capabilities.TRANSPORT_WIFI)
      ? 'wifi'
      : over(Capabilities.TRANSPORT_CELLULAR)
        ? 'cellular'
        : over(Capabilities.TRANSPORT_ETHERNET)
          ? 'ethernet'
          : 'other',
  };
}

const sameQuality = (a: ConnectionQuality, b: ConnectionQuality): boolean =>
  a.metered === b.metered && a.saveData === b.saveData && a.type === b.type;

/**
 * `ConnectivityManager`. `online` and `quality` read the active network when
 * asked; `subscribe` holds a default-network callback, delivered on the main
 * looper, and a receiver of Data Saver changes for as long as it has
 * listeners, and `quality` then answers from what they delivered. Needs
 * `ACCESS_NETWORK_STATE`.
 */
export function connectivity(app: AndroidApp): ConnectivityPort {
  const manager = (): android.net.ConnectivityManager =>
    app.context.getSystemService(android.content.Context.CONNECTIVITY_SERVICE);
  const listeners = new Set<(online: boolean) => void>();
  let callback: android.net.ConnectivityManager.NetworkCallback | undefined;
  let receiver: android.content.BroadcastReceiver | undefined;
  let last: boolean | undefined;
  let lastQuality: ConnectionQuality | undefined;
  let lastCapabilities: android.net.NetworkCapabilities | null = null;
  let lastRestrict = 0;
  const capabilities = (): android.net.NetworkCapabilities | null => {
    const network = manager().getActiveNetwork();
    return network ? manager().getNetworkCapabilities(network) : null;
  };
  const online = (): boolean =>
    capabilities()?.hasCapability(
      android.net.NetworkCapabilities.NET_CAPABILITY_INTERNET,
    ) ?? false;
  // Data Saver is per app: API 24 and later.
  const restrictBackground = (): number =>
    sdk() >= 24 ? manager().getRestrictBackgroundStatus() : 0;
  const emit = (next: boolean) => {
    for (const each of Array.from(listeners)) each(next);
  };
  // While subscribed, from what the callback and the receiver delivered.
  const requalify = () => {
    const next = qualityOf(lastCapabilities, lastRestrict);
    if (lastQuality && sameQuality(next, lastQuality)) return;
    lastQuality = next;
    if (last !== undefined) emit(last);
  };
  return {
    online,
    quality: () =>
      lastQuality ?? qualityOf(capabilities(), restrictBackground()),
    subscribe(listener) {
      if (!callback) {
        last = online();
        lastCapabilities = capabilities();
        lastRestrict = restrictBackground();
        lastQuality = qualityOf(lastCapabilities, lastRestrict);
        // A network gained or lost: the quality goes with it, in the same
        // call. The new network's capabilities follow and change nothing.
        changed = (next) => {
          if (next === last) return;
          last = next;
          lastCapabilities = next ? capabilities() : null;
          lastQuality = qualityOf(lastCapabilities, lastRestrict);
          emit(next);
        };
        // Before Android 7 the callback covers every network: the active
        // one's are read instead.
        recapabled = (given) => {
          lastCapabilities = sdk() >= 24 ? given : capabilities();
          requalify();
        };
        restricted = () => {
          lastRestrict = restrictBackground();
          requalify();
        };
        // The default network's callback says it all: `onLost` arrives only
        // when no network replaces the lost one, and the active network read
        // at that moment can still be the one going away. Before Android 7
        // the callback covers every network, so the state is read. A new
        // default network, or the same one becoming metered or not, arrives
        // as `onCapabilitiesChanged` with its capabilities.
        Callback ??= android.net.ConnectivityManager.NetworkCallback.extend({
          onAvailable: () => changed?.(true),
          onLost: () => changed?.(sdk() >= 24 ? false : online()),
          onCapabilitiesChanged: (_network, given) => recapabled?.(given),
        });
        callback = new Callback();
        if (sdk() >= 26)
          manager().registerDefaultNetworkCallback(callback, mainHandler());
        else if (sdk() >= 24)
          manager().registerDefaultNetworkCallback(callback);
        else
          manager().registerNetworkCallback(
            new android.net.NetworkRequest.Builder()
              .addCapability(
                android.net.NetworkCapabilities.NET_CAPABILITY_INTERNET,
              )
              .build(),
            callback,
          );
        // Data Saver turned on or off, or this app exempted: a system
        // broadcast sent only to receivers registered at run time.
        if (sdk() >= 24) {
          Receiver ??= android.content.BroadcastReceiver.extend({
            onReceive: () => restricted?.(),
          });
          receiver = new Receiver();
          const filter = new android.content.IntentFilter(
            android.net.ConnectivityManager.ACTION_RESTRICT_BACKGROUND_CHANGED,
          );
          if (sdk() >= 33)
            app.context.registerReceiver(
              receiver,
              filter,
              android.content.Context.RECEIVER_NOT_EXPORTED,
            );
          else app.context.registerReceiver(receiver, filter);
        }
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size || !callback) return;
        manager().unregisterNetworkCallback(callback);
        if (receiver) app.context.unregisterReceiver(receiver);
        callback = undefined;
        receiver = undefined;
        changed = recapabled = restricted = undefined;
        last = lastQuality = undefined;
        lastCapabilities = null;
      };
    },
  };
}
