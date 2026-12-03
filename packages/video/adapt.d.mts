import type { Player } from './contract.mjs';
import type {
  Player as UpstreamPlayer,
  PlayerCapabilities as UpstreamCapabilities,
} from './upstream/index.js';

/**
 * A player of the vendored shape: the package root's `createPlayer` result,
 * or a `NativePlayer` (`createAndroidPlayer`, `createApplePlayer`,
 * `createRokuPlayer`).
 */
export type Engine = Omit<UpstreamPlayer, 'capabilities'> & {
  readonly capabilities: Omit<UpstreamCapabilities, 'platform'> & {
    readonly platform: string;
    /** `NativePlayer` only: the engine sends a source's request headers. */
    readonly canUseRequestHeaders?: boolean;
  };
};

/**
 * Puts an engine behind the player contract. The engine belongs to the
 * returned player from then on: use and dispose it through the player only.
 */
export function adaptPlayer(engine: Engine): Player;
