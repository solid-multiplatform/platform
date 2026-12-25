import type {
  ConnectionQuality,
  ConnectivityPort,
} from '@solid-multiplatform/platform/services';

const nw_path_status_satisfied = 1;
// nw_interface_type_t
const nw_interface_type_wifi = 1;
const nw_interface_type_cellular = 2;
const nw_interface_type_wired = 3;
const kSCNetworkReachabilityFlagsReachable = 2;
const kSCNetworkReachabilityFlagsConnectionRequired = 4;

/** One reachability read of the default route: no monitor is left running. */
function reachable(): boolean {
  const address = new interop.Reference(sockaddr, {
    sa_len: 16,
    sa_family: 2, // AF_INET, 0.0.0.0
  } as sockaddr);
  const target: unknown = SCNetworkReachabilityCreateWithAddress(null, address);
  if (!target) return false;
  const flags = new interop.Reference<number>();
  if (!SCNetworkReachabilityGetFlags(target, flags)) return false;
  return (
    (flags.value & kSCNetworkReachabilityFlagsReachable) !== 0 &&
    (flags.value & kSCNetworkReachabilityFlagsConnectionRequired) === 0
  );
}

type Path = Parameters<typeof nw_path_get_status>[0];

/**
 * What a path says: expensive (cellular, a personal hotspot) is metered, and
 * constrained is Low Data Mode, which is also the user asking for less data.
 */
export function qualityOf(path: Path): ConnectionQuality {
  const constrained = nw_path_is_constrained(path);
  return {
    metered: nw_path_is_expensive(path),
    saveData: constrained,
    constrained,
    type:
      nw_path_get_status(path) !== nw_path_status_satisfied
        ? 'none'
        : nw_path_uses_interface_type(path, nw_interface_type_wifi)
          ? 'wifi'
          : nw_path_uses_interface_type(path, nw_interface_type_cellular)
            ? 'cellular'
            : nw_path_uses_interface_type(path, nw_interface_type_wired)
              ? 'ethernet'
              : 'other',
  };
}

const sameQuality = (
  a: ConnectionQuality | undefined,
  b: ConnectionQuality,
): boolean =>
  a !== undefined &&
  a.metered === b.metered &&
  a.constrained === b.constrained &&
  a.type === b.type;

/**
 * `NWPathMonitor` while anything is subscribed: started by the first listener
 * and cancelled when the last one leaves. Without a listener `online()` is a
 * single reachability read and `quality()` undefined: a read starts no
 * monitor, and a path no monitor watches any more is not reported, since
 * the network may have changed since.
 */
export function connectivity(): ConnectivityPort {
  const listeners = new Set<(online: boolean) => void>();
  let monitor: ReturnType<typeof nw_path_monitor_create> | undefined;
  let last: boolean | undefined;
  let quality: ConnectionQuality | undefined;
  return {
    online: () => last ?? reachable(),
    quality: () => quality,
    subscribe(listener) {
      listeners.add(listener);
      if (!monitor) {
        const started = (monitor = nw_path_monitor_create());
        // The JavaScript thread is the main thread: updates must arrive there.
        nw_path_monitor_set_queue(started, dispatch_get_current_queue());
        nw_path_monitor_set_update_handler(started, (path) => {
          if (monitor !== started) return;
          const next = nw_path_get_status(path) === nw_path_status_satisfied;
          const nextQuality = qualityOf(path);
          if (next === last && sameQuality(quality, nextQuality)) return;
          last = next;
          quality = nextQuality;
          for (const fn of Array.from(listeners)) fn(next);
        });
        nw_path_monitor_start(started);
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size || !monitor) return;
        nw_path_monitor_cancel(monitor);
        monitor = undefined;
        last = quality = undefined;
      };
    },
  };
}
