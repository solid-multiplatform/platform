// The app asset folders a build stages for its target: the raster icons
// (the framework's set in assets/icons/png of this package and, over it,
// the app's own in assets/icons/png of the project; a file of the app's with
// a framework icon's name replaces that icon, every other file is added) and
// the app's media (assets/media of the project, every file, folders kept).
import path from 'node:path';
import { existsSync, readdirSync } from 'node:fs';
import { copy, framework } from './files.mjs';
import { hostedBrowsers } from './variants.mjs';

/**
 * Where `target` keeps a staged asset folder (`icons`, `media`), under
 * `targets/<target>`, and the base URL its scene loads it from. They sit
 * beside the fonts on every target: the browser's `public`, the native
 * bundle's app folder, the Roku package's root, and the directory the
 * desktop build copies beside the script.
 */
export function assetPlace(target, folder) {
  if (hostedBrowsers.includes(target))
    return { dir: 'public/' + folder, base: './' + folder };
  if (target === 'roku')
    return { dir: 'work/assets/' + folder, base: 'pkg:/' + folder };
  if (target === 'desktop')
    return { dir: 'work/' + folder, base: './' + folder };
  // The NativeScript targets: webpack carries work/<folder> into the bundle
  // (hosts/nativescript/webpack.cjs).
  return { dir: 'work/' + folder, base: 'file:///app/' + folder };
}

export const iconPlace = (target) => assetPlace(target, 'icons');
export const mediaPlace = (target) => assetPlace(target, 'media');

/**
 * Copy the framework's icons and the app's into the target's place. Returns
 * the directory and the base URL. Nothing already there is removed: on a
 * browser target the directory is the app's own `public/icons`.
 */
export function stageIcons(root, target) {
  const place = iconPlace(target);
  const dir = path.join(root, 'targets', target, place.dir);
  for (const source of [
    path.join(framework, 'assets/icons/png'),
    path.join(root, 'assets/icons/png'),
  ]) {
    if (!existsSync(source)) continue;
    for (const name of readdirSync(source)) {
      if (name.endsWith('.png'))
        copy(path.join(source, name), path.join(dir, name));
    }
  }
  return { dir, base: place.base };
}

/** Whether the app has media of its own to stage. */
export const hasMedia = (root) => existsSync(path.join(root, 'assets/media'));

/**
 * Copy the app's assets/media into the target's place, as the icons are.
 * Returns the directory and the base URL, or undefined when the app has no
 * media. Nothing already there is removed.
 */
export function stageMedia(root, target) {
  if (!hasMedia(root)) return undefined;
  const place = mediaPlace(target);
  const dir = path.join(root, 'targets', target, place.dir);
  copy(path.join(root, 'assets/media'), dir);
  return { dir, base: place.base };
}
