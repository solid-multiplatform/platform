/**
 * The player contract: what a scene, or an app, may use of a playback engine.
 * The types are in `contract.d.mts`; this module holds what exists at run
 * time: the two error classes and the snapshot of a player with nothing
 * loaded. `adapt.mjs` puts an engine of this package behind the contract.
 */

/**
 * The engine does not have this feature on this device. `capability` is the
 * key of `Player.capabilities` that says so. Same shape as the platform's
 * `CapabilityError` (`src/sdk/registry.ts`), which this package cannot
 * import: it does not depend on the platform package.
 */
export class CapabilityError extends Error {
  constructor(capability) {
    super('Unavailable capability: ' + capability);
    this.name = 'CapabilityError';
    this.capability = capability;
  }
}

/** A playback operation failed. `code` is a `PlayerErrorCode`. */
export class PlayerError extends Error {
  constructor(code, message, cause) {
    super(message);
    this.name = 'PlayerError';
    this.code = code;
    if (cause !== undefined) this.cause = cause;
  }
}

const NONE = Object.freeze([]);

/** The snapshot of a player with nothing loaded. */
export const IDLE_SNAPSHOT = Object.freeze({
  state: 'idle',
  position: 0,
  duration: null,
  buffered: null,
  seekable: false,
  live: false,
  rate: 1,
  volume: 1,
  muted: false,
  audioTracks: NONE,
  textTracks: NONE,
  qualities: NONE,
  audioTrack: null,
  textTrack: null,
  quality: null,
  pip: false,
  autoPip: false,
  backgroundAudio: false,
  error: null,
});
