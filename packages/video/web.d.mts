import type { VideoPlayerPort } from './scene.mjs';

export interface WebVideoOptions {
  /**
   * How HLS plays: `auto` (the default) uses the platform's own player on
   * Safari, iOS, Tizen and webOS and hls.js over Media Source Extensions
   * elsewhere; `mse` always uses hls.js, `native` always the element.
   */
  hls?: 'auto' | 'mse' | 'native';
}

/**
 * The `videoPlayer` service for a browser (web, and the browser TVs that
 * play through a `<video>` element), without DRM.
 */
export const webVideo: VideoPlayerPort;
/** The same, with options. */
export function createWebVideo(options?: WebVideoOptions): VideoPlayerPort;
/**
 * The same, with DRM for media files: the browser's key systems are probed
 * once, and become `capabilities.drm`.
 */
export function loadWebVideo(
  options?: WebVideoOptions,
): Promise<VideoPlayerPort>;
