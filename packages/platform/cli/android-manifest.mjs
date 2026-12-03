import path from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { write } from './files.mjs';
import {
  androidManifestRequirements,
  androidVideoRequirements,
  applyAndroidManifestRequirements,
} from '../hosts/nativescript/providers/android/requirements.mjs';

const FORMS = { android: 'phone', 'android-tv': 'tv' };

/**
 * Writes what the app's config asks for into the target's
 * AndroidManifest.xml: the permissions, queries, provider and activity
 * attributes of the `services` it lists, and of `video`. Only adds: what the
 * manifest names already stays as the app wrote it, and a second build
 * changes nothing. Returns the listed services this target cannot provide.
 */
export function applyAndroidConfig(root, target, config) {
  const form = FORMS[target];
  const main = path.join(
    root,
    'targets',
    target,
    'App_Resources/Android/src/main',
  );
  const file = path.join(main, 'AndroidManifest.xml');
  if (!form || !existsSync(file)) return [];
  const services = androidManifestRequirements(config.services, form);
  const before = readFileSync(file, 'utf8');
  let manifest = applyAndroidManifestRequirements(before, services);
  manifest = applyAndroidManifestRequirements(
    manifest,
    androidVideoRequirements(config.video, form),
  );
  if (manifest !== before) write(file, manifest);
  for (const [name, content] of Object.entries(services.resources)) {
    const resource = path.join(main, 'res', name);
    if (!existsSync(resource)) write(resource, content);
  }
  return services.unavailable;
}
