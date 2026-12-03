import type { VideoSurfacePort } from '@solid-multiplatform/platform/video';
import type { VideoPlayerPort } from './scene.mjs';

/** Host service providers, absent when the installed runtime has no libmpv. */
export function desktopVideo(): {
  videoSurface?: VideoSurfacePort;
  videoPlayer?: VideoPlayerPort;
};
