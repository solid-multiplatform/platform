import type { CursorStyle } from '../../sdk/cursor.js';

const documentRoot = (): HTMLElement | undefined =>
  typeof document === 'undefined' ? undefined : document.documentElement;

/** Apply a cursor style to the host document. A no-op without a DOM. */
export function setCursor(style: CursorStyle = 'default'): void {
  const root = documentRoot();
  if (root) root.style.cursor = style;
}

/** Remove the inline cursor so the host stylesheet applies again. */
export function resetCursor(): void {
  const root = documentRoot();
  if (root) root.style.cursor = '';
}
