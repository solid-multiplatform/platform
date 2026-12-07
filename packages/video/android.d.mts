import type { NativePlayer } from './native.mjs';
import type { VideoPlayerPort } from './scene.mjs';
interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}
export function createAndroidPlayer(
  root: object,
  options?: { target?: 'android' | 'android-tv'; bounds?: Bounds },
): NativePlayer & {
  selectQuality(id: string): Promise<void>;
  /** Playback speed, for the loaded source and every later one. */
  setRate(rate: number): Promise<void>;
  /** The loaded video's size in pixels; undefined before it is known. */
  videoSize(): { width: number; height: number } | undefined;
};

/**
 * The Media3 engine as the `videoPlayer` service of an Android or Android TV
 * app: `installServices({ videoPlayer: androidVideo })`.
 */
export const androidVideo: VideoPlayerPort;
