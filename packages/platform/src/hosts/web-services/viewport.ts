import { updateViewport, type KeyboardAnimation } from '../../sdk/viewport.js';
import { bindColorScheme } from '../../sdk/theme.jsx';
import { setCapabilities } from '../../sdk/capabilities.js';
import type { SoftKeyboardPort } from '../../sdk/keyboard.js';

/**
 * How the keyboard moves on Android, where Chromium has the VirtualKeyboard
 * API: the synced IME animation (`WindowInsetsAnimation`). `geometrychange`
 * gives only the keyboard's end rectangle; that it fires as the keyboard
 * starts to move is assumed, not measured on a device.
 */
const KEYBOARD_DURATION = 285;
const KEYBOARD_EASING = 'cubic-bezier(0.2, 0, 0, 1)';
const keyboardAnimation: KeyboardAnimation = {
  duration: KEYBOARD_DURATION,
  easing: KEYBOARD_EASING,
};

/** The VirtualKeyboard API (Chromium); not yet in TypeScript's DOM types. */
interface VirtualKeyboard extends EventTarget {
  overlaysContent: boolean;
  readonly boundingRect: DOMRectReadOnly;
}

/**
 * Ends editing in the page: the focused input or textarea (the scene's
 * editor) loses focus, which closes the browser's keyboard and fires the
 * editor's blur.
 */
export const softKeyboard: SoftKeyboardPort = {
  dismiss() {
    const field = document.activeElement;
    if (
      field instanceof HTMLInputElement ||
      field instanceof HTMLTextAreaElement
    )
      field.blur();
  },
};

export function bindBrowserViewport(root: HTMLElement) {
  setCapabilities('web');
  const stopScheme = bindColorScheme();
  const probe = document.createElement('div');
  probe.setAttribute('aria-hidden', 'true');
  probe.style.cssText =
    'position:fixed;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)';
  root.appendChild(probe);
  // With the VirtualKeyboard API the page keeps its size and the scene
  // avoids the keyboard itself; the visual viewport is then not needed.
  const virtual = (navigator as { virtualKeyboard?: VirtualKeyboard })
    .virtualKeyboard;
  const overlaid = virtual?.overlaysContent;
  if (virtual) virtual.overlaysContent = true;
  const visual = virtual ? null : window.visualViewport;
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let density: MediaQueryList | undefined;
  /** The part of the root the keyboard covers, in CSS pixels. */
  const covered = (box: DOMRect): number => {
    if (virtual) {
      const keys = virtual.boundingRect;
      return Math.max(
        0,
        Math.min(box.bottom, keys.bottom) - Math.max(box.top, keys.top),
      );
    }
    // The visual viewport is the page less the keyboard, divided by the
    // zoom: measured in page pixels, so a zoomed page still reports it.
    // Whole pixels: height * scale misses the page by a rounding error at
    // most zooms, which would be a keyboard that is not there.
    return visual
      ? Math.max(0, Math.round(box.height - visual.height * visual.scale))
      : 0;
  };
  const publish = (animation?: KeyboardAnimation) => {
    const box = root.getBoundingClientRect();
    const style = getComputedStyle(probe);
    updateViewport({
      width: box.width,
      height: box.height,
      scale: window.devicePixelRatio || 1,
      keyboard: {
        height: covered(box),
        ...(animation && { animation }),
      },
      safeArea: {
        top: parseFloat(style.paddingTop) || 0,
        right: parseFloat(style.paddingRight) || 0,
        bottom: parseFloat(style.paddingBottom) || 0,
        left: parseFloat(style.paddingLeft) || 0,
      },
      reducedMotion: motion.matches,
    });
  };
  const update = () => publish();
  const keyboardMoved = () => publish(keyboardAnimation);
  const trackDensity = () => {
    density?.removeEventListener('change', trackDensity);
    density = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    density.addEventListener('change', trackDensity);
    update();
  };
  const observer = new ResizeObserver(update);
  observer.observe(root);
  virtual?.addEventListener('geometrychange', keyboardMoved);
  visual?.addEventListener('resize', update);
  motion.addEventListener('change', update);
  trackDensity();
  return () => {
    observer.disconnect();
    density?.removeEventListener('change', trackDensity);
    virtual?.removeEventListener('geometrychange', keyboardMoved);
    if (virtual) virtual.overlaysContent = overlaid === true;
    visual?.removeEventListener('resize', update);
    motion.removeEventListener('change', update);
    stopScheme();
    probe.remove();
  };
}
