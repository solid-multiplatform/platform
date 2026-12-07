import type { NativePlayer } from './native.mjs';
import type { VideoPlayerPort } from './scene.mjs';
interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}
export function createApplePlayer(
  root: object,
  options?: { target?: 'ios' | 'apple-tv'; bounds?: Bounds },
): NativePlayer;

export const appleVideo: VideoPlayerPort;
export const appleTVVideo: VideoPlayerPort;
