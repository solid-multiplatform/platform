import type { Rect } from '../../sdk/input.js';
import { viewport } from '../../sdk/viewport.js';

/** Distance between an anchored overlay and its anchor, in scene units. */
export const OVERLAY_GAP = 8;

/**
 * The rectangle a framework overlay may draw in, in window coordinates: the
 * viewport less the safe area on each edge and less the software keyboard at
 * the bottom. Overlays place their panels in window coordinates (their
 * `Modal` passes `useSafeArea={false}`) and keep them inside this rectangle,
 * so the insets are applied exactly once.
 *
 * This is the one place overlay code reads the insets.
 */
export function overlayRoom(): Rect {
  const v = viewport();
  const safe = v.insets.safeArea;
  const bottom = Math.max(safe.bottom, v.insets.ime.bottom);
  return {
    x: safe.left,
    y: safe.top,
    width: Math.max(0, v.width - safe.left - safe.right),
    height: Math.max(0, v.height - safe.top - bottom),
  };
}
