/**
 * The player contract: what a scene, or an app, may use of a playback engine.
 * The types are in `contract.d.mts`; this module holds what exists at run
 * time: the two error classes and the snapshot of a player with nothing
 * loaded. `adapt.mjs` puts an engine of this package behind the contract.
 */

/**
 * The engine does not have this feature on this device. `capability` is the
 * key of `Player.capabilities` that says so.
 *
 * The platform has a class of the same name (`src/sdk/registry.ts`), which
 * this module cannot import: the engines run without the platform. To an
 * app they are one thing: `instanceof` is true, with either class, for any
 * error named `CapabilityError` whose `capability` is a string.
 */
export class CapabilityError extends Error {
  static [Symbol.hasInstance](value) {
    if (this !== CapabilityError) return super[Symbol.hasInstance](value);
    return (
      typeof value === 'object' &&
      value !== null &&
      value.name === 'CapabilityError' &&
      typeof value.capability === 'string'
    );
  }
  constructor(capability) {
    super('Unavailable capability: ' + capability);
    this.name = 'CapabilityError';
    this.capability = capability;
  }
}

/**
 * A playback operation failed. `code` is a `PlayerErrorCode`; `status` the
 * HTTP status of the response that failed, when one did.
 */
export class PlayerError extends Error {
  constructor(code, message, cause, status) {
    super(message);
    this.name = 'PlayerError';
    this.code = code;
    if (cause !== undefined) this.cause = cause;
    if (Number.isInteger(status) && status > 0) this.status = status;
  }
}

const NONE = Object.freeze([]);

/** The snapshot of a player with nothing loaded. */
export const IDLE_SNAPSHOT = Object.freeze({
  state: 'idle',
  position: 0,
  positionAt: 0,
  duration: null,
  buffered: null,
  seekableRange: null,
  seekable: false,
  live: false,
  liveEdge: null,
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
