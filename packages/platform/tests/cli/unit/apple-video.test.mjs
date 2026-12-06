import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { appleVideoPlist } from '../../../cli/apple-video.mjs';

const starter = readFileSync(
  new URL(
    '../../../examples/apple-tv/App_Resources/iOS/Info.plist',
    import.meta.url,
  ),
  'utf8',
);

test('iOS opts into the video features and combines background modes', () => {
  const existing = starter.replace(
    '</dict>',
    `
  <key>UIBackgroundModes</key>
  <array><string>fetch</string></array>
</dict>`,
  );
  const opts = { pictureInPicture: true, backgroundPlayback: true };
  const plist = appleVideoPlist(existing, opts);
  assert.match(plist, /<key>SolidVideoPictureInPicture<\/key>\s*<true\/>/);
  assert.match(plist, /<key>SolidVideoBackgroundPlayback<\/key>\s*<true\/>/);
  assert.match(
    plist,
    /<array><string>fetch<\/string>\s*<string>audio<\/string>\s*<\/array>/,
  );
  assert.equal(appleVideoPlist(plist, opts), plist);
});

test('PiP on its own declares audio mode and only its own capability', () => {
  assert.equal(appleVideoPlist(starter, {}), starter);
  const plist = appleVideoPlist(starter, { pictureInPicture: true });
  assert.match(
    plist,
    /<key>UIBackgroundModes<\/key>\s*<array>\s*<string>audio<\/string>/,
  );
  assert.doesNotMatch(plist, /SolidVideoBackgroundPlayback/);
});
