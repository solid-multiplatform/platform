/**
 * Where a playback engine draws. A host can provide an underlay that shows
 * through the scene's cutout, or publish textures for the scene to draw.
 *
 * The platform carries no player. `@solid-multiplatform/video` has the
 * engines and the `<Video>` component, which asks for this service.
 */
import type { SceneTexture } from '@solid-multiplatform/renderer/contracts';

/** A rectangle in scene coordinates. */
export interface VideoSurfaceRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One surface under the scene. Hidden until it is first placed. */
export interface VideoSurface {
  /**
   * What an engine fills: an `HTMLElement` on the web, a layout on a native
   * host. The engine's own view takes the whole of it.
   */
  readonly container: unknown;
  /** Puts the surface at `rect` and shows it. */
  place(rect: VideoSurfaceRect): void;
  /** A scene-drawn surface publishes each new texture, or clears with undefined. */
  subscribeTexture?(
    listener: (texture: SceneTexture | undefined) => void,
  ): () => void;
  /**
   * While `alone`, the surface fills the host's window and the scene is not
   * shown over it; afterwards it is back where it was placed. For a mode in
   * which the system shows the whole window small: picture-in-picture on
   * Android. A host whose window is never shrunk has no such method.
   */
  fullWindow?(alone: boolean): void;
  /** Takes the surface away for good. */
  release(): void;
}

export interface VideoSurfacePort {
  /** A new surface, and the `cutout` shader registered with the scene. */
  create(): VideoSurface;
}

declare module './registry.js' {
  interface ServiceProviders {
    videoSurface: VideoSurfacePort;
  }
}
