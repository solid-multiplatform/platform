import type { MemoryPort, MemoryPressure } from '../../../../src/sdk/device.js';
import type { AndroidApp } from './runtime.js';

// ComponentCallbacks2's trim levels.
const TRIM_MEMORY_RUNNING_MODERATE = 5;
const TRIM_MEMORY_RUNNING_LOW = 10;
const TRIM_MEMORY_UI_HIDDEN = 20;
const TRIM_MEMORY_COMPLETE = 80;

/**
 * A trim level as the SDK's pressure. The app's screen left (`UI_HIDDEN`),
 * or the app cached in the background (`BACKGROUND`, `MODERATE`): moderate.
 * Next in line to be ended (`COMPLETE`): critical. While the app runs, the
 * device low (`RUNNING_LOW`) or out of memory (`RUNNING_CRITICAL`): critical,
 * and `RUNNING_MODERATE` moderate. Android 14 (API 34) and later deliver
 * only `UI_HIDDEN` and `BACKGROUND`.
 */
export function trimPressure(level: number): MemoryPressure | undefined {
  if (level >= TRIM_MEMORY_COMPLETE) return 'critical';
  if (level >= TRIM_MEMORY_UI_HIDDEN) return 'moderate';
  if (level >= TRIM_MEMORY_RUNNING_LOW) return 'critical';
  if (level >= TRIM_MEMORY_RUNNING_MODERATE) return 'moderate';
  return undefined;
}

/**
 * `ActivityManager.isLowRamDevice`, `MemoryInfo` and the app's memory class,
 * read when asked. `subscribe` holds a `ComponentCallbacks2` on the
 * application for as long as it has listeners: `onTrimMemory` by
 * `trimPressure`, and `onLowMemory` as critical.
 */
export function memory(app: AndroidApp): MemoryPort {
  const listeners = new Set<(pressure: MemoryPressure) => void>();
  let callbacks: android.content.ComponentCallbacks2 | undefined;
  const emit = (pressure: MemoryPressure | undefined) => {
    if (pressure)
      for (const listener of Array.from(listeners)) listener(pressure);
  };
  return {
    get() {
      const manager: android.app.ActivityManager = app.context.getSystemService(
        android.content.Context.ACTIVITY_SERVICE,
      );
      const info = new android.app.ActivityManager.MemoryInfo();
      manager.getMemoryInfo(info);
      const largeHeap =
        (app.context.getApplicationInfo().flags &
          android.content.pm.ApplicationInfo.FLAG_LARGE_HEAP) !==
        0;
      return {
        deviceMemoryGb: Math.round((info.totalMem / 2 ** 30) * 10) / 10,
        appLimitMb: largeHeap
          ? manager.getLargeMemoryClass()
          : manager.getMemoryClass(),
        lowMemory: manager.isLowRamDevice() || info.lowMemory,
      };
    },
    subscribe(listener) {
      listeners.add(listener);
      if (!callbacks) {
        callbacks = new android.content.ComponentCallbacks2({
          onTrimMemory: (level) => emit(trimPressure(level)),
          onLowMemory: () => emit('critical'),
          onConfigurationChanged() {},
        });
        app.context.registerComponentCallbacks(callbacks);
      }
      return () => {
        if (!listeners.delete(listener) || listeners.size || !callbacks) return;
        app.context.unregisterComponentCallbacks(callbacks);
        callbacks = undefined;
      };
    },
  };
}
