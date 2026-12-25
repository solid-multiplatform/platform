// Back on the desktop: the window's back affordances, delivered to the host's
// one dispatcher (`HostContext.back`) as a browser delivers them to its
// history. Escape is not one of them: it stays on the focus path, where a
// modal or a menu takes it.
import type { BackDispatcher } from '@solid-multiplatform/platform/shortcuts';
import type { DesktopKeyboardEvent } from './keys.js';

type Os = 'windows' | 'linux' | 'macos';

/**
 * Whether a key press means Back: Alt+Left on Windows and Linux, Cmd+[ on
 * macOS (where Option+Left moves by word), and a keyboard's own Back key.
 */
export function isBackKey(event: DesktopKeyboardEvent, os: Os): boolean {
  if (event.key === 'BrowserBack' || event.key === 'GoBack') return true;
  if (event.ctrlKey || event.shiftKey) return false;
  if (os === 'macos') {
    return event.metaKey && !event.altKey && event.code === 'BracketLeft';
  }
  return event.altKey && !event.metaKey && event.key === 'ArrowLeft';
}

/**
 * Whether a pointer event is the mouse's back button (X1, the DOM's button
 * 3: the runtime numbers SDL's buttons as the DOM does).
 */
export function isBackButton(
  event: Pick<SolidInputEvent, 'pointerType' | 'button'>,
): boolean {
  return event.pointerType === 'mouse' && event.button === 3;
}

/**
 * The Back keys for `back`. `keydown` and `keyup` say whether the key is
 * theirs; a key that is goes no further. One press is one Back: the
 * repeats of a held key that Back took are swallowed without acting, and so
 * is its release. A press nothing took is an ordinary key.
 */
export function backKeys(back: BackDispatcher, os: Os) {
  const held = new Set<string>();
  return {
    keydown(event: DesktopKeyboardEvent): boolean {
      if (event.repeat) return held.has(event.code);
      // A new press: a release that never came (the window lost focus) is
      // forgotten.
      held.delete(event.code);
      if (!isBackKey(event, os) || !back.handle({ event })) return false;
      held.add(event.code);
      return true;
    },
    keyup(event: DesktopKeyboardEvent): boolean {
      return held.delete(event.code);
    },
  };
}
