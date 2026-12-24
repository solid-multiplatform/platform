import { bindMobileViewport } from '../nativescript/viewport.mjs';
import { runNativeApp } from '../nativescript/boot.mjs';
import { bindAndroidCanvas } from '../android-tv/platform.android.ts';
import {
  bindAndroidBack,
  keepNativeScriptBackCallbackOff,
} from '../nativescript/back.android.ts';
import { bindSceneTouch } from '../nativescript/touch.mjs';
import { bindAndroidInput } from '../android-tv/input.android.ts';
import { lightBarGlyphs } from './bar-glyphs.mjs';
import { Application, Utils } from '@nativescript/core';
import { installServices } from '@solid-multiplatform/platform/services';
import { androidServices } from '../nativescript/providers/android/manifest.ts';

// A layout under the canvas for a playback engine, made on first use.
const videoSurface = (root, canvas) => () =>
  import('../nativescript/video-surface.mjs').then((m) =>
    m.nativeVideoSurface(root, canvas),
  );

export function runAndroid(loadApp, options = {}) {
  const { services } = options;
  // Before the first activity: only the host's own Back callback registers.
  keepNativeScriptBackCallbackOff(Application.android);
  return runNativeApp(
    'android',
    loadApp,
    (canvas, bridge, platform, root, history, back) => {
      const unbindDisplay = bindAndroidCanvas(canvas);
      // Hardware and gesture Back go through the host's dispatcher while the
      // scene wants them; at the root the system handles the press.
      const stopBack = bindAndroidBack(Application.android, back);
      // The device's services, installed once. Nothing in them runs until
      // the app first uses one.
      const removeServices = installServices({
        ...androidServices({
          ...services,
          form: 'phone',
          app: Application.android,
          keyTarget: bridge,
        }),
        videoSurface: videoSurface(root, canvas),
      });
      Utils.android.setDarkModeHandler({ handler: lightBarGlyphs });
      const viewport = bindMobileViewport(root, 'android');
      const touch = bindSceneTouch(canvas, 'android');
      // A keyboard, D-pad or gamepad: the TV's key path. Back stays with
      // bindAndroidBack.
      const unbindKeys = bindAndroidInput(bridge, canvas.android, {
        form: 'phone',
      });
      return {
        input: touch.input,
        dispose() {
          stopBack();
          unbindKeys();
          touch.dispose();
          viewport.dispose();
          unbindDisplay();
          removeServices();
        },
      };
    },
    options,
  );
}
