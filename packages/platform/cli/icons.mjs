// The raster icons a build stages for its target: the framework's set
// (assets/icons/png in this package) and, over it, the app's own
// (assets/icons/png in the project). A file of the app's with a framework
// icon's name replaces that icon; every other file is added.
import path from 'node:path';
import { existsSync, readdirSync } from 'node:fs';
import { copy, framework } from './files.mjs';
import { hostedBrowsers } from './variants.mjs';

/**
 * Where `target` keeps the staged icons, under `targets/<target>`, and the
 * base URL its scene loads them from. They sit beside the fonts on every
 * target: the browser's `public`, the native bundle's app folder, the Roku
 * package's root, and the directory the desktop build copies beside the
 * script.
 */
export function iconPlace(target) {
  if (hostedBrowsers.includes(target))
    return { dir: 'public/icons', base: './icons' };
  if (target === 'roku') return { dir: 'work/assets/icons', base: 'pkg:/icons' };
  if (target === 'desktop') return { dir: 'work/icons', base: './icons' };
  // The NativeScript targets: webpack carries work/icons into the bundle
  // (hosts/nativescript/webpack.cjs).
  return { dir: 'work/icons', base: 'file:///app/icons' };
}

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
