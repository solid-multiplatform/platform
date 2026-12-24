/**
 * The player contract: one playback API for every target, with a different
 * engine behind it on each (Media3, AVPlayer, the SceneGraph `Video` node, the
 * browser engines). `conformance.mjs` holds the cases every engine passes.
 *
 * - `load` takes the media itself. No backend chooses a delivery for it.
 * - What an engine cannot do is in `capabilities`, and the method for it
 *   rejects with a {@link CapabilityError} naming that capability.
 * - A player that is not playing schedules nothing: no timer, no poll.
 */

export type DrmSystem = 'widevine' | 'playready' | 'fairplay' | 'clearkey';

export interface DrmLicense {
  /** The licence server. */
  readonly licenseUrl: string;
  /** The application certificate URL required by FairPlay. */
  readonly certificateUrl?: string;
  /** Request headers for the licence request. */
  readonly headers?: Readonly<Record<string, string>>;
}

export interface SourceMetadata {
  readonly title: string;
  readonly artist?: string;
  readonly album?: string;
  readonly artwork?: readonly {
    readonly src: string;
    readonly sizes?: string;
    readonly type?: string;
  }[];
}

export interface Source {
  /** The URL of a file or of a manifest. */
  readonly src: string;
  /**
   * The MIME type, for a URL whose extension does not say:
   * `application/vnd.apple.mpegurl`, `application/dash+xml`, `video/mp4`.
   */
  readonly type?: string;
  /** Request headers for the media. Needs `capabilities.headers`. */
  readonly headers?: Readonly<Record<string, string>>;
  /**
   * A licence per key system. The engine uses the first one it supports;
   * with none of them in `capabilities.drm`, `load` rejects.
   */
  readonly drm?: { readonly [System in DrmSystem]?: DrmLicense };
  /** Where to start, in seconds. Ignored for a live stream: it starts at the live edge. */
  readonly startAt?: number;
  /**
   * A hint that the stream is live, for the engine to use before it knows.
   * `snapshot.live` is what the engine found.
   */
  readonly live?: boolean;
  /** Details to publish in the engine's system media controls. */
  readonly metadata?: SourceMetadata;
}

/**
 * What this engine can do on this device. Each key gates the methods listed
 * beside it: with the capability absent they reject with a
 * {@link CapabilityError} whose `capability` is that key, in any state, and
 * change nothing.
 */
export interface PlayerCapabilities {
  /** The engine's name, for diagnostics: `media3`, `avplayer`, `scenegraph`. */
  readonly engine: string;
  /** `setRate`. */
  readonly rate: boolean;
  /** `setVolume`. */
  readonly volume: boolean;
  /** `setMuted`. */
  readonly mute: boolean;
  /** `selectAudioTrack`. */
  readonly audioTracks: boolean;
  /** `selectTextTrack`. */
  readonly textTracks: boolean;
  /** `selectQuality`. */
  readonly quality: boolean;
  /** `load` with `headers`. */
  readonly headers: boolean;
  /** `load` with `drm`: the key systems the engine can use. */
  readonly drm: readonly DrmSystem[];
  /** `enterPip` and `exitPip`. */
  readonly pip: boolean;
  /** `setAutoPip`. */
  readonly autoPip: boolean;
  /** `setBackgroundAudio`. */
  readonly backgroundAudio: boolean;
  /** The engine publishes system media controls while background audio is enabled. */
  readonly systemControls?: boolean;
}

export type PlayerState =
  | 'idle'
  | 'loading'
  | 'playing'
  | 'paused'
  /** Wants to play and is waiting for data. */
  | 'buffering'
  | 'ended'
  | 'error'
  | 'disposed';

export interface Track {
  readonly id: string;
  readonly label: string;
  readonly language?: string;
}

export interface Quality {
  readonly id: string;
  readonly label: string;
  readonly width: number;
  readonly height: number;
  /** Bits per second. */
  readonly bitrate: number;
}

export type PlayerErrorCode =
  /** A later `load`, `stop` or `dispose` took this operation's place. */
  | 'aborted'
  /** No source is loaded, or the player is disposed. */
  | 'invalid-state'
  /** The loaded source cannot do this: no such track, not seekable. */
  | 'unsupported'
  | 'network'
  /** The origin refused the request. */
  | 'unauthorized'
  /** The URL no longer serves the media: missing, or expired. */
  | 'not-found'
  /** The device cannot decode the container or a codec. */
  | 'unsupported-format'
  /** The key system refused the media: no licence, or a licence it cannot use. */
  | 'drm'
  /** The browser allows playback only from a user gesture. */
  | 'autoplay-blocked'
  /** The system allows this only from a user gesture, or not now. */
  | 'not-allowed'
  /** The engine is not part of this build. */
  | 'engine-unavailable'
  /** The engine could not open or play the source and said no more. */
  | 'load-failed'
  | 'seek-failed'
  | 'unknown';

export interface PlayerFailure {
  readonly code: PlayerErrorCode;
  readonly message: string;
  /** The HTTP status of the response that failed, when one did. */
  readonly status?: number;
}

/** A span of the source, in seconds. */
export interface TimeRange {
  readonly start: number;
  readonly end: number;
}

/**
 * Everything observable about a player. Immutable: a change makes a new
 * object, and the lists and the range keep their identity until they change.
 *
 * For a live stream, `position`, `seekableRange` and `liveEdge` are on one
 * timeline that does not move as the window slides: the window's start and
 * end grow while it plays.
 */
export interface PlayerSnapshot {
  readonly state: PlayerState;
  /** Seconds. */
  readonly position: number;
  /**
   * When `position` was true: `performance.now()`, in milliseconds. While
   * `state` is `playing`, the position now is
   * `position + rate * (performance.now() - positionAt) / 1000`, so a
   * progress bar can move between snapshots without a timer of its own.
   */
  readonly positionAt: number;
  /** Seconds; null while unknown, and for a live stream. */
  readonly duration: number | null;
  /** The second up to which media is buffered; null when not reported. */
  readonly buffered: number | null;
  /**
   * Where `seek` can go: from 0 to `duration` for a file, the window of a
   * live stream with DVR. Null when the source cannot seek.
   */
  readonly seekableRange: TimeRange | null;
  /** `seekableRange` has some length. */
  readonly seekable: boolean;
  /** The engine found the source to be live. */
  readonly live: boolean;
  /**
   * Where the engine plays a live stream from: a little behind the window's
   * end. Null for a source that is not live.
   */
  readonly liveEdge: number | null;
  readonly rate: number;
  /** 0 to 1. */
  readonly volume: number;
  readonly muted: boolean;
  readonly audioTracks: readonly Track[];
  readonly textTracks: readonly Track[];
  readonly qualities: readonly Quality[];
  /** The selected audio track's id. */
  readonly audioTrack: string | null;
  /** The selected text track's id; null with captions off. */
  readonly textTrack: string | null;
  /** The selected quality's id; null when the engine chooses. */
  readonly quality: string | null;
  /** The video is in a picture-in-picture window now. */
  readonly pip: boolean;
  readonly autoPip: boolean;
  readonly backgroundAudio: boolean;
  /** Set while `state` is `error`. */
  readonly error: PlayerFailure | null;
}

export type PlayerListener = (snapshot: PlayerSnapshot) => void;

export interface LoadOptions {
  /** Start playing once the source can play, rather than pause there. */
  readonly play?: boolean;
}

/**
 * Every method returns a promise. It resolves when the engine has accepted
 * the command; the snapshot reports the result when the engine reaches it.
 * It rejects with a {@link CapabilityError} or a {@link PlayerError}.
 */
export interface Player {
  readonly capabilities: PlayerCapabilities;
  readonly snapshot: PlayerSnapshot;
  /**
   * Calls `listener` with each new snapshot, never with an unchanged one and
   * not at the time of subscribing. Returns the function that unsubscribes.
   */
  subscribe(listener: PlayerListener): () => void;

  /**
   * Loads a source and resolves once it can play, paused at `startAt` (a
   * live stream at its live edge). A source that was loaded before is
   * released. A `load` that a later `load`, `stop` or `dispose` overtakes
   * rejects with `aborted`; one that fails leaves the player in `error`.
   *
   * With `play`, the engine starts playing as soon as it can, in the same
   * command (a channel change), and `load` resolves once it plays. Where
   * the system allows playback only from a gesture, it rejects with
   * `autoplay-blocked` and leaves the source loaded, paused.
   */
  load(source: Source, options?: LoadOptions): Promise<void>;
  /**
   * Loads the source again, where it was (a live stream at its live edge),
   * with its audio and text tracks selected as they were; it plays on if it
   * was playing, or if the failure interrupted playback. For a source in
   * `error` or in any loaded state.
   */
  retry(): Promise<void>;
  /** Plays; from the beginning when the source has ended. */
  play(): Promise<void>;
  pause(): Promise<void>;
  /**
   * Moves to `seconds`, held inside `seekableRange`, and for a live stream
   * no further than `liveEdge`.
   */
  seek(seconds: number): Promise<void>;
  /**
   * Moves to the live edge. Rejects with `unsupported` when the source is
   * not live.
   */
  seekToLive(): Promise<void>;
  /** Releases the source. The player is `idle` and can load again. */
  stop(): Promise<void>;
  /**
   * Releases the engine. Every later call rejects with `invalid-state`,
   * except `dispose`, which does nothing.
   */
  dispose(): Promise<void>;

  /** Playback speed; 1 is normal. Kept across sources. */
  setRate(rate: number): Promise<void>;
  /** 0 to 1. Kept across sources. */
  setVolume(level: number): Promise<void>;
  /** Kept across sources. */
  setMuted(muted: boolean): Promise<void>;
  selectAudioTrack(id: string): Promise<void>;
  /** `null` turns captions off. */
  selectTextTrack(id: string | null): Promise<void>;
  /** `null` lets the engine choose. */
  selectQuality(id: string | null): Promise<void>;

  /** Moves the video into a picture-in-picture window. */
  enterPip(): Promise<void>;
  exitPip(): Promise<void>;
  /** Enter picture-in-picture when the app leaves the foreground playing. */
  setAutoPip(enabled: boolean): Promise<void>;
  /**
   * Keep the sound playing when the app is not in the foreground. Without
   * it the target's own rule applies: a phone pauses, a browser tab plays on.
   */
  setBackgroundAudio(enabled: boolean): Promise<void>;
}

/**
 * The engine does not have this feature on this device.
 *
 * `error instanceof CapabilityError` is true for every capability error,
 * the platform's included (a host without a service), and the platform's
 * class answers the same for a player's: an app catches both with either.
 */
export class CapabilityError extends Error {
  constructor(capability: keyof PlayerCapabilities);
  readonly name: 'CapabilityError';
  /**
   * A key of `PlayerCapabilities` when a player threw it; a service's name
   * when the platform did.
   */
  readonly capability: keyof PlayerCapabilities | (string & {});
}

export class PlayerError extends Error {
  constructor(
    code: PlayerErrorCode,
    message: string,
    cause?: unknown,
    status?: number,
  );
  readonly name: 'PlayerError';
  readonly code: PlayerErrorCode;
  readonly cause?: unknown;
  /** The HTTP status of the response that failed, when one did. */
  readonly status?: number;
}

/** The snapshot of a player with nothing loaded. */
export const IDLE_SNAPSHOT: PlayerSnapshot;
