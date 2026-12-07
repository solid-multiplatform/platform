import path from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { write } from './files.mjs';

/** The iOS video options and the background mode they need. */
export function appleVideoPlist(plist, video) {
  const options = [
    ['SolidVideoPictureInPicture', video?.pictureInPicture],
    ['SolidVideoBackgroundPlayback', video?.backgroundPlayback],
  ].filter(([, enabled]) => enabled);
  if (!options.length) return plist;

  const key = (name) => `<key>${name}</key>`;
  const added = options
    .filter(([name]) => !plist.includes(key(name)))
    .map(([name]) => `\t${key(name)}\n\t<true/>`);
  const modes =
    /(<key>\s*UIBackgroundModes\s*<\/key>\s*<array>)([\s\S]*?)(<\/array>)/;
  const existingModes = modes.exec(plist);
  if (existingModes) {
    if (!/<string>\s*audio\s*<\/string>/.test(existingModes[2]))
      plist = plist.replace(
        modes,
        (_all, start, contents, end) =>
          `${start}${contents.trimEnd()}\n\t\t<string>audio</string>\n\t${end}`,
      );
  } else {
    if (plist.includes(key('UIBackgroundModes')))
      throw new Error('Info.plist UIBackgroundModes must be an array');
    added.push(
      '\t<key>UIBackgroundModes</key>\n\t<array>\n\t\t<string>audio</string>\n\t</array>',
    );
  }
  if (!added.length) return plist;
  const end = /<\/dict>\s*<\/plist>/;
  if (!end.test(plist))
    throw new Error('Expected an XML Info.plist dictionary');
  return plist.replace(end, (closing) => added.join('\n') + '\n' + closing);
}

export function applyAppleVideoConfig(directory, video) {
  const file = path.join(directory, 'App_Resources/iOS/Info.plist');
  if (!existsSync(file)) return false;
  const before = readFileSync(file, 'utf8');
  const after = appleVideoPlist(before, video);
  if (after === before) return false;
  write(file, after);
  return true;
}
