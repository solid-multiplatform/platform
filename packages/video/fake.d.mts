import type {
  Player,
  PlayerCapabilities,
  PlayerErrorCode,
  Quality,
  Track,
} from './contract.mjs';

export interface FakePlayerOptions {
  /** The length of every source that is not live, in seconds. Default 10. */
  duration?: number;
  audioTracks?: readonly Track[];
  textTracks?: readonly Track[];
  qualities?: readonly Quality[];
  /** Capabilities to take away or change; the fake has all of them. */
  capabilities?: Partial<PlayerCapabilities>;
  /** Sources that fail to load: `src` to the error code. */
  failures?: Readonly<Record<string, PlayerErrorCode>>;
  /**
   * Live sources: `src` to the length of the window, in seconds, that can be
   * seeked in. A source loaded with `live: true` and not listed is live
   * with no window.
   */
  live?: Readonly<Record<string, number>>;
}

export interface FakePlayer extends Player {
  /**
   * Lets `seconds` pass. Playback moves on while playing; a live window
   * moves on in any loaded state.
   */
  advance(seconds: number): void;
  /**
   * Takes the connection down, or brings it back. While it is down, loads
   * fail and playback fails at the next `advance`, both with `network`.
   */
  outage(down: boolean): void;
}

/**
 * A player with no engine, for tests. It passes the conformance suite, and
 * its clock moves only when the test calls `advance`.
 */
export function createFakePlayer(options?: FakePlayerOptions): FakePlayer;
