/**
 * The browser's `videoSurface`: an element under the scene's canvas. Loaded
 * on the first use of the service; nothing here runs at import.
 */
import { getRenderer } from '../core/lightningInit.js';
import type { VideoSurfacePort, VideoSurfaceRect } from '../sdk/video.js';

/**
 * `root` is the element the host draws in. `prepare` registers the
 * backend's `cutout` shader; it runs once, with the first surface.
 */
export function webVideoSurface(
  root: HTMLElement,
  prepare: () => void,
): VideoSurfacePort {
  let prepared = false;
  let surfaces = 0;
  let isolation = '';
  return {
    create() {
      if (!prepared) {
        prepared = true;
        prepare();
      }
      const canvas = root.querySelector('canvas');
      // Behind the canvas: a negative layer of the root, which is made a
      // stacking context so that its own background stays behind the video.
      // The layer is the part of the node that is seen; the engine's
      // container inside it is the whole node, cut off at the layer's edges.
      const clip = document.createElement('div');
      clip.style.cssText =
        'position:absolute;z-index:-1;overflow:hidden;pointer-events:none;display:none';
      const container = document.createElement('div');
      container.style.cssText = 'position:absolute';
      clip.append(container);
      if (surfaces++ === 0) {
        isolation = root.style.isolation;
        root.style.isolation = 'isolate';
      }
      root.insertBefore(clip, canvas);
      let released = false;
      let placed: VideoSurfaceRect | undefined;
      const lay = () => {
        if (!placed || !canvas) return;
        const rect = placed;
        const seen = rect.clip ?? rect;
        if (!(seen.width > 0 && seen.height > 0)) {
          clip.style.display = 'none';
          return;
        }
        // Scene units to CSS pixels: the canvas may be scaled to fit, and
        // set off from its parent's corner (a letterboxed TV stage).
        const scale = canvas.clientWidth / getRenderer().root.w;
        const outer = clip.style;
        outer.left = canvas.offsetLeft + seen.x * scale + 'px';
        outer.top = canvas.offsetTop + seen.y * scale + 'px';
        outer.width = seen.width * scale + 'px';
        outer.height = seen.height * scale + 'px';
        const inner = container.style;
        inner.left = (rect.x - seen.x) * scale + 'px';
        inner.top = (rect.y - seen.y) * scale + 'px';
        inner.width = rect.width * scale + 'px';
        inner.height = rect.height * scale + 'px';
        outer.display = 'block';
      };
      // A letterboxed stage that is fitted to a resized window moves and
      // scales the canvas while the node stays where it is in the scene. The
      // viewport's own observer is older, so it has fitted the canvas by now.
      const fitted =
        typeof ResizeObserver === 'function' ? new ResizeObserver(lay) : null;
      fitted?.observe(root);
      return {
        container,
        place(rect) {
          if (released) return;
          placed = rect;
          lay();
        },
        release() {
          if (released) return;
          released = true;
          fitted?.disconnect();
          clip.remove();
          if (--surfaces === 0) root.style.isolation = isolation;
        },
      };
    },
  };
}
