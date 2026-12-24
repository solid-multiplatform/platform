/**
 * Declarations of `core.mjs`: the vendored session types and coordinator
 * that `native.mjs` and the Android, Apple and Roku players still use (see
 * PROVENANCE.md). They are the pinned upstream declarations, gathered in one
 * file; the browser engines they also described are gone.
 */
/**
 * The only playback seam used by the shared TV UI.  It deliberately accepts an
 * already-selected delivery URL: choosing a source and choosing a server
 * delivery rung belong to the product/backend, never to a device adapter.
 */
export type PlayerPlatform = 'tizen' | 'vizio' | 'html5' | 'tauri';
export type PlaybackKind = 'vod' | 'live';
export type PlayerState =
  | 'idle'
  | 'opening'
  | 'ready'
  | 'playing'
  | 'paused'
  | 'buffering'
  | 'ended'
  | 'stopped'
  | 'error'
  | 'disposed';
export type CapabilityResult = 'supported' | 'unsupported' | 'probe-required';
export interface PlayerCapabilities {
  readonly platform: PlayerPlatform;
  readonly engine: string;
  readonly directNative: CapabilityResult;
  readonly adaptiveStreaming: CapabilityResult;
  readonly drm: CapabilityResult;
  readonly canSetVolume?: boolean;
  readonly canPause: boolean;
  readonly canSeek: boolean;
  readonly canSelectAudioTrack: boolean;
  readonly canSelectTextTrack: boolean;
  readonly canDisableTextTrack: boolean;
  readonly canUseCookies: boolean;
  readonly canUseUserAgent: boolean;
  readonly limitations: readonly string[];
}
export interface PlayerTrack {
  readonly codec?: string;
  readonly delivery?: 'local' | 'server';
  readonly inputIndex?: number;
  readonly id: string;
  readonly label: string;
  readonly language?: string;
  readonly available: boolean;
}
export interface PlayerTracks {
  readonly audio: readonly PlayerTrack[];
  readonly text: readonly PlayerTrack[];
  readonly selectedAudioId: string | null;
  readonly selectedTextId: string | null;
}
export interface PlayerTime {
  readonly positionSeconds: number;
  /** Null represents a live or engine-unknown duration. */
  readonly durationSeconds: number | null;
  /**
   * Furthest second the engine already holds decoded data for. Null or
   * omitted when the engine cannot report it; sessions never fake it.
   */
  readonly bufferedEndSeconds?: number | null;
  /**
   * False when the engine reports the loaded media as unseekable, e.g. a VOD
   * from an origin without range support. Omitted when the engine does not
   * track it; the duration gates seeking as before.
   */
  readonly seekable?: boolean;
  readonly bufferedRanges?: readonly {
    start: number;
    end: number;
  }[];
  readonly liveWindow?: {
    readonly start: number;
    readonly end: number;
    readonly target: number;
  };
}
export type MediaFailureReason =
  | 'container'
  | 'video-codec'
  | 'audio-codec'
  | 'rendering'
  | 'performance'
  | 'network'
  | 'authorization'
  | 'autoplay';
export interface PlayerQuality {
  readonly id: string;
  readonly label: string;
  readonly width: number;
  readonly height: number;
  readonly bitrate: number;
}
export interface PlaybackEngineEvidence {
  readonly engine: 'webcodecs' | 'native' | 'mse';
  readonly codec: string;
  readonly evidence: 'unknown' | 'advertised' | 'decoded';
  readonly maxWidth?: number;
  readonly maxHeight?: number;
  readonly maxFrameRate?: number;
  readonly bitDepth?: number;
  readonly hdr?: boolean;
  readonly profile?: string;
  readonly maxLevel?: number;
  readonly containers?: readonly string[];
  readonly maxChannels?: number;
  readonly sampleRates?: readonly number[];
}
export interface BrowserMediaCapabilities {
  readonly version: 1;
  readonly inspectOriginal: boolean;
  readonly localRemux: boolean;
  readonly fmp4: boolean;
  readonly engines: readonly PlaybackEngineEvidence[];
}
export type PlayerErrorCode =
  | 'authorization-unsupported'
  | 'connection-failed'
  | 'engine-unavailable'
  | 'invalid-state'
  | 'prepare-failed'
  | 'seek-failed'
  | 'unsupported-operation'
  | 'unsupported-format'
  | 'autoplay-blocked'
  | 'authorization-failed'
  | 'expired-source'
  | 'performance-limited'
  | 'unknown';
export interface PlayerFailure {
  readonly selection?: {
    readonly audioTrackIndex?: number;
    readonly subtitleTrackIndex?: number;
  };
  readonly code: PlayerErrorCode;
  readonly message: string;
  readonly cause?: unknown;
  readonly reason?: MediaFailureReason;
}
export interface PlayerDiagnostics {
  readonly engine: string;
  readonly transport: 'hls' | 'file';
  readonly networkTransport?: 'browser-proxy' | 'direct' | 'native-http';
  /** The native engine serving a desktop session, e.g. 'mpv' or 'gstreamer'. */
  readonly backend?: string;
  readonly videoCodec?: string;
  readonly audioCodec?: string;
  readonly width?: number;
  readonly height?: number;
  readonly fallbackReason?: string;
  readonly decision?:
    | 'original'
    | 'local-remux'
    | 'server-remux'
    | 'audio-conversion'
    | 'video-conversion';
  readonly firstFrameMs?: number;
  readonly droppedFrames?: number;
  readonly presentedFrames?: number;
  readonly decodedFrames?: number;
  readonly videoFrames?: number;
  readonly mediaPositionSeconds?: number;
  readonly videoFrameProgress?:
    | 'unavailable'
    | 'observing'
    | 'advancing'
    | 'stalled';
  readonly videoFrameAgeMs?: number;
  readonly presentationEvidence?: 'media-progress';
  readonly estimatedAvSkewMs?: number;
  readonly presentedPositionSeconds?: number;
  readonly frameTiming?: 'verified' | 'unavailable';
}
export interface PlayerSnapshot {
  readonly notice?: string;
  readonly qualities?: readonly PlayerQuality[];
  readonly selectedQualityId?: string;
  readonly metadata?: {
    readonly title?: string;
    readonly artist?: string;
  };
  readonly captions?: readonly string[];
  readonly diagnostics?: PlayerDiagnostics;
  readonly volume?: {
    readonly level: number;
    readonly muted: boolean;
  };
  readonly sessionId: number;
  readonly state: PlayerState;
  readonly kind: PlaybackKind | null;
  readonly time: PlayerTime;
  readonly tracks: PlayerTracks;
  readonly error: PlayerFailure | null;
}
export interface PlaybackAuthorization {
  /** Required upstream headers for a native direct delivery, never backend auth. */
  readonly headers?: Readonly<Record<string, string>>;
  /** A server-provided Cookie header. The Vizio/HTML adapter cannot apply it. */
  readonly cookie?: string;
  /** A server-provided User-Agent. The Vizio/HTML adapter cannot apply it. */
  readonly userAgent?: string;
}
export interface OpenPlayerRequest {
  readonly audioTrackId?: string;
  readonly textTrackId?: string | null;
  readonly qualityId?: string;
  readonly preferredAudioLanguage?: string;
  readonly preferredSubtitleLanguage?: string;
  /** The exact source/delivery result selected outside this adapter. */
  readonly url: string;
  readonly kind: PlaybackKind;
  /** Native timeline position within this delivered URL. */
  readonly startAtSeconds?: number;
  /** Explicit audio-only consumers may opt out of first-video-frame validation. */
  readonly expectedVideo?: boolean;
  /** Remaining caller-owned startup budget; adapters do not restart it. */
  readonly startupBudgetMs?: number;
  /** Absolute title time represented by native position zero for managed output. */
  readonly timelineOffsetSeconds?: number;
  /**
   * `managed` output is a rolling HLS window that a streaming engine must buffer
   * against; `direct` is the untouched original delivery. Omitted keeps the
   * file-decoder preference.
   */
  readonly deliveryMode?: 'direct' | 'managed';
  /** Container of this delivery, e.g. `hls` or `mp4`. */
  readonly deliveryFormat?: string;
  readonly deliveryDecision?: PlayerDiagnostics['decision'];
  /**
   * The title's full length in seconds as known by the server. Managed output is
   * a rolling HLS window, so an engine duration describes only the buffered part
   * and must never be published as the title length.
   */
  readonly timelineDurationSeconds?: number;
  /**
   * True only for an original-file delivery, where the engine's own duration is
   * real evidence and may refine the server total upward.
   */
  readonly adoptEngineDuration?: boolean;
  readonly paused?: boolean;
  readonly authorization?: PlaybackAuthorization;
}
export type PlayerListener = (snapshot: PlayerSnapshot) => void;
export interface Player {
  loadTextTracks?(): Promise<void>;
  loadAudioTracks?(): Promise<void>;
  selectQuality?(id: string): Promise<void>;
  preview?(positionSeconds: number): Promise<Blob | null>;
  readonly capabilities: PlayerCapabilities;
  readonly snapshot: PlayerSnapshot;
  setVolume?(level: number): Promise<void>;
  setMuted?(muted: boolean): Promise<void>;
  /** Native surfaces use this presentation command; DOM surfaces use host CSS. */
  setPictureMode?(mode: 'fit' | 'fill'): Promise<void>;
  open(request: OpenPlayerRequest): Promise<void>;
  play(): Promise<void>;
  pause(): Promise<void>;
  seek(positionSeconds: number): Promise<void>;
  stop(): Promise<void>;
  dispose(): Promise<void>;
  selectAudioTrack(trackId: string): Promise<void>;
  selectTextTrack(trackId: string | null): Promise<void>;
  subscribe(listener: PlayerListener): () => void;
}
export declare class PlayerOperationError extends Error {
  readonly cause?: unknown | undefined;
  readonly reason?: MediaFailureReason | undefined;
  readonly selection?: PlayerFailure['selection'];
  readonly code: PlayerErrorCode;
  constructor(
    code: PlayerErrorCode,
    message: string,
    cause?: unknown | undefined,
    reason?: MediaFailureReason | undefined,
    selection?: PlayerFailure['selection'],
  );
  toFailure(): PlayerFailure;
}
/**
 * Mirrors the Roku player's duration rule: the server-known title length is
 * authoritative, and only an original-file engine may raise it. A rolling
 * managed window therefore never becomes the seek bar's duration.
 */
export declare function timelineDuration(
  authoritativeSeconds: number | undefined,
  engineSeconds: number | null,
  adoptEngineDuration?: boolean,
): number | null;
/** A native seek target inside the delivery: never negative, never past its end. */
export declare function boundedPosition(
  position: number,
  duration: number | null,
): number;
/**
 * The seek bar's length only grows. Mirrors the Roku player, where a later or
 * re-read engine value can raise the known duration but never shorten it.
 */
export declare function growOnlyDuration(
  previous: number | null,
  next: number | null,
): number | null;
/**
 * The server playback contract the controller and applications share. The
 * application binds its own API client to these shapes; the controller never
 * imports application or catalog code.
 */
/** A WebCodecs demuxer path: the original container is served instead of HLS. */
export interface DirectFileCapabilities {
  readonly directFiles?: boolean;
  readonly directVideoCodecs?: readonly string[];
  readonly directAudioCodecs?: readonly string[];
}
export interface PlaybackCapabilities extends DirectFileCapabilities {
  readonly browser?: BrowserMediaCapabilities;
  readonly maxWidth: number;
  readonly maxHeight: number;
  readonly h264: boolean;
  readonly hevc: boolean;
  readonly aac: boolean;
  readonly directPlay: boolean;
  readonly directMp4?: boolean;
  readonly directHls?: boolean;
  /**
   * The client plays the ORIGINAL absolute source URL itself through a native
   * engine. This is a capability, not a ban on an authorized gateway fallback.
   */
  readonly directUrls?: boolean;
  readonly hevcSdr: boolean;
}
/** The request that starts or restarts one server playback session. */
export interface PlaybackStart {
  readonly conversionReason?: MediaFailureReason;
  readonly streamId?: string;
  readonly channelId?: string;
  readonly position?: number;
  readonly capabilities: PlaybackCapabilities;
  readonly forceTranscode?: boolean;
  readonly managedOnly?: boolean;
  readonly audioTrackIndex?: number;
  readonly audioLanguage?: string;
  readonly subtitleTrackIndex?: number;
  readonly subtitlesOff?: boolean;
  readonly startupId?: string;
}
/** One selectable stream track the server reports for a playback session. */
export interface PlaybackMediaTrack {
  readonly inputIndex: number;
  readonly codec?: string;
  readonly language?: string;
  readonly languageStatus: string;
  readonly title: string;
  readonly selected: boolean;
  readonly supported: boolean;
  readonly selectable: boolean;
}
/** The server's opaque playback session as the controller and app consume it. */
export interface PlaybackSessionView {
  /** V2 delivery authority, independent from the gateway's processing mode. */
  readonly deliveryKind?: 'direct' | 'gateway';
  readonly preferredAudioLanguage?: string;
  readonly preferredSubtitleLanguage?: string;
  readonly headers: {
    readonly [key: string]: string;
  };
  readonly id: string;
  readonly url: string;
  readonly format: string;
  readonly mode: string;
  readonly videoMode: string;
  readonly audioMode: string;
  readonly position: number;
  /** Original-media clock already applied by a gateway cut; player time starts at zero. */
  readonly timelineOffsetSeconds?: number;
  readonly live: boolean;
  readonly duration: number;
  readonly audioTracks: readonly PlaybackMediaTrack[];
  readonly subtitleTracks: readonly PlaybackMediaTrack[];
  readonly subtitlesSupported: boolean;
  /** Source credentials a direct-URL session carries for native playback. */
  readonly authorization?: PlaybackAuthorization;
}
/** A playback-port refusal: an HTTP-like status, with 0 meaning transport failure. */
export interface PlaybackBackendError extends Error {
  readonly status: number;
}

/** Internal session gate: adapters call `isCurrent` from every async callback. */
export declare abstract class SessionPlayer implements Player {
  abstract readonly capabilities: Player['capabilities'];
  private listeners;
  private currentSession;
  private nextSession;
  private currentSnapshot;
  get snapshot(): PlayerSnapshot;
  subscribe(listener: PlayerListener): () => void;
  protected startSession(kind: PlaybackKind): number;
  protected isCurrent(sessionId: number): boolean;
  /** An operation outside a live session is a programming error, not a failure. */
  protected activeSessionOrThrow(): number;
  /** Makes every previous callback inert. */
  protected invalidateSession(): void;
  protected update(
    sessionId: number,
    patch: {
      diagnostics?: PlayerSnapshot['diagnostics'];
      volume?: PlayerSnapshot['volume'];
      state?: PlayerState;
      time?: PlayerTime;
      tracks?: PlayerTracks;
      error?: PlayerFailure | null;
      qualities?: PlayerSnapshot['qualities'];
      selectedQualityId?: string;
      metadata?: PlayerSnapshot['metadata'];
      captions?: PlayerSnapshot['captions'];
      notice?: PlayerSnapshot['notice'];
    },
  ): void;
  protected terminal(state: Extract<PlayerState, 'stopped' | 'disposed'>): void;
  protected fail(sessionId: number, error: PlayerFailure): void;
  private publish;
  abstract open(request: Parameters<Player['open']>[0]): Promise<void>;
  abstract play(): Promise<void>;
  abstract pause(): Promise<void>;
  abstract seek(positionSeconds: number): Promise<void>;
  abstract stop(): Promise<void>;
  abstract dispose(): Promise<void>;
  abstract selectAudioTrack(trackId: string): Promise<void>;
  abstract selectTextTrack(trackId: string | null): Promise<void>;
}

/**
 * The catalog identity the controller needs to start playback. Applications
 * bind their own richer item and source types through the generic parameters.
 */
export interface PlaybackIntentItem {
  readonly id: string;
  readonly type: string;
}
export interface PlaybackIntentSource {
  readonly id: string;
}
/** A source is always explicit for ordinary VOD and Resume flows. */
export interface SessionStartIntent<
  Item extends PlaybackIntentItem = PlaybackIntentItem,
  Source extends PlaybackIntentSource = PlaybackIntentSource,
> {
  readonly item: Item;
  readonly source?: Source;
  readonly position?: number;
}
export interface TrackReplacement {
  readonly audioTrackIndex?: number;
  readonly subtitleTrackIndex?: number;
  readonly subtitlesOff?: boolean;
}
export interface PlaybackControllerActive<
  Item extends PlaybackIntentItem = PlaybackIntentItem,
  Source extends PlaybackIntentSource = PlaybackIntentSource,
> {
  readonly intent: SessionStartIntent<Item, Source>;
  readonly session: PlaybackSessionView;
  readonly request: PlaybackStart;
}
export type PlaybackControllerState =
  | 'idle'
  | 'opening'
  | 'playing'
  | 'replacing'
  | 'preparing-next'
  | 'stopped'
  | 'error';
export interface PlaybackControllerSnapshot<
  Item extends PlaybackIntentItem = PlaybackIntentItem,
  Source extends PlaybackIntentSource = PlaybackIntentSource,
> {
  readonly state: PlaybackControllerState;
  readonly active: PlaybackControllerActive<Item, Source> | null;
  readonly error: Error | null;
}
export type PlaybackControllerListener<
  Item extends PlaybackIntentItem = PlaybackIntentItem,
  Source extends PlaybackIntentSource = PlaybackIntentSource,
> = (snapshot: PlaybackControllerSnapshot<Item, Source>) => void;
/**
 * The server playback port this controller coordinates. The application binds
 * its own API client; startPlayback rejections are `Error`s carrying an
 * HTTP-like `status` where 0 means transport failure.
 */
export interface PlaybackBackend {
  startPlayback(
    request: PlaybackStart,
    options?: {
      readonly signal?: AbortSignal;
    },
  ): Promise<PlaybackSessionView>;
  stopPlayback(sessionId: string): Promise<void>;
  /** A local transport can explicitly forbid server conversion for its admitted session. */
  canConvertPlayback?(sessionId: string): boolean;
  remainingStartupBudget?(sessionId: string): Promise<number | undefined>;
}
export interface PlaybackSessionControllerOptions {
  readonly player: Player;
  readonly retireOnReplace?: boolean;
  readonly backend: PlaybackBackend;
  readonly capabilities:
    | PlaybackCapabilities
    | (() => Promise<PlaybackCapabilities>);
}
/**
 * Coordinates the server's opaque playback session with one device adapter.
 * It never discovers or ranks a replacement source. On managed seeks/tracks it
 * starts one replacement for the same selected source and restores the old
 * session if the device cannot open the candidate.
 */
export declare class PlaybackSessionController<
  Item extends PlaybackIntentItem = PlaybackIntentItem,
  Source extends PlaybackIntentSource = PlaybackIntentSource,
> {
  private readonly options;
  private readonly listeners;
  private current;
  private nextGeneration;
  private operationGeneration;
  private readonly pendingStarts;
  private nextOperation;
  private prepareSession;
  private activePlayerSessionId;
  private retiringPresentation?;
  private pausedPlayerSessionId;
  private readonly recoveredSessions;
  /** The one next-operation Back is allowed to restore after adapter open. */
  private restoreRequestedOperation;
  private currentSnapshot;
  constructor(options: PlaybackSessionControllerOptions);
  get snapshot(): PlaybackControllerSnapshot<Item, Source>;
  subscribe(listener: PlaybackControllerListener<Item, Source>): () => void;
  start(
    intent: SessionStartIntent<Item, Source>,
  ): Promise<PlaybackControllerActive<Item, Source>>;
  /** Observe the actual adapter snapshot, including decoder failures after open. */
  recoverPlayback(snapshot: PlayerSnapshot): Promise<boolean>;
  seek(position: number): Promise<void>;
  /**
   * Repeated seeks: a replacement that is superseded before it starts is
   * abandoned at once instead of finishing a second managed session. Every
   * started session holds provider capacity, so rapid presses would otherwise
   * exhaust the provider's connection budget and be refused with 429.
   */
  seekFrom(
    resolvePosition: () => number,
    currentPosition: () => number,
  ): Promise<void>;
  replaceTracks(selection: TrackReplacement): Promise<void>;
  /**
   * The resolver is supplied by the UI/backend continuation flow. It must
   * provide the bounded next source already chosen by that flow; this module
   * never falls through to a different provider.
   */
  prepareNext(
    resolveNext: () => Promise<SessionStartIntent<Item, Source> | null>,
  ): Promise<void>;
  /**
   * Back requests restoration if AVPlay/HTML media has already switched to a
   * next candidate. Internal replacement and stop callers pass false: their
   * newer operation owns the adapter and an old operation must stay inert.
   */
  cancelNext(restoreOutgoing?: boolean): void;
  stop(options?: { releaseBeforePlayer?: boolean }): Promise<void>;
  private transition;
  private restore;
  /** An invalidated UI operation either yields the current owner or AbortError. */
  private cancelledResult;
  private resolveCapabilities;
  private requireActive;
  private publish;
}

/** Validate source-only credentials before handing them to a platform engine. */
export declare function checkedSourceAuthorization(
  input?: PlaybackAuthorization,
): PlaybackAuthorization | undefined;
