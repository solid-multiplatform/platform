import type { Player, SourceMetadata } from './contract.mjs';

/** The host's `mediaSession` port: the remote's transport keys on Roku. */
export interface RokuMediaSession {
  setMetadata(metadata: SourceMetadata): void;
  setPlaybackState(state: 'none' | 'paused' | 'playing'): void;
  setPositionState?(state: {
    duration: number;
    position: number;
    playbackRate?: number;
  }): void;
  setActionHandler(
    action:
      | 'play'
      | 'pause'
      | 'stop'
      | 'seekbackward'
      | 'seekforward'
      | 'seekto'
      | 'nexttrack'
      | 'previoustrack',
    handler: ((details?: { seekTime: number }) => void) | undefined,
  ): void;
}

/**
 * The Roku host's video bridge (`hosts/roku/anchor.tsx`): the SolidApp
 * anchor's `videocommand` and `videoevent` fields, which
 * `components/SolidVideo.brs` serves.
 */
export interface RokuVideoBridge {
  /** One JSON array of commands: the anchor's `videocommand` field. */
  send(commands: string): void;
  /**
   * Calls `listener` with what the host writes to `videoevent`, parsed: a
   * JSON array of events. Returns the function that unsubscribes.
   */
  subscribe(listener: (events: unknown) => void): () => void;
  /**
   * The device's answers, every key true or false (`widevine`,
   * `playready`, ...); undefined until they are in.
   */
  features?(): Readonly<Record<string, boolean>> | undefined;
  mediaSession?: RokuMediaSession;
}

export interface RokuPlayerOptions {
  /** The bridge; by default the one the Roku host installs. */
  host?: RokuVideoBridge;
  /**
   * Puts the player in the host's `mediaSession` service, with this title:
   * the remote's play, pause, stop, rewind and fast-forward keys reach it.
   * Nothing is wired without it.
   */
  mediaSession?: SourceMetadata;
}

/**
 * A player on the Roku host's `Video` layer, below the app's scene. Throws a
 * `PlayerError` with the code `engine-unavailable` outside the Roku host.
 */
export function createRokuPlayer(options?: RokuPlayerOptions): Player;
