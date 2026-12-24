import { runNativeApp } from '../nativescript/boot.mjs';
import { bindTVViewport } from '../nativescript/tv-viewport.mjs';
import { bindAndroidInput } from './input.android.ts';
import { bindAndroidCanvas } from './platform.android.ts';
import { Canvas } from '@nativescript/canvas';
import { Application } from '@nativescript/core';
import { installServices } from '@solid-multiplatform/platform/services';
import { androidServices } from '../nativescript/providers/android/manifest.ts';

// A layout under the canvas for a playback engine, made on first use.
const videoSurface = (root, canvas) => () =>
  import('../nativescript/video-surface.mjs').then((m) =>
    m.nativeVideoSurface(root, canvas),
  );

// The scene draws into a SurfaceView by default: with a TextureView Android
// copies every rendered buffer through the window and, on the TVs measured for
// the frame gate, dropped about one buffer in ten between the GL surface and
// the window even when JavaScript and GL were on time. A SurfaceView hands its
// buffers straight to SurfaceFlinger. Pass `surface: 'texture-view'` for the
// old path, which composites the scene inside the window and keeps it in the
// same buffer as native views.
export function runAndroidTV(loadApp, options = {}) {
  const { surface = 'surface-view', services } = options;
  if (!['surface-view', 'texture-view'].includes(surface))
    throw new TypeError('Unknown Android TV canvas surface: ' + surface);
  return runNativeApp(
    'android-tv',
    loadApp,
    (canvas, bridge, platform, root, history, back) => {
      const unbindDisplay = bindAndroidCanvas(canvas, true);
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
      const unbindInput = bindAndroidInput(bridge, canvas.android, {
        form: 'tv',
        history,
        dispatcher: back,
      });
      return () => {
        unbindInput();
        stopViewport();
        unbindDisplay();
        removeServices();
      };
    },
    {
      ...options,
      createCanvas:
        options.createCanvas ??
        ((CanvasView) => {
          const previous = Canvas.useSurface;
          try {
            Canvas.useSurface = surface === 'surface-view';
            const canvas = new CanvasView();
            if (Canvas.useSurface) {
              // Put transparent Solid content above ordinary media surfaces and below
              // the window's native controls. Android applies this before attachment.
              canvas.android.getSurfaceView().setZOrderMediaOverlay(true);
            }
            return canvas;
          } finally {
            Canvas.useSurface = previous;
          }
        }),
    },
  );
}
