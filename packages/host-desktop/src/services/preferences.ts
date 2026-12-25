// The `preferences` service: the system's motion setting, as the host reads
// it (src/host.ts). The runtime reads no text size, bold text or contrast
// setting yet, so those are left out and the app's own values stand.
import type { PreferencesPort } from '@solid-multiplatform/platform/preferences';

/** The setting as the system last answered; undefined until it has. */
let reducedMotion: boolean | undefined;
const listeners = new Set<() => void>();

/**
 * Records the system's answer (the Settings portal on Linux, the client-area
 * animation setting on Windows) and tells the subscribers when it changed.
 * The host asks at start, when the window gains focus and when the theme
 * changes; nothing polls.
 */
export function reportReducedMotion(value: boolean): void {
  if (value === reducedMotion) return;
  reducedMotion = value;
  for (const listener of [...listeners]) listener();
}

export const preferences: PreferencesPort = {
  get: () => (reducedMotion === undefined ? {} : { reducedMotion }),
  subscribe(listener) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};
