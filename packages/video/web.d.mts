import type { VideoPlayerPort } from './scene.mjs';

/**
 * The `videoPlayer` service for a browser (web, and the browser TVs that
 * play through a `<video>` element).
 */
export const webVideo: VideoPlayerPort;
export function loadWebVideo(): Promise<VideoPlayerPort>;
