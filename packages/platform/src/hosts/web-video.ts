/**
 * The browser's `videoSurface`: an element under the scene's canvas. Loaded
 * on the first use of the service; nothing here runs at import.
 */
import { getRenderer } from '../core/lightningInit.js';
import type { VideoSurfacePort } from '../sdk/video.js';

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
      const container = document.createElement('div');
      // Behind the canvas: a negative layer of the root, which is made a
      // stacking context so that its own background stays behind the video.
      container.style.cssText =
        'position:absolute;z-index:-1;overflow:hidden;pointer-events:none;display:none';
      if (surfaces++ === 0) {
        isolation = root.style.isolation;
        root.style.isolation = 'isolate';
      }
      root.insertBefore(container, canvas);
      let released = false;
      return {
        container,
        place(rect) {
          if (released || !canvas) return;
          // Scene units to CSS pixels: the canvas may be scaled to fit, and
          // set off from its parent's corner (a letterboxed TV stage).
          const scale = canvas.clientWidth / getRenderer().root.w;
          const style = container.style;
          style.left = canvas.offsetLeft + rect.x * scale + 'px';
          style.top = canvas.offsetTop + rect.y * scale + 'px';
          style.width = rect.width * scale + 'px';
          style.height = rect.height * scale + 'px';
          style.display = 'block';
        },
        release() {
          if (released) return;
          released = true;
          container.remove();
          if (--surfaces === 0) root.style.isolation = isolation;
        },
      };
    },
  };
}
