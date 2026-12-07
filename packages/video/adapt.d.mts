import type { DrmSystem, Player, PlayerError } from './contract.mjs';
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
 * What a target adds to an engine. Each one that is given is a capability
 * of the player; its calls may reject with a `PlayerError`.
 */
export interface EngineFeatures {
  /** `setRate`. Called with no source loaded too; kept across sources. */
  rate?: { set(rate: number): void | Promise<void> };
  /**
   * `enterPip`, `exitPip`. `subscribe` reports each change of mode,
   * the system's own included, and returns the function that stops it.
   */
  pip?: {
    enter(): void | Promise<void>;
    exit(): void | Promise<void>;
    subscribe(listener: (active: boolean) => void): () => void;
  };
  /** `setAutoPip`. */
  autoPip?: { set(enabled: boolean): void | Promise<void> };
  /** `setBackgroundAudio`. */
  backgroundAudio?: { set(enabled: boolean): void | Promise<void> };
  /** The engine publishes system media controls while background audio is enabled. */
  systemControls?: boolean;
  /** Key systems accepted by the engine's source request, in preference order. */
  drm?: readonly DrmSystem[];
  /** Reports a source error that arrives after the load has resolved. */
  sourceErrors?: {
    subscribe(listener: (error: PlayerError) => void): () => void;
  };
}

/**
 * Puts an engine behind the player contract. The engine belongs to the
 * returned player from then on: use and dispose it through the player only.
 */
export function adaptPlayer(engine: Engine, features?: EngineFeatures): Player;
