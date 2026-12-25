import type { MemoryPort } from '@solid-multiplatform/platform/device';
import { observe } from './observe.js';

/**
 * Physical memory, which the SDK applies its own low-memory threshold to;
 * what the app can still allocate before the system ends it
 * (`os_proc_available_memory`, 0 where the process has no such limit, as in
 * the simulator); and UIKit's memory warning, which comes before the system
 * ends the app: `critical`. The warning is observed only while subscribed.
 */
export function memory(): MemoryPort {
  return {
    get() {
      const available =
        typeof os_proc_available_memory === 'function'
          ? os_proc_available_memory()
          : 0;
      return {
        deviceMemoryGb: NSProcessInfo.processInfo.physicalMemory / 2 ** 30,
        ...(available > 0 && { appLimitMb: Math.floor(available / 2 ** 20) }),
        lowMemory: false,
      };
    },
    subscribe: (listener) =>
      observe(UIApplicationDidReceiveMemoryWarningNotification, () =>
        listener('critical'),
      ),
  };
}
