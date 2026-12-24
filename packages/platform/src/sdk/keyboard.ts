import { insets, keyboard, windowSize, type Insets } from './viewport.js';
import type { Rect } from './input.js';

export interface KeyboardState {
  /** The software keyboard currently covers part of the window. */
  visible(): boolean;
  /** Logical units covered at the bottom of the window. */
  height(): number;
  /** Full IME inset (only `bottom` is normally non-zero). */
  insets(): Insets;
  /** Height of the currently visible content area. */
  availableHeight(): number;
}

/**
 * Reactive keyboard state over `keyboard()`, which the host publishes from
 * Android `WindowInsets.Type.ime()`, iOS keyboard notifications, or the
 * web's VirtualKeyboard API and `visualViewport`.
 */
export function useKeyboard(): KeyboardState {
  return {
    visible: () => keyboard().height > 0,
    height: () => keyboard().height,
    insets: () => insets('ime'),
    availableHeight: () => Math.max(0, windowSize().height - keyboard().height),
  };
}

/** Anything that reveals a range only as far as needed: a scroll engine. */
interface Scroll {
  reveal(start: number, end: number, visible: number, duration?: number): void;
}

/**
 * Keep a focused field above the keyboard. Mirrors Flutter's
 * `Scrollable.ensureVisible` and Android's `adjustResize`: the scroll offset
 * changes, not the field's layout position.
 *
 * @param scroll  what scrolls the field, such as a `createScrollEngine`
 * @param start   field top in content coordinates
 * @param end     field bottom in content coordinates
 * @param visible visible content height (before the keyboard)
 * @param duration animation length; 0 is immediate
 */
export function revealAboveKeyboard(
  scroll: Scroll,
  start: number,
  end: number,
  visible: number,
  duration = 0,
): void {
  const keyboard = useKeyboard().height();
  scroll.reveal(start, end, Math.max(0, visible - keyboard), duration);
}

export interface KeyboardAwareBoundsOptions {
  /** Set false when the field is in a region the keyboard cannot cover. */
  avoid?: boolean;
  /** Space to keep between the field and the keyboard. */
  margin?: number;
}

/**
 * Wrap a field's bounds so the field stays above the keyboard. Use it as a
 * reactive bounds source for native controls or editors:
 *
 * ```tsx
 * const bounds = keyboardAwareBounds(() => ({ x: 16, y: 480, width: 360, height: 56 }));
 * editor.setBounds(bounds);
 * ```
 */
export function keyboardAwareBounds(
  bounds: () => Rect,
  options: KeyboardAwareBoundsOptions = {},
): () => Rect {
  const margin = options.margin ?? 12;
  return () => {
    const rect = bounds();
    if (options.avoid === false) return rect;
    const covered = keyboard().height;
    if (covered <= 0) return rect;
    const limit = windowSize().height - covered - margin;
    if (rect.y + rect.height <= limit) return rect;
    return { ...rect, y: Math.max(0, limit - rect.height) };
  };
}
