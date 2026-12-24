import type { Player, PlayerErrorCode, Source } from './contract.mjs';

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
  /** When given, the code `missing` must fail with: `not-found` for a 404. */
  missingCode?: PlayerErrorCode;
  /**
   * A live source with a window that can be seeked in, longer than a second.
   * When given, the window, the seeks and the live edge are checked.
   */
  live?: Source;
  /**
   * Takes the connection to `source` down and brings it back. When given,
   * playback must fail with `network` while it is down, and `retry` go on
   * where it failed, with the same tracks, once it is back.
   */
  outage?: {
    begin(): void | Promise<void>;
    end(): void | Promise<void>;
  };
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
