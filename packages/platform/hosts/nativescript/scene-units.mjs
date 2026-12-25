/**
 * Host layout units (NativeScript DIPs, UIKit points) per scene unit: what a
 * view the host lays over the scene multiplies a scene rect by. The scene
 * fills the root from its top-left corner at one scale (see tv-viewport.mjs),
 * so this is 1 on a phone, whose scene is sized in DIPs, and 0.5 for the
 * 1920-unit TV scene on a 960 dp root (a 1080p TV at density 320).
 *
 * Read it at each use: a rotation or a window resize changes it. `renderer`
 * returns the scene's renderer (the platform's `getRenderer`); it is passed
 * in, so this module loads nothing. 1 while the root has no size or there is
 * no scene.
 */
export function sceneToHost(root, renderer) {
  const size = root.getActualSize?.();
  const stage = renderer()?.root;
  if (!(size?.width > 0 && size.height > 0 && stage?.w > 0 && stage.h > 0))
    return 1;
  return Math.min(size.width / stage.w, size.height / stage.h);
}
