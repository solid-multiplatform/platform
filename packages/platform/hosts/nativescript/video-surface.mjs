/**
 * The `videoSurface` service of a NativeScript host: a layout under the
 * scene's canvas, which is the last child of the host's root. An engine puts
 * its own view (a Media3 PlayerView, an AVPlayer layer) inside the layout.
 *
 * The layout is the whole node; it sits in a clipping layout that is the
 * part of the node that is seen, so the video is cut off where the node is.
 * An absolute layout, because it lets its child be larger than itself: a
 * grid would shrink the video to fit.
 *
 * Loaded on the first use of the service; nothing here runs at import.
 */
import { AbsoluteLayout, GridLayout } from '@nativescript/core';
import { getRenderer } from '@solid-multiplatform/platform';
import { Cutout } from '@solid-multiplatform/renderer/webgl/shaders';
import { sceneToHost } from './scene-units.mjs';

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
      const clip = new AbsoluteLayout();
      clip.horizontalAlignment = 'left';
      clip.verticalAlignment = 'top';
      clip.clipToBounds = true;
      // UIKit: where the clip reaches under a notch or into a TV's overscan
      // area, the layout would move the video in it by that inset.
      clip.iosIgnoreSafeArea = true;
      clip.visibility = 'collapse';
      const container = new GridLayout();
      clip.addChild(container);
      // First child: under the canvas and under anything placed earlier.
      root.insertChild(clip, 0);
      let released = false;
      let placed;
      let alone = false;
      const lay = () => {
        const seen = placed?.clip ?? placed;
        if (alone) {
          clip.marginLeft = 0;
          clip.marginTop = 0;
          clip.width = '100%';
          clip.height = '100%';
          container.left = 0;
          container.top = 0;
          container.width = '100%';
          container.height = '100%';
        } else if (placed) {
          const scale = sceneToHost(root, getRenderer);
          clip.marginLeft = seen.x * scale;
          clip.marginTop = seen.y * scale;
          clip.width = seen.width * scale;
          clip.height = seen.height * scale;
          container.left = (placed.x - seen.x) * scale;
          container.top = (placed.y - seen.y) * scale;
          container.width = placed.width * scale;
          container.height = placed.height * scale;
        }
        // Shown while placed with something of it seen, or the window's.
        clip.visibility =
          placed && (alone || (seen.width > 0 && seen.height > 0))
            ? 'visible'
            : 'collapse';
      };
      return {
        container,
        place(rect) {
          if (released) return;
          placed = rect;
          lay();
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
          root.removeChild(clip);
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
