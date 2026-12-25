import type {
  SceneMemoryInfo,
  SceneRenderer,
} from '@solid-multiplatform/renderer/contracts';
import { getRenderer } from '../core/lightningInit.js';
import { deviceMemory } from './device.js';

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

/** What {@link imageMemoryBudget} reads: the sdk's `deviceMemory()`. */
export interface ImageBudgetInput {
  /** The memory this process may use, in MiB, where the OS says. */
  appLimitMb?: number;
  /** Physical memory in GiB. */
  deviceMemoryGb?: number;
  lowMemory: boolean;
}

const MIB = 2 ** 20;
const clamp = (value: number, min: number, max: number) =>
  value < min ? min : value > max ? max : value;

/**
 * The texture byte budget for this device, or undefined when the host says
 * nothing about its memory (the renderer keeps its default). From the OS's
 * per-app limit when known: 30 % of it (20 % on a low-memory device), from
 * 48 to 512 MiB. Else from physical memory: 48 MiB a GiB, from 64 to
 * 512 MiB, three quarters of that on a low-memory device. Both slopes are
 * starting points, to be settled by device measurements. `mountApp` applies
 * it once, never above a budget the host or the app already set.
 */
export function imageMemoryBudget(
  info: ImageBudgetInput = deviceMemory(),
): number | undefined {
  const app = info.appLimitMb;
  if (app !== undefined && app > 0) {
    const share = info.lowMemory ? 0.2 : 0.3;
    return Math.round(clamp(share * app * MIB, 48 * MIB, 512 * MIB));
  }
  const gb = info.deviceMemoryGb;
  if (gb !== undefined && gb > 0) {
    const budget = clamp(gb * 48 * MIB, 64 * MIB, 512 * MIB);
    return Math.round(info.lowMemory ? budget * 0.75 : budget);
  }
  return undefined;
}

/**
 * Free image memory now: `'moderate'` frees every texture no node shows,
 * `'critical'` also the decoded images nobody waits for any more. A texture
 * a node shows is never freed. Does nothing on a backend without
 * `capabilities.images.trim`. `mountApp` calls it when the system reports
 * memory pressure.
 */
export function trimImageMemory(level: 'moderate' | 'critical'): void {
  const renderer = getRenderer() as SceneRenderer | undefined;
  renderer?.trimMemory?.(level);
}
