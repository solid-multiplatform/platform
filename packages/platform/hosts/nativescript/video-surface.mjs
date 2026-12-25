/**
 * The `videoSurface` service of a NativeScript host: a layout under the
 * scene's canvas, which is the last child of the host's root. An engine puts
 * its own view (a Media3 PlayerView, an AVPlayer layer) inside the layout.
 *
 * Loaded on the first use of the service; nothing here runs at import.
 */
import { GridLayout } from '@nativescript/core';
import { getRenderer } from '@solid-multiplatform/platform';
import { Cutout } from '@solid-multiplatform/renderer/webgl/shaders';

/**
 * Shows or hides the scene. A SurfaceView canvas (Android) hides the
 * SurfaceView itself: its alpha is ignored below Android 10, and a hidden
 * one gives its Surface up, so it costs nothing while the video has the
 * window; the host draws one frame when the Surface is back (boot.mjs).
 * Any other canvas hides its own view.
 */
function showScene(canvas, shown) {
  const surfaceView = canvas.android?.getSurfaceView?.();
  if (surfaceView?.getParent?.())
    surfaceView.setVisibility(
      shown ? android.view.View.VISIBLE : android.view.View.INVISIBLE,
    );
  else canvas.visibility = shown ? 'visible' : 'hidden';
}

export function nativeVideoSurface(root, canvas) {
  let prepared = false;
  // Surfaces created and not released. The scene's layer lets video through
  // only while there is one: the compositor blends a layer that is not
  // opaque on every frame.
  let live = 0;
  let opaque;
  return {
    create() {
      // With the first surface, so an app with no video compiles nothing
      // for the shader. The native hosts draw with the WebGL backend.
      if (!prepared) {
        prepared = true;
        getRenderer().registerShaderType('cutout', Cutout);
      }
      if (live++ === 0 && canvas.ios) {
        opaque = { view: canvas.ios.opaque, layer: canvas.ios.layer.opaque };
        canvas.ios.opaque = false;
        canvas.ios.layer.opaque = false;
      }
      const container = new GridLayout();
      container.horizontalAlignment = 'left';
      container.verticalAlignment = 'top';
      container.visibility = 'collapse';
      // First child: under the canvas and under anything placed earlier.
      root.insertChild(container, 0);
      let released = false;
      let placed;
      let alone = false;
      const lay = () => {
        if (alone) {
          container.marginLeft = 0;
          container.marginTop = 0;
          container.width = '100%';
          container.height = '100%';
        } else if (placed) {
          // Scene units to the layout's own (density-independent) units: one
          // to one on a phone, half on a 1920-unit TV stage drawn at 960 dp.
          const scale = root.getActualSize().width / getRenderer().root.w;
          container.marginLeft = placed.x * scale;
          container.marginTop = placed.y * scale;
          container.width = placed.width * scale;
          container.height = placed.height * scale;
        }
      };
      return {
        container,
        place(rect) {
          if (released) return;
          placed = rect;
          lay();
          container.visibility = 'visible';
        },
        // The window is the video's while it is shown small: the surface
        // fills it, and the scene, which the host has paused by then, is
        // not drawn over it.
        fullWindow(on) {
          if (released || alone === on) return;
          alone = on;
          showScene(canvas, !on);
          lay();
        },
        release() {
          if (released) return;
          released = true;
          if (alone) showScene(canvas, true);
          root.removeChild(container);
          if (--live === 0 && opaque) {
            canvas.ios.opaque = opaque.view;
            canvas.ios.layer.opaque = opaque.layer;
            opaque = undefined;
          }
        },
      };
    },
  };
}
