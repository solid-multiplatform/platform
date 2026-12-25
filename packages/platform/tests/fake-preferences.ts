// A host's `preferences` service that a test drives, through the same
// binding an app gets from `mountApp`: what the framework does with the
// user's settings is tested from the service in, never by writing its
// signals directly.
import { installServices } from '../src/sdk/registry.js';
import { bindPreferences, type Preferences } from '../src/sdk/preferences.js';

export interface FakePreferences {
  /** Changes what the service reports, and tells its subscribers. */
  set(next: Preferences): void;
  /** How many subscribers the service has. */
  listeners(): number;
  /** Unbinds and uninstalls; the values applied stay. */
  dispose(): void;
}

/** Installs a `preferences` service reporting `initial` and binds it. */
export function fakePreferences(initial: Preferences = {}): FakePreferences {
  let current: Preferences = { ...initial };
  const listeners = new Set<() => void>();
  const remove = installServices({
    preferences: {
      get: () => current,
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  });
  const unbind = bindPreferences();
  return {
    set(next) {
      current = { ...current, ...next };
      for (const listener of [...listeners]) listener();
    },
    listeners: () => listeners.size,
    dispose() {
      unbind();
      remove();
    },
  };
}

/** The system's reduced-motion setting, as a host's service reports it. */
export function setSystemReducedMotion(reduced: boolean): void {
  fakePreferences({ reducedMotion: reduced }).dispose();
}
