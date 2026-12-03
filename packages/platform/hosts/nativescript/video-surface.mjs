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

export function nativeVideoSurface(root) {
  let prepared = false;
  return {
    create() {
      // With the first surface, so an app with no video compiles nothing
      // for the shader. The native hosts draw with the WebGL backend.
      if (!prepared) {
        prepared = true;
        getRenderer().registerShaderType('cutout', Cutout);
      }
      const container = new GridLayout();
      container.horizontalAlignment = 'left';
      container.verticalAlignment = 'top';
      container.visibility = 'collapse';
      // First child: under the canvas and under anything placed earlier.
      root.insertChild(container, 0);
      let released = false;
      return {
        container,
        place(rect) {
          if (released) return;
          // Scene units to the layout's own (density-independent) units: one
          // to one on a phone, half on a 1920-unit TV stage drawn at 960 dp.
          const scale = root.getActualSize().width / getRenderer().root.w;
          container.marginLeft = rect.x * scale;
          container.marginTop = rect.y * scale;
          container.width = rect.width * scale;
          container.height = rect.height * scale;
          container.visibility = 'visible';
        },
        release() {
          if (released) return;
          released = true;
          root.removeChild(container);
        },
      };
    },
  };
}
