import { Application } from '@nativescript/core';
import { Canvas } from '@nativescript/canvas';
import { bindRemote } from '@solid-multiplatform/platform/nativescript';
import { installServices } from '@solid-multiplatform/platform/services';
import { appleServices } from '../nativescript/providers/apple/manifest.ts';
import { bindAppleTextPreferences } from '../nativescript/providers/apple/accessibility.ts';
import { liveDelegateHook } from '../apple/delegate.mjs';
import { captureAppleLinks } from '../apple/links.mjs';
import { runNativeApp } from '../nativescript/boot.mjs';
import { bindTVViewport } from '../nativescript/tv-viewport.mjs';
import { observeSafeArea } from '../nativescript/viewport.mjs';
import { bindAppleCanvas } from '../apple/platform.ts';

export function runAppleTV(loadApp, options = {}) {
  const links = captureAppleLinks(Application.ios);
  return runNativeApp(
    'apple-tv',
    loadApp,
    (canvas, bridge, platform, root, _history, back) => {
      // The renderer's platform: frames from a display link that sleeps
      // while the scene is idle, private canvases for SVG.
      const unbindPlatform = bindAppleCanvas(canvas, {
        createCanvas: () => Canvas.createCustomView(),
      });
      // Lazy providers: nothing is constructed until the app uses a service.
      // The key bridge is the app's key source, so the key-events service
      // (shortcuts, media keys) listens on it.
      const removeServices = installServices({
        ...appleServices({
          form: 'tv',
          links: liveDelegateHook(links, 'application:openURL:options:'),
          keyTarget: bridge,
        }),
        videoSurface: () =>
          import('../nativescript/video-surface.mjs').then((m) =>
            m.nativeVideoSurface(root, canvas),
          ),
      });
      // Menu is Back: it runs the dispatcher the screen history registers
      // with, and goes Home only when nothing took it. The touch surface
      // glides; a coast stops when the app is suspended.
      const remote = bindRemote(bridge, Application.ios.window, {
        back,
        lifecycle: Application,
      });
      // Text size and Increase Contrast: useTextScale, useHighContrast.
      const stopText = bindAppleTextPreferences();
      // The system's overscan safe area in scene units; the scene keeps its
      // design size.
      const stopViewport = bindTVViewport(
        root,
        'apple-tv',
        () => platform.Config.rendererOptions,
        observeSafeArea,
      );
      return () => {
        stopViewport();
        stopText();
        remote.unbind();
        removeServices();
        unbindPlatform();
      };
    },
    options,
  );
}
