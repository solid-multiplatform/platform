/**
 * Where a playback engine draws: a surface the host puts under the scene.
 * The scene stays on top and is cut open over the surface (the `cutout`
 * shader), so the video shows through and the app's own nodes draw over it.
 *
 * The platform carries no player. `@solid-multiplatform/video` has the
 * engines and the `<Video>` component, which asks for this service.
 */

/** A rectangle in scene coordinates. */
export interface VideoSurfaceRect {
  x: number;
  y: number;
  width: number;
  height: number;
  /**
   * The part of the rectangle that is seen, in scene coordinates: what the
   * node's clipping ancestors and the scene's edges leave of it. Empty (no
   * width or no height) when nothing of it is seen, at a world alpha of 0
   * too. Absent: all of it is seen.
   */
  clip?: { x: number; y: number; width: number; height: number };
}

/** One surface under the scene. Hidden until it is first placed. */
export interface VideoSurface {
  /**
   * What an engine fills: an `HTMLElement` on the web, a layout on a native
   * host, the bridge to the scene's one `Video` node on Roku. The engine's
   * own view takes the whole of it.
   */
  readonly container: unknown;
  /**
   * Puts the surface at `rect` and shows the part `rect.clip` leaves; hides
   * it while that part is empty. A host that cannot clip the video shows all
   * of it while any of it is seen.
   */
  place(rect: VideoSurfaceRect): void;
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
