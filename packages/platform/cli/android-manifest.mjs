import path from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { write } from './files.mjs';
import {
  androidManifestRequirements,
  applyAndroidManifestRequirements,
  applyAndroidVideoRequirements,
} from '../hosts/nativescript/providers/android/requirements.mjs';

const FORMS = { android: 'phone', 'android-tv': 'tv' };

/** What the lines of `after` that are not in `before` declare, by name. */
function entries(before, after) {
  const had = new Set(before.split('\n'));
  const names = [];
  for (const line of after.split('\n')) {
    if (had.has(line)) continue;
    const text = line.trim();
    const name = /android:name="([^"]+)"/.exec(text)?.[1];
    if (text.startsWith('<activity ')) {
      // An attribute was put on the launcher activity.
      const old = before
        .split('\n')
        .find((each) => each.includes('<activity '));
      for (const [attribute] of text.matchAll(/android:\w+(?==)/g))
        if (!old?.includes(attribute + '=')) names.push(attribute);
    } else if (
      name &&
      /^<(uses-permission|uses-feature|provider|service|action)\b/.test(text)
    )
      names.push(/^<([\w-]+)/.exec(text)[1] + ' ' + name);
  }
  return names;
}

/**
 * Writes what the app's config asks for into the target's
 * AndroidManifest.xml: the permissions, queries, provider and activity
 * attributes of the `services` it lists, and of `video`. An unchanged config
 * is idempotent. The CLI can remove video declarations it previously added.
 *
 * The manifest is the app's own file, which NativeScript builds from where
 * it is; there is no copy of it in the build directory to write to instead.
 * The caller gets the added and removed entries with their file path.
 * `unavailable` lists the services this target cannot provide.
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
  if (!form || !existsSync(file))
    return { file, added: [], removed: [], unavailable: [] };
  const services = androidManifestRequirements(config.services, form);
  const before = readFileSync(file, 'utf8');
  const manifest = applyAndroidVideoRequirements(
    applyAndroidManifestRequirements(before, services),
    config.video,
    form,
  );
  if (manifest !== before) write(file, manifest);
  const added = entries(before, manifest);
  for (const [name, content] of Object.entries(services.resources)) {
    const resource = path.join(main, 'res', name);
    if (existsSync(resource)) continue;
    write(resource, content);
    added.push('res/' + name);
  }
  return {
    file,
    added,
    removed: entries(manifest, before),
    unavailable: services.unavailable,
  };
}
