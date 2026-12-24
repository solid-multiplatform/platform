import type { MemoryPort } from '@solid-multiplatform/platform/device';
import { observe } from './observe.js';

/**
 * Physical memory, which the SDK applies its own low-memory threshold to,
 * and UIKit's memory warning, which comes before the system ends the app:
 * `critical`. The warning is observed only while subscribed.
 */
export function memory(): MemoryPort {
  return {
    get: () => ({
      deviceMemoryGb: NSProcessInfo.processInfo.physicalMemory / 2 ** 30,
      lowMemory: false,
    }),
    subscribe: (listener) =>
      observe(UIApplicationDidReceiveMemoryWarningNotification, () =>
        listener('critical'),
      ),
  };
}
