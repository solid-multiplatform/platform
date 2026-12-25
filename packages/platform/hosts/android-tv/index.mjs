import { runNativeApp } from '../nativescript/boot.mjs';
import { bindTVViewport } from '../nativescript/tv-viewport.mjs';
import { bindAndroidInput } from './input.android.ts';
import { bindAndroidCanvas } from './platform.android.ts';
import { sceneCanvasFactory } from './surface.mjs';
import { Application } from '@nativescript/core';
import { installServices } from '@solid-multiplatform/platform/services';
import { androidServices } from '../nativescript/providers/android/manifest.ts';
import { bindAndroidTextScale } from '../nativescript/providers/android/text-scale.ts';

// A layout under the canvas for a playback engine, made on first use.
const videoSurface = (root, canvas) => () =>
  import('../nativescript/video-surface.mjs').then((m) =>
    m.nativeVideoSurface(root, canvas),
  );

// The scene draws into a SurfaceView unless `surface: 'texture-view'` is
// passed (see surface.mjs).
export function runAndroidTV(loadApp, options = {}) {
  const { surface, services } = options;
  const createCanvas = options.createCanvas ?? sceneCanvasFactory(surface);
  return runNativeApp(
    'android-tv',
    loadApp,
    (canvas, bridge, platform, root, history, back) => {
      const unbindDisplay = bindAndroidCanvas(canvas, true, () =>
        platform.getRenderer(),
      );
      // The window's insets in scene units; the scene keeps its design size.
      const stopViewport = bindTVViewport(
        root,
        'android-tv',
        () => platform.Config.rendererOptions,
      );
      // The device's services, installed once. Nothing in them runs until
      // the app first uses one. The key bridge is the app's key source, so
      // the key-events service listens on it rather than on a `document`.
      const removeServices = installServices({
        ...androidServices({
          ...services,
          form: 'tv',
          app: Application.android,
          keyTarget: bridge,
        }),
        videoSurface: videoSurface(root, canvas),
      });
      // The system font size: useTextScale, in place (the activity handles
      // fontScale changes itself).
      const stopTextScale = bindAndroidTextScale(Application.android);
      const unbindInput = bindAndroidInput(bridge, canvas.android, {
        form: 'tv',
        history,
        dispatcher: back,
      });
      return () => {
        unbindInput();
        stopTextScale();
        stopViewport();
        unbindDisplay();
        removeServices();
      };
    },
    { ...options, createCanvas },
  );
}
