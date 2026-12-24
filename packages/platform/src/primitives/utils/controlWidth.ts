import type { Theme } from '../../sdk/theme.jsx';
import { insets, windowSize } from '../../sdk/viewport.js';

/**
 * The width of a control whose props give none (a select, a checkbox or
 * radio row, a gesture alternative): a menu's width, which grows with the OS
 * text size, but never wider than the window's safe width less the family's
 * gutter on each side. At a large text size on a narrow phone the control
 * stays on the screen and its label is cut, instead of the control running
 * off it. Reads only the window's width and side insets: the keyboard does
 * not resize a control.
 */
export function controlWidth(theme: Theme): number {
  const safe = insets('safeArea');
  return Math.max(
    0,
    Math.min(
      theme.metrics.menuWidth,
      windowSize().width - safe.left - safe.right - 2 * theme.metrics.gutter,
    ),
  );
}
