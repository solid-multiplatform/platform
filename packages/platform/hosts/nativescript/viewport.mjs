import { Config } from '@solid-multiplatform/platform';
import { Application, Screen } from '@nativescript/core';
import { updateViewport } from '@solid-multiplatform/platform/viewport';
import { bindAndroidInsets } from './android-insets.mjs';
import { bindIOSInsets } from './ios-insets.mjs';

let SafeAreaObserver;
export function observeSafeArea(view, update) {
  SafeAreaObserver ??= UIView.extend(
    {
      safeAreaInsetsDidChange() {
        UIView.prototype.safeAreaInsetsDidChange.call(this);
        this.onInsets?.();
      },
      didMoveToWindow() {
        UIView.prototype.didMoveToWindow.call(this);
        this.onInsets?.();
      },
    },
    { name: 'SolidViewportSafeAreaObserver' },
  );
  const observer = SafeAreaObserver.alloc().initWithFrame(view.bounds);
  observer.autoresizingMask = 2 | 16; // flexible width and height
  observer.userInteractionEnabled = false;
  observer.accessibilityElementsHidden = true;
  observer.onInsets = update;
  view.insertSubviewAtIndex(observer, 0);
  return () => {
    observer.onInsets = undefined;
    observer.removeFromSuperview();
  };
}

/**
 * Publishes a phone's window to the scene, which resizes with it: Android
 * through `android-insets.mjs`, iOS through `ios-insets.mjs`. Returns
 * `refresh`, which reads the window again (for a change no host event
 * reports), and `dispose`.
 */
export function bindMobileViewport(root, target) {
  Config.rendererOptions = { ...Config.rendererOptions, resizable: true };
  const scale = () => Screen.mainScreen.scale;
  if (target === 'ios') {
    return bindIOSInsets(root, {
      scale,
      publish: updateViewport,
      observe: observeSafeArea,
    });
  }
  const binding = bindAndroidInsets(root, {
    density: scale,
    publish: updateViewport,
  });
  // A rotation also raises NativeScript's own orientation event, before the
  // new window bounds exist. Measure once the window has been laid out: if
  // the root's layout change is coalesced with another pass, or delivered
  // while the old bounds are still attached, the viewport and every native
  // control bounded from it must still follow the window.
  const orientationChanged = () => {
    const raf = globalThis.requestAnimationFrame;
    if (typeof raf === 'function') raf(() => raf(binding.refresh));
    else binding.refresh();
  };
  Application.on('orientationChanged', orientationChanged);
  return {
    refresh: binding.refresh,
    dispose() {
      Application.off('orientationChanged', orientationChanged);
      binding.dispose();
    },
  };
}
