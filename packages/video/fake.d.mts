import type {
  Player,
  PlayerCapabilities,
  PlayerErrorCode,
  Quality,
  Track,
} from './contract.mjs';

export interface FakePlayerOptions {
  /** The length of every source, in seconds. Default 10. */
  duration?: number;
  audioTracks?: readonly Track[];
  textTracks?: readonly Track[];
  qualities?: readonly Quality[];
  /** Capabilities to take away or change; the fake has all of them. */
  capabilities?: Partial<PlayerCapabilities>;
  /** Sources that fail to load: `src` to the error code. */
  failures?: Readonly<Record<string, PlayerErrorCode>>;
}

export interface FakePlayer extends Player {
  /** Lets `seconds` of playback pass. Does nothing unless playing. */
  advance(seconds: number): void;
}

/**
 * A player with no engine, for tests. It passes the conformance suite, and
 * its clock moves only when the test calls `advance`.
 */
export function createFakePlayer(options?: FakePlayerOptions): FakePlayer;
