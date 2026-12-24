import type { SceneMemoryInfo } from '@solid-multiplatform/renderer/contracts';
import { getRenderer } from '../core/lightningInit.js';

/** What {@link imageStats} returns. */
export type ImageStats =
  | ({ available: true } & SceneMemoryInfo)
  | { available: false; reason: string };

/**
 * The renderer's image memory now (`SceneMemoryInfo`): the bytes in use
 * and the budget, and, where the backend counts them, the images still on
 * their way (`pending`). Read on demand, for a HUD or a state dump: nothing
 * is sampled in between.
 */
export function imageStats(): ImageStats {
  const renderer = getRenderer() as
    | { memoryInfo?: () => SceneMemoryInfo }
    | undefined;
  if (renderer === undefined) {
    return { available: false, reason: 'no renderer' };
  }
  if (typeof renderer.memoryInfo !== 'function') {
    return {
      available: false,
      reason: 'the backend reports no image memory',
    };
  }
  return { available: true, ...renderer.memoryInfo() };
}
