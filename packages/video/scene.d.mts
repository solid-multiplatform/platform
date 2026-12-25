import type { MediaMetadata, NodeProps } from '@solid-multiplatform/platform';
import type { VideoSurface } from '@solid-multiplatform/platform/video';
import type { JSX } from 'solid-js';
import type { Player, PlayerSnapshot, Source } from './contract.mjs';

/**
 * The target's engine, as a service: `create` makes a player that draws
 * into a surface of the host. Each target module of this package has one
 * (`webVideo` in `/web`); the app's entry for that target installs it.
 */
export interface VideoPlayerPort {
  create(surface: VideoSurface): Player;
}

declare module '@solid-multiplatform/platform/services' {
  interface ServiceProviders {
    videoPlayer: VideoPlayerPort;
  }
}

export interface VideoProps extends Omit<
  NodeProps,
  'src' | 'color' | 'shader' | 'borderRadius'
> {
  /** What to play. Changing it loads the new source; none stops. */
  src?: string | Source;
  /** Play as soon as the source has loaded. */
  autoplay?: boolean;
  /** Corner radius of the video: a number, or four for the corners. */
  borderRadius?: number | [number, number, number, number];
  /**
   * Puts the player in the system's media controls, with this title and
   * artwork: play, pause, stop and seek from a lock screen, a notification,
   * a headset or a remote reach the player, and its state and position are
   * shown there. Nothing is wired without it, or on a host with no
   * `mediaSession` service.
   */
  mediaSession?: MediaMetadata;
  /** The player, once the host's surface and the engine exist. */
  onPlayer?(player: Player): void;
  onSnapshot?(snapshot: PlayerSnapshot): void;
  /**
   * A load or play that failed, or a host without `videoSurface` or
   * `videoPlayer` (a `CapabilityError`). Without it the failure is an
   * unhandled rejection.
   */
  onError?(error: unknown): void;
}

/**
 * A scene node that shows a video under the scene, through a cut at the
 * node's own rectangle. Its children draw over the video. Only what of the
 * node is seen shows: what its clipping ancestors and the scene's edges
 * leave, and nothing at a world alpha of 0 (hidden, not paused).
 */
export function Video(props: VideoProps): JSX.Element;
