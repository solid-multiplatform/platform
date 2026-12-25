import { Application } from '@nativescript/core';
import { Canvas } from '@nativescript/canvas';
import { createPhoneRoot, phoneSystemBars } from './system-bars.mjs';
import { installServices } from '@solid-multiplatform/platform/services';
import { bindBackKey } from '@solid-multiplatform/platform/shortcuts';
import { appleServices } from '../nativescript/providers/apple/manifest.ts';
import { bindAppleTextPreferences } from '../nativescript/providers/apple/accessibility.ts';
import { liveDelegateHook } from '../apple/delegate.mjs';
import { captureAppleLinks } from '../apple/links.mjs';
import { captureAppleOrientation } from '../apple/orientation.mjs';
import { bindMobileViewport } from '../nativescript/viewport.mjs';
import { iosSoftKeyboard } from '../nativescript/ios-insets.mjs';
import { bindSceneTouch } from '../nativescript/touch.mjs';
import { runNativeApp } from '../nativescript/boot.mjs';
import { bindIOSEdgeBack } from './back.mjs';
import { bindAppleCanvas } from '../apple/platform.ts';
import { bindIOSKeys } from './keys.ts';

/** Forward a UIKit tap in scene coordinates, taking the view's measured size into account. */
export function runIOS(loadApp, options = {}) {
  const links = captureAppleLinks(Application.ios);
  const orientation = captureAppleOrientation();
  return runNativeApp(
    'ios',
    loadApp,
    (canvas, bridge, _platform, root, _history, back) => {
      let viewport;
      // The renderer's platform: frames from a display link that sleeps
      // while the scene is idle, private canvases for SVG.
      const unbindPlatform = bindAppleCanvas(canvas, {
        createCanvas: () => Canvas.createCustomView(),
      });
      // Lazy providers: nothing is constructed until the app uses a service.
      const removeServices = installServices({
        ...appleServices({
          form: 'phone',
          // Biometrics and location only with their usage descriptions.
          declares: (key) =>
            !!NSBundle.mainBundle.objectForInfoDictionaryKey(key),
          links: liveDelegateHook(links, 'application:openURL:options:'),
          orientation: liveDelegateHook(
            orientation,
            'application:supportedInterfaceOrientationsForWindow:',
          ),
          // A hardware keyboard's keys arrive on the bridge: shortcuts and
          // media keys listen there.
          keyTarget: bridge,
        }),
        systemBars: phoneSystemBars(root, () => viewport?.refresh()),
        softKeyboard: () => iosSoftKeyboard(root.ios),
        videoSurface: () =>
          import('../nativescript/video-surface.mjs').then((m) =>
            m.nativeVideoSurface(root, canvas),
          ),
      });
      // Dynamic Type and Increase Contrast: useTextScale, useHighContrast.
      const stopText = bindAppleTextPreferences();
      // Dark for the native controls this view hosts over the black render
      // surface, and only for them: nothing may read this view's traits for
      // the system's scheme, which the colorScheme service reports from the
      // screen. Once the editor overlays take their appearance from the
      // app's theme, this goes.
      root.ios.overrideUserInterfaceStyle = 2; // UIUserInterfaceStyleDark
      viewport = bindMobileViewport(root, 'ios');
      const touch = bindSceneTouch(canvas, 'ios');
      const stopBack = bindIOSEdgeBack(root.ios, back);
      // A hardware keyboard: the scene controller hands its presses to the
      // bridge. Escape is Back, through the dispatcher and never as a key
      // (bound before the app's focus manager listens). Tab moves focus
      // through the scene pointer `startApp` connects to `input`.
      const stopBackKey = bindBackKey(bridge, back);
      const stopKeys = bindIOSKeys(root.viewController, bridge);
      return {
        input: touch.input,
        dispose() {
          stopKeys();
          stopBackKey();
          stopBack();
          touch.dispose();
          viewport.dispose();
          stopText();
          removeServices();
          unbindPlatform();
        },
      };
    },
    { ...options, createRoot: options.createRoot ?? createPhoneRoot },
  );
}
