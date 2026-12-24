import type { KeyEventsPort } from '@solid-multiplatform/platform/shortcuts';

/**
 * Keys arrive where the host's key bridge raises them; Command is `Mod`.
 * The host passes its bridge: there is no `document` to listen on.
 */
export function keyEvents(target: EventTarget): KeyEventsPort {
  return {
    target: () => target,
    primaryModifier: () => 'meta',
  };
}
