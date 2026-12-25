import { createSignal } from 'solid-js';

// The user's reduced-motion setting. One writer: `bindPreferences`
// (sdk/preferences.ts), from the host's `preferences` service.
const [reduced, setReduced] = createSignal(false);

/** Written by `bindPreferences` only. */
export function setMotionPreference(value: boolean) {
  setReduced(value);
}

/**
 * Whether the user asks for less motion (iOS Reduce Motion, Android's
 * animator duration scale 0, the browser's `prefers-reduced-motion`). A
 * reader in a reactive scope runs again when it changes.
 */
export function wantsReducedMotion(): boolean {
  return reduced();
}
