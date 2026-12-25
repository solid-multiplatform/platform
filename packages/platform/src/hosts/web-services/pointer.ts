import { activeElement } from '../../core/activeElement.js';
import { normalizeWheelDelta } from '../../sdk/scroll.js';
export const browserKeyTarget = () =>
  typeof document === 'undefined' ? undefined : document;
import type { Point, PointerSink } from '../../sdk/input.js';

/**
 * The surface's gestures are the scene's: with `touch-action` left at auto a
 * mobile browser pans or zooms on a drag or a pinch and cancels the pointer
 * (`pointercancel`) a few pixels in. No overscroll glow or pull-to-refresh,
 * no text selection, long-press callout or tap highlight on the canvas. A
 * host editor's input sets its own selection back. The page's own zoom
 * (the viewport meta) is left alone.
 */
const SURFACE_STYLE: ReadonlyArray<readonly [string, string]> = [
  ['touch-action', 'none'],
  ['overscroll-behavior', 'none'],
  ['user-select', 'none'],
  ['-webkit-user-select', 'none'],
  ['-webkit-touch-callout', 'none'],
  ['-webkit-tap-highlight-color', 'transparent'],
];

/**
 * Sets `SURFACE_STYLE` on `element`; returns how to put back what was there.
 * Everything is read before anything is set: Chromium's
 * `-webkit-user-select` is an alias of `user-select`.
 */
function claimGestures(element: HTMLElement): () => void {
  const style = element.style;
  const previous = SURFACE_STYLE.map(
    ([name]) =>
      [
        name,
        style.getPropertyValue(name),
        style.getPropertyPriority(name),
      ] as const,
  );
  for (const [name, value] of SURFACE_STYLE) style.setProperty(name, value);
  return () => {
    for (let i = previous.length - 1; i >= 0; i--) {
      const [name, before, priority] = previous[i]!;
      if (before === '') style.removeProperty(name);
      else style.setProperty(name, before, priority);
    }
  };
}

/**
 * Feeds a page element's pointer events to `sink`. `project` turns client
 * coordinates into scene coordinates. Each point carries the event's
 * `timeStamp` and `pointerType`; a move that coalesces several samples
 * (`getCoalescedEvents`) is delivered as one move per sample, each with its
 * own time, so a velocity sees every sample the platform measured.
 */
export function bindPointerEvents(
  element: HTMLElement,
  sink: PointerSink,
  project: (x: number, y: number) => Point,
) {
  const restoreStyle = claimGestures(element);
  const events = new AbortController();
  const opts = { signal: events.signal };
  const at = (e: PointerEvent): Point => {
    const point = project(e.clientX, e.clientY);
    point.time = e.timeStamp;
    const type = e.pointerType;
    point.pointerType =
      type === 'mouse' || type === 'touch' || type === 'pen' ? type : undefined;
    return point;
  };
  element.addEventListener(
    'pointerdown',
    (e) => {
      if (e.button !== 0) return;
      if (sink.down(e.pointerId, at(e))) {
        element.setPointerCapture(e.pointerId);
        e.preventDefault();
      }
    },
    opts,
  );
  element.addEventListener(
    'pointermove',
    (e) => {
      const hover = e.pointerType !== 'touch';
      // Only a pressed pointer's samples feed a velocity; a hovering mouse
      // needs its latest position alone.
      const samples = e.buttons !== 0 ? e.getCoalescedEvents?.() : undefined;
      if (samples === undefined || samples.length === 0) {
        sink.move(e.pointerId, at(e), hover);
        return;
      }
      for (let i = 0; i < samples.length; i++)
        sink.move(e.pointerId, at(samples[i]!), hover);
    },
    opts,
  );
  element.addEventListener(
    'pointerup',
    (e) => sink.up(e.pointerId, at(e)),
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
    restoreStyle();
    sink.cancelAll();
  };
}
