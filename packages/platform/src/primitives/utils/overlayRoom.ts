import type { Rect } from '../../sdk/input.js';
import { viewport, type Viewport } from '../../sdk/viewport.js';

/** Distance between an anchored overlay and its anchor, in scene units. */
export const OVERLAY_GAP = 8;

export interface OverlayRoomOptions {
  /** Keep out of the software keyboard as well. Defaults to true. */
  keyboard?: boolean;
  /** Distance kept from every edge of the room. Defaults to 0. */
  margin?: number;
}

/**
 * The rectangle a framework overlay may draw in, in window coordinates: the
 * viewport less the safe area on each edge and, unless `keyboard` is false,
 * less the software keyboard at the bottom. Overlays place their panels in
 * window coordinates (their `Modal` passes `useSafeArea={false}`) and keep
 * them inside this rectangle, so the insets are applied exactly once.
 *
 * This is the one place overlay code reads the insets.
 */
export function overlayRoom(
  v: Viewport = viewport(),
  options: OverlayRoomOptions = {},
): Rect {
  const safe = v.insets.safeArea;
  const margin = options.margin ?? 0;
  const bottom =
    options.keyboard === false
      ? safe.bottom
      : Math.max(safe.bottom, v.insets.ime.bottom);
  return {
    x: safe.left + margin,
    y: safe.top + margin,
    width: Math.max(0, v.width - safe.left - safe.right - 2 * margin),
    height: Math.max(0, v.height - safe.top - bottom - 2 * margin),
  };
}
