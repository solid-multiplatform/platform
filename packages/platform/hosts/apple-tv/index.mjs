import { Application } from '@nativescript/core';
import { bindRemote } from '@solid-multiplatform/platform/nativescript';
import { installServices } from '@solid-multiplatform/platform/services';
import { appleServices } from '../nativescript/providers/apple/manifest.ts';
import { liveDelegateHook } from '../apple/delegate.mjs';
import { captureAppleLinks } from '../apple/links.mjs';
import { runNativeApp } from '../nativescript/boot.mjs';
import { bindTVViewport } from '../nativescript/tv-viewport.mjs';
import { observeSafeArea } from '../nativescript/viewport.mjs';

export function runAppleTV(loadApp, options = {}) {
  const links = captureAppleLinks(Application.ios);
  return runNativeApp(
    'apple-tv',
    loadApp,
    (canvas, bridge, platform, root) => {
      // Lazy providers: nothing is constructed until the app uses a service.
      const removeServices = installServices({
        ...appleServices({
          form: 'tv',
          links: liveDelegateHook(links, 'application:openURL:options:'),
          // The Siri Remote's presses arrive on the bridge (`bindRemote`).
          keyTarget: bridge,
        }),
        videoSurface: () =>
          import('../nativescript/video-surface.mjs').then((m) =>
            m.nativeVideoSurface(root, canvas),
          ),
      });
      const remote = bindRemote(bridge, Application.ios.window);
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
        remote.unbind();
        removeServices();
      };
    },
    options,
  );
}
