import type {
  DrmLicense,
  DrmSystem,
  Player,
  PlayerCapabilities,
  PlayerFailure,
  PlayerState,
  Quality,
  SourceMetadata,
  TimeRange,
  Track,
} from './contract.mjs';

/** What a source is, to an engine. */
export type SourceFormat = 'hls' | 'dash' | 'progressive';

/** A `Source` as the core hands it to a driver: checked and normalized. */
export interface LoadRequest {
  readonly src: string;
  /** From `Source.type` when it names a format, else the URL's extension. */
  readonly format: SourceFormat;
  /** `Source.type`, its type and subtype in lower case; null without one. */
  readonly mime: string | null;
  /** Null without any. Only sent when the driver declares `headers`. */
  readonly headers: Readonly<Record<string, string>> | null;
  /** The first key system of the source that the driver declares. */
  readonly drm: {
    readonly system: DrmSystem;
    readonly license: DrmLicense;
  } | null;
  /** Seconds; 0 for the start. A live stream starts at its live edge. */
  readonly startAt: number;
  /** `Source.live`: a hint, before the engine knows. */
  readonly live: boolean;
  readonly metadata: SourceMetadata | null;
  /**
   * Play once the source can, in the same engine command, rather than pause
   * there; `load` resolves once it plays.
   */
  readonly play: boolean;
}

/**
 * What the engine says about the source in place, in the snapshot's words.
 * Only the fields that changed need to be given. A list and the range are
 * compared item by item, so a driver may build new ones each time.
 *
 * The core stamps `positionAt` when a patch has `position` or a new state:
 * a driver reports the position with a change of state.
 */
export interface SourcePatch {
  /** Not `idle` or `disposed`: those are the player's. */
  state?: Exclude<PlayerState, 'idle' | 'disposed'>;
  position?: number;
  duration?: number | null;
  buffered?: number | null;
  /** `seekable` follows: true when the range has some length. */
  seekableRange?: TimeRange | null;
  live?: boolean;
  liveEdge?: number | null;
  audioTracks?: readonly Track[];
  textTracks?: readonly Track[];
  qualities?: readonly Quality[];
  audioTrack?: string | null;
  textTrack?: string | null;
  quality?: string | null;
  /** With `state: 'error'`. */
  error?: PlayerFailure;
}

type Result = void | Promise<void>;

/**
 * One engine, for the whole life of a player. Methods may reject with a
 * `PlayerError` or throw; anything else becomes one. A method gated by a
 * capability is called only when the driver declares it.
 */
export interface Driver {
  /**
   * What the engine can do on this device: read once, when the player is
   * created, and never again. An absent capability is one it does not have.
   */
  readonly capabilities: Pick<PlayerCapabilities, 'engine'> &
    Partial<PlayerCapabilities>;
  /**
   * Called once, at creation, with the report for what belongs to the
   * player rather than to a source: the picture-in-picture window, which the
   * system can close.
   */
  connect?(report: (patch: { pip?: boolean }) => void): void;
  /**
   * Releases the source in place, even when it then refuses this one, and
   * opens `request`: resolves once it can play, paused at `startAt`, or
   * once it plays with `request.play`. A source that opened but may not
   * start without a gesture is reported `paused`, and the load rejects with
   * `autoplay-blocked`. `report` belongs to this source until the next
   * load, stop or dispose; after that, and once `signal` aborts, the core
   * ignores it.
   */
  load(
    request: LoadRequest,
    signal: AbortSignal,
    report: (patch: SourcePatch) => void,
  ): Result;
  play(): Result;
  pause(): Result;
  /**
   * `seconds` is already held inside the seekable range (without the
   * driver's own `seekToLive`, a seek to the live edge is one of these).
   */
  seek(seconds: number): Result;
  /**
   * Moves a live source to its live edge as the engine knows it now. The
   * snapshot's `liveEdge` is as old as the latest report: while paused, as
   * old as the pause. Without it, the core seeks to `snapshot.liveEdge`.
   */
  seekToLive?(): Result;
  /** Releases the source; the engine stays for the next one. */
  stop(): Result;
  dispose(): Result;
  /** Called with or without a source; the engine keeps it across sources. */
  setRate?(rate: number): Result;
  setVolume?(level: number): Result;
  setMuted?(muted: boolean): Result;
  selectAudioTrack?(id: string): Result;
  selectTextTrack?(id: string | null): Result;
  selectQuality?(id: string | null): Result;
  enterPip?(): Result;
  exitPip?(): Result;
  setAutoPip?(enabled: boolean): Result;
  setBackgroundAudio?(enabled: boolean): Result;
}

/**
 * Puts a driver behind the player contract. The driver belongs to the
 * returned player from then on.
 */
export function createPlayer(driver: Driver): Player;

/**
 * What a source is: `type` decides when it names a format (any case), and
 * otherwise the extension of the URL's path.
 */
export function sourceFormat(src: string, type?: string): SourceFormat;
