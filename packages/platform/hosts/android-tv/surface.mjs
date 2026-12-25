// The scene's canvas view on Android phones and TVs.
import { Canvas } from '@nativescript/canvas';

const SURFACES = ['surface-view', 'texture-view'];

/**
 * The `createCanvas` of `runNativeApp` for `surface`: `'surface-view'` (the
 * default) or `'texture-view'`. Throws for anything else, when the host
 * starts rather than when the activity builds its views.
 *
 * The scene draws into a SurfaceView by default, on a phone as on a TV. A
 * TextureView hands every rendered buffer to the window's own renderer, which
 * draws it into the window's next frame: on the TV measured for the frame
 * gate that path lost 119 of 1,141 rendered frames in 30 s, and the scene
 * paid for a second composition on every frame. A SurfaceView hands its
 * buffers straight to SurfaceFlinger (0 lost in three 10-minute passes on the
 * same TV), and only its Surface takes a frame-rate vote. The phone emulator
 * measured the same way is in docs/targets/android.md.
 *
 * The SurfaceView sits above any other media surface (a player's) and below
 * the window, so native views (editors, controls, a player's own window
 * content) draw over the scene. Android reads the z-order when the view is
 * attached, so it is set here, before. `'texture-view'` composites the scene
 * inside the window, in view order with native views.
 */
export function sceneCanvasFactory(surface = 'surface-view') {
  if (!SURFACES.includes(surface))
    throw new TypeError('Unknown Android canvas surface: ' + surface);
  const useSurface = surface === 'surface-view';
  return (CanvasView) => {
    // The plugin reads this static in the view's constructor.
    const previous = Canvas.useSurface;
    try {
      Canvas.useSurface = useSurface;
      const canvas = new CanvasView();
      if (useSurface)
        canvas.android.getSurfaceView().setZOrderMediaOverlay(true);
      return canvas;
    } finally {
      Canvas.useSurface = previous;
    }
  };
}

/**
 * The canvas's SurfaceView when the scene draws into one, else undefined (a
 * TextureView canvas, or a canvas without an Android view). The plugin
 * builds both views and attaches only the one it draws into.
 */
export function sceneSurfaceView(canvas) {
  const view = canvas?.android?.getSurfaceView?.();
  return view?.getParent?.() ? view : undefined;
}
