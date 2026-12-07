import { Application } from '@nativescript/core';
import { createPhoneRoot, phoneSystemBars } from './system-bars.mjs';
import { installServices } from '@solid-multiplatform/platform/services';
import { appleServices } from '../nativescript/providers/apple/manifest.ts';
import { liveDelegateHook } from '../apple/delegate.mjs';
import { captureAppleLinks } from '../apple/links.mjs';
import { captureAppleOrientation } from '../apple/orientation.mjs';
import { bindMobileViewport } from '../nativescript/viewport.mjs';
import { bindSceneTouch } from '../nativescript/touch.mjs';
import { runNativeApp } from '../nativescript/boot.mjs';

/** Forward a UIKit tap in scene coordinates, taking the view's measured size into account. */
export function runIOS(loadApp, options = {}) {
  const links = captureAppleLinks(Application.ios);
  const orientation = captureAppleOrientation();
  // The host's history is created by `runNativeApp` and passed to the app;
  // iOS has no hardware Back to drive it (the system swipe is out of scope).
  return runNativeApp(
    'ios',
    loadApp,
    (canvas, _bridge, platform, root) => {
      // Lazy providers: nothing is constructed until the app uses a service.
      const removeServices = installServices({
        ...appleServices({
          form: 'phone',
          links: liveDelegateHook(links, 'application:openURL:options:'),
          orientation: liveDelegateHook(
            orientation,
            'application:supportedInterfaceOrientationsForWindow:',
          ),
        }),
        systemBars: phoneSystemBars(root),
        videoSurface: () =>
          import('../nativescript/video-surface.mjs').then((m) =>
            m.nativeVideoSurface(root, canvas),
          ),
      });
      // The native controls overlay the host's black render surface.
      root.ios.overrideUserInterfaceStyle = 2; // UIUserInterfaceStyleDark
      const stopViewport = bindMobileViewport(root, 'ios');
      const touch = bindSceneTouch(canvas, 'ios');
      return {
        input: touch.input,
        dispose() {
          touch.dispose();
          stopViewport();
          removeServices();
        },
      };
    },
    { ...options, createRoot: options.createRoot ?? createPhoneRoot },
  );
}
