import type { KeyEventsPort } from '@solid-multiplatform/platform/shortcuts';

/**
 * The host's key bridge, where its key source raises `keydown` and `keyup`
 * (the Siri Remote on tvOS). Command is `Mod`.
 */
export function keyEvents(target: EventTarget): KeyEventsPort {
  return {
    target: () => target,
    primaryModifier: () => 'meta',
  };
}
