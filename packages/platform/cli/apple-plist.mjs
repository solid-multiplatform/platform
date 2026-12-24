import path from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { CliError } from './context.mjs';
import { write } from './files.mjs';
import { plistKey, updatePlistStrings, updatePlistValue } from './plist.mjs';
import { appleInfoPlistRequirements } from '../hosts/nativescript/providers/apple/plist.mjs';

const FORMS = { ios: 'phone', 'apple-tv': 'tv' };
const FOLDERS = { ios: 'iOS', 'apple-tv': 'tvOS' };
const scope = 'apple';
const backgroundModes = 'UIBackgroundModes';
// What the app writes as the value of a key it must declare itself; a usage
// description otherwise.
const HINTS = {
  BGTaskSchedulerPermittedIdentifiers:
    'the identifiers of the background tasks the app registers',
};

/**
 * The root keys the build keeps in the plist, by value: null for none.
 * Each is added only when the author has not written the key.
 */
function values(form, video) {
  const phone = form === 'phone';
  return {
    // UIKit's scene life cycle: an app built with the iOS 27 or tvOS 27 SDK
    // must use it or it does not launch (TN3187). NativeScript core turns
    // its SceneDelegate on when the manifest exists and answers the scene
    // configuration itself, so the manifest names no delegate class.
    UIApplicationSceneManifest: [
      '<dict>',
      '\t<key>UIApplicationSupportsMultipleScenes</key>',
      '\t<false/>',
      '</dict>',
    ],
    // Without it an iPhone keeps the app's display links at 60 Hz on a
    // ProMotion screen.
    CADisableMinimumFrameDurationOnPhone: phone ? ['<true/>'] : null,
    // tvOS follows the TV's light or dark appearance only for an app that
    // opts in; Apple's tvOS guidance says it is light otherwise.
    UIUserInterfaceStyle: phone ? null : ['<string>Automatic</string>'],
    // What the video package's iOS player may do (SolidPlayback.swift).
    SolidVideoPictureInPicture:
      phone && video?.pictureInPicture ? ['<true/>'] : null,
    SolidVideoBackgroundPlayback:
      phone && video?.backgroundPlayback ? ['<true/>'] : null,
  };
}

/** A root key with a value that is not an empty string or an empty array. */
function declared(plist, key) {
  const found = plistKey(plist, key);
  return (
    found !== undefined &&
    !/^\s*(?:<!--[\s\S]*?-->\s*)*<(string|array)(?:\s*\/>|>\s*<\/\1>)/.test(
      plist.slice(found.afterKey),
    )
  );
}

/** The CLI's entries in the plist, by name: a key, or `UIBackgroundModes <mode>`. */
function entries(plist) {
  const names = [];
  const blocks =
    /<!-- solid-platform:apple:([^:]+):start -->([\s\S]*?)<!-- solid-platform:apple:\1:end -->/g;
  for (const [, key, body] of plist.matchAll(blocks)) {
    if (key !== backgroundModes) names.push(key);
    else
      for (const [, mode] of body.matchAll(/<string>([^<]*)<\/string>/g))
        names.push(key + ' ' + mode);
  }
  return names;
}

/**
 * `plist` with what an Apple app needs and its config asks for: the scene
 * manifest, the ProMotion key on iOS, the TV appearance on tvOS, the video
 * settings on iOS and the background modes of the services and the video
 * settings. `missing` lists the keys the services need that only the app
 * can write (a usage description is the app's own sentence, in its own
 * plist, where iOS also localizes it from), with the services that need
 * them. `unavailable` lists the services with no provider on the target.
 */
export function appleConfigPlist(plist, target, config) {
  const form = FORMS[target];
  if (!form) throw new TypeError('Not an Apple target: ' + target);
  const services = config.services ?? [];
  const needs = appleInfoPlistRequirements(services, form);
  const missing = [];
  for (const service of new Set(services)) {
    const own = appleInfoPlistRequirements([service], form);
    for (const key of [...own.usageDescriptions, ...own.infoPlistKeys]) {
      if (declared(plist, key)) continue;
      const entry = missing.find((each) => each.key === key);
      if (entry) entry.services.push(service);
      else missing.push({ key, services: [service] });
    }
  }
  for (const [key, value] of Object.entries(values(form, config.video)))
    plist = updatePlistValue(plist, scope, key, value);
  const video = config.video ?? {};
  const modes = [...needs.backgroundModes];
  // The iOS player plays on in the background, and in picture in picture,
  // only with the audio mode.
  if (form === 'phone' && (video.pictureInPicture || video.backgroundPlayback))
    modes.push('audio');
  plist = updatePlistStrings(plist, scope, backgroundModes, modes.sort());
  return { plist, missing, unavailable: needs.unavailable };
}

/**
 * Writes what the app needs and its config asks for into the target's
 * App_Resources/<iOS|tvOS>/Info.plist (see appleConfigPlist), idempotently:
 * each entry sits between the CLI's comments, a key the author wrote is
 * never changed, moved or removed, and an entry the config no longer asks
 * for is removed. Throws, before writing, when a service needs a key only
 * the app can write. The caller gets the added and removed entries with the
 * file's path, and the services with no provider on this target.
 */
export function applyAppleConfig(root, target, config) {
  const file = path.join(
    root,
    'targets',
    target,
    'App_Resources',
    FOLDERS[target] ?? '',
    'Info.plist',
  );
  if (!FORMS[target] || !existsSync(file))
    return { file, added: [], removed: [], unavailable: [] };
  const before = readFileSync(file, 'utf8');
  const { plist, missing, unavailable } = appleConfigPlist(
    before,
    target,
    config,
  );
  if (missing.length) {
    const relative = path.relative(root, file);
    throw new CliError(
      [
        `${relative} lacks what the services in ${path.basename(config.source ?? 'solid-platform.config.json')} need:`,
        ...missing.map(
          ({ key, services }) =>
            `  ${key}, for ${services.join(', ')}: ` +
            (HINTS[key] ??
              'the sentence iOS shows when it asks for the permission'),
        ),
        `Add ${missing.length > 1 ? 'these keys' : 'the key'} to ${relative}, or remove the service${missing.length > 1 ? 's' : ''} from the config.`,
      ].join('\n'),
    );
  }
  if (plist !== before) write(file, plist);
  const had = entries(before);
  const has = entries(plist);
  return {
    file,
    added: has.filter((name) => !had.includes(name)),
    removed: had.filter((name) => !has.includes(name)),
    unavailable,
  };
}
