import { activeElement } from '../../core/activeElement.js';
import { normalizeWheelDelta } from '../../sdk/scroll.js';
export const browserKeyTarget = () =>
  typeof document === 'undefined' ? undefined : document;
import type { Point, PointerSink } from '../../sdk/input.js';

/**
 * Feeds a page element's pointer events to `sink`. `project` turns client
 * coordinates into scene coordinates.
 */
export function bindPointerEvents(
  element: HTMLElement,
  sink: PointerSink,
  project: (x: number, y: number) => Point,
) {
  const events = new AbortController();
  const opts = { signal: events.signal };
  element.addEventListener(
    'pointerdown',
    (e) => {
      if (e.button !== 0) return;
      if (sink.down(e.pointerId, project(e.clientX, e.clientY))) {
        element.setPointerCapture(e.pointerId);
        e.preventDefault();
      }
    },
    opts,
  );
  element.addEventListener(
    'pointermove',
    (e) =>
      sink.move(
        e.pointerId,
        project(e.clientX, e.clientY),
        e.pointerType !== 'touch',
      ),
    opts,
  );
  element.addEventListener(
    'pointerup',
    (e) => sink.up(e.pointerId, project(e.clientX, e.clientY)),
    opts,
  );
  element.addEventListener(
    'pointercancel',
    (e) => sink.cancel(e.pointerId),
    opts,
  );
  element.addEventListener(
    'lostpointercapture',
    (e) => sink.cancel(e.pointerId),
    opts,
  );
  element.addEventListener('pointerleave', () => sink.leave(), opts);
  // A secondary click opens the context menu of the node under the pointer.
  // The browser's own menu is for the page, not an app drawn in a canvas.
  element.addEventListener(
    'contextmenu',
    (e) => {
      // A host editor's <input> owns its platform menu; a scene needs to
      // suppress the canvas's document menu.
      const target = e.target as HTMLElement | null;
      if (
        target !== null &&
        target !== element &&
        typeof target.closest === 'function' &&
        target.closest('input, textarea, [contenteditable]') !== null
      ) {
        return;
      }
      e.preventDefault();
      sink.context?.(project(e.clientX, e.clientY));
    },
    opts,
  );
  // The keyboard's context-menu key, and Shift+F10 as on Windows and Linux
  // (macOS's Full Keyboard Access), opens the menu of the focused control:
  // a context menu must not be reachable only with a mouse.
  element.ownerDocument?.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return;
      // A native editor's own menu key belongs to the editor.
      const target = e.target as HTMLElement | null;
      if (
        target !== null &&
        typeof target.closest === 'function' &&
        target.closest('input, textarea, [contenteditable]') !== null
      ) {
        return;
      }
      const node = activeElement();
      if (node === undefined) return;
      e.preventDefault();
      sink.context?.({
        x: (node.absX || 0) + (node.width || 0) / 2,
        y: (node.absY || 0) + (node.height || 0) / 2,
      });
    },
    opts,
  );
  element.addEventListener(
    'wheel',
    (e) => {
      // Pixel, line and page deltas arrive in different units; one wheel
      // notch is one line where the platform says so.
      const delta = normalizeWheelDelta(e, element.clientHeight || 800);
      if (sink.wheel(project(e.clientX, e.clientY), delta.x, delta.y))
        e.preventDefault();
    },
    { ...opts, passive: false },
  );
  const cancelAll = () => sink.cancelAll();
  window.addEventListener('blur', cancelAll, opts);
  return () => {
    events.abort();
    sink.cancelAll();
  };
}
