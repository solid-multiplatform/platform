import type { Player, Source } from './contract.mjs';

export interface PlayerConformanceHarness {
  /** A fresh player with nothing loaded. The case disposes it. */
  create(): Player | Promise<Player>;
  /**
   * A source the engine plays: not live, seekable, at least 4 seconds long.
   * Tracks and qualities are checked when it has them.
   */
  source: Source;
  /** A source that cannot be loaded: a URL that serves nothing. */
  missing: Source;
  /**
   * Lets `seconds` of playback pass and the engine report. A real engine
   * waits that long; a simulated one steps its clock.
   */
  elapse(seconds: number): Promise<void>;
  /**
   * Runs `action` while a user's gesture is being handled, for an engine
   * that enters picture-in-picture only then (a browser). Without it the
   * action is simply called.
   */
  gesture?(action: () => Promise<void>): Promise<void>;
  /** How far a position may be from the expected one, in seconds. Default 0.5. */
  tolerance?: number;
  /**
   * How many timers and frame callbacks are pending now. When given, a
   * player that is loaded but not playing must not add to it.
   */
  scheduled?(): number;
}

export interface PlayerConformanceCase {
  name: string;
  run(): Promise<void>;
}

/** The cases every player passes, for any test runner. */
export function playerConformance(
  harness: PlayerConformanceHarness,
): PlayerConformanceCase[];
