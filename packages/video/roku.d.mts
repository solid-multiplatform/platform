import type { Player } from './contract.mjs';
import type { VideoPlayerPort } from './scene.mjs';

/**
 * The Roku host's video bridge: the `container` of a surface of its
 * `videoSurface` service (`hosts/roku/video-surface.ts`), the SolidApp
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
}

/**
 * A player on the Roku host's `Video` layer, below the app's scene, over a
 * surface's bridge. Throws a `PlayerError` with the code
 * `engine-unavailable` without one.
 */
export function createRokuPlayer(bridge: RokuVideoBridge): Player;

/**
 * The SceneGraph engine as the `videoPlayer` service of a Roku app:
 * `installServices({ videoPlayer: rokuVideo })`.
 */
export const rokuVideo: VideoPlayerPort;
