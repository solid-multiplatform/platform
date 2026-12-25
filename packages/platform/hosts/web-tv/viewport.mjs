import { Config, getRenderer } from '@solid-multiplatform/platform';
import {
  updateViewport,
  zeroInsets,
} from '@solid-multiplatform/platform/viewport';

/** Fit one logical TV stage inside its host while preserving its aspect ratio. */
export function bindTVViewport(root, width = 1920, height = 1080) {
  if (
    !(
      Number.isFinite(width) &&
      width > 0 &&
      Number.isFinite(height) &&
      height > 0
    )
  )
    throw new RangeError('TV stage dimensions must be positive and finite');
  let canvas;
  let scene = null;
  Config.rendererOptions = {
    ...Config.rendererOptions,
    appWidth: width,
    appHeight: height,
    deviceLogicalPixelRatio: 1,
    resizable: true,
  };
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let density;
  // Where the stage is drawn in the root, in CSS pixels: what the host
  // places over the scene (a text editor) maps through it.
  const stage = { scale: 1, x: 0, y: 0 };
  // The drawn stage's client box, read at the first pointer event after a
  // fit: a TV page does not scroll, so it moves only when the stage is
  // fitted again.
  let box;
  // One point for every event: the scene reads it during the call.
  const point = { x: 0, y: 0 };
  const fit = () => {
    box = undefined;
    const w = root.clientWidth,
      h = root.clientHeight;
    if (!w || !h) return;
    const factor = Math.min(w / width, h / height);
    const dpr = window.devicePixelRatio || 1;
    const frameWidth = Math.round(width * factor * dpr);
    const frameHeight = Math.round(height * factor * dpr);
    stage.scale = frameWidth / dpr / width;
    stage.x = Math.round((w * dpr - frameWidth) / 2) / dpr;
    stage.y = Math.round((h * dpr - frameHeight) / 2) / dpr;
    updateViewport(
      {
        width,
        height,
        scale: factor * dpr,
        keyboardInset: 0,
        safeArea: zeroInsets,
        reducedMotion: motion.matches,
      },
      scene,
    );
    if (canvas) {
      const style = canvas.style;
      style.display = 'block';
      style.width = frameWidth / dpr + 'px';
      style.height = frameHeight / dpr + 'px';
      style.marginLeft = stage.x + 'px';
      style.marginTop = stage.y + 'px';
    }
  };
  const observer =
    typeof ResizeObserver === 'function' ? new ResizeObserver(fit) : null;
  observer?.observe(root);
  window.addEventListener('resize', fit);
  motion.addListener(fit);
  const trackDensity = () => {
    density?.removeListener(trackDensity);
    density = window.matchMedia(
      `(resolution: ${window.devicePixelRatio || 1}dppx)`,
    );
    density.addListener(trackDensity);
    fit();
  };
  trackDensity();
  return {
    attach() {
      const renderer = getRenderer();
      if (renderer?.canvas && root.contains(renderer.canvas)) {
        scene = renderer;
        canvas = renderer.canvas;
      }
      fit();
    },
    sceneToPage: () => stage,
    point(event) {
      if (!box) box = (canvas || root).getBoundingClientRect();
      point.x = ((event.clientX - box.left) * width) / box.width;
      point.y = ((event.clientY - box.top) * height) / box.height;
      return point;
    },
    dispose() {
      observer?.disconnect();
      window.removeEventListener('resize', fit);
      motion.removeListener(fit);
      density.removeListener(trackDensity);
    },
  };
}
