// The build writes what the app's config asks for into the target's
// AndroidManifest.xml: the entries of the services it lists, and of `video`.
// The manifest is the app's own file, so the build is also told what it
// added, to say so.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyAndroidConfig } from '../../../cli/android-manifest.mjs';
import { config, scratch } from './helpers.mjs';

// The manifest `init` gives a new app.
const generated = readFileSync(
  fileURLToPath(
    new URL('../../../hosts/android/AndroidManifest.xml', import.meta.url),
  ),
  'utf8',
);

function app(t, target) {
  const root = scratch(t);
  const main = path.join(
    root,
    'targets',
    target,
    'App_Resources/Android/src/main',
  );
  mkdirSync(main, { recursive: true });
  const file = path.join(main, 'AndroidManifest.xml');
  writeFileSync(file, generated);
  return { root, main, file, read: () => readFileSync(file, 'utf8') };
}

test('video.pictureInPicture lets the phone activity be shown small', (t) => {
  const phone = app(t, 'android');
  assert.doesNotMatch(generated, /supportsPictureInPicture/);
  const written = applyAndroidConfig(
    phone.root,
    'android',
    config({ video: { pictureInPicture: true } }),
  );
  assert.match(
    phone.read(),
    /<activity android:supportsPictureInPicture="true" /,
  );
  assert.equal(written.file, phone.file);
  assert.deepEqual(written.added, ['android:supportsPictureInPicture']);
  // A TV has no such window, and an app that did not ask gets nothing.
  const tv = app(t, 'android-tv');
  const onTv = applyAndroidConfig(
    tv.root,
    'android-tv',
    config({ video: { pictureInPicture: true } }),
  );
  assert.equal(tv.read(), generated);
  assert.deepEqual(onTv.added, []);
  const plain = app(t, 'android');
  applyAndroidConfig(plain.root, 'android', config());
  assert.equal(plain.read(), generated);
});

test('video.backgroundPlayback writes the Media3 service and permissions once', (t) => {
  const phone = app(t, 'android');
  const settings = config({ video: { backgroundPlayback: true } });
  const written = applyAndroidConfig(phone.root, 'android', settings);
  const manifest = phone.read();
  assert.deepEqual(written.added, [
    'uses-permission android.permission.FOREGROUND_SERVICE',
    'uses-permission android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK',
    'service dev.solidmultiplatform.video.PlaybackService',
    'action androidx.media3.session.MediaSessionService',
  ]);
  assert.match(
    manifest,
    /<service android:name="dev\.solidmultiplatform\.video\.PlaybackService" android:exported="false" android:foregroundServiceType="mediaPlayback">\s*<intent-filter>\s*<action android:name="androidx\.media3\.session\.MediaSessionService" \/>\s*<\/intent-filter>\s*<\/service>/,
  );
  assert.deepEqual(
    applyAndroidConfig(phone.root, 'android', settings).added,
    [],
  );
  assert.equal(phone.read(), manifest);
});

test('disabling video options on an existing scaffold removes their owned declarations', (t) => {
  const phone = app(t, 'android');
  const enabled = config({
    video: { pictureInPicture: true, backgroundPlayback: true },
  });
  const disabled = config({
    video: { pictureInPicture: false, backgroundPlayback: false },
  });
  applyAndroidConfig(phone.root, 'android', enabled);
  assert.match(phone.read(), /solid-platform:video\.pictureInPicture/);
  assert.match(phone.read(), /solid-platform:video\.backgroundPlayback/);

  const result = applyAndroidConfig(phone.root, 'android', disabled);
  assert.deepEqual(result.added, []);
  assert.deepEqual(result.removed, [
    'android:supportsPictureInPicture',
    'service dev.solidmultiplatform.video.PlaybackService',
    'action androidx.media3.session.MediaSessionService',
  ]);
  assert.doesNotMatch(
    phone.read(),
    /supportsPictureInPicture|PlaybackService|solid-platform:video\./,
  );
  assert.match(phone.read(), /android\.permission\.FOREGROUND_SERVICE"/);
  assert.match(
    phone.read(),
    /android\.permission\.FOREGROUND_SERVICE_MEDIA_PLAYBACK"/,
  );
  assert.deepEqual(
    applyAndroidConfig(phone.root, 'android', disabled).removed,
    [],
  );

  applyAndroidConfig(phone.root, 'android', enabled);
  assert.equal(
    phone.read().match(/android:supportsPictureInPicture/g)?.length,
    1,
  );
  assert.equal(
    phone
      .read()
      .match(/android:name="dev\.solidmultiplatform\.video\.PlaybackService"/g)
      ?.length,
    1,
  );
});

test('app-authored video service and activity attributes survive config changes', (t) => {
  const phone = app(t, 'android');
  const authoredService =
    "    <service android:name = 'dev.solidmultiplatform.video.PlaybackService' android:exported='false' android:foregroundServiceType='mediaPlayback' />\n";
  writeFileSync(
    phone.file,
    generated
      .replace(
        '<activity ',
        "<activity android:supportsPictureInPicture = 'true' ",
      )
      .replace('  </application>', authoredService + '  </application>'),
  );
  applyAndroidConfig(
    phone.root,
    'android',
    config({ video: { pictureInPicture: true, backgroundPlayback: true } }),
  );
  const manifest = phone.read();
  assert.doesNotMatch(manifest, /solid-platform:video\./);
  assert.equal(manifest.match(/android:supportsPictureInPicture/g)?.length, 1);
  assert.equal(
    manifest.match(/dev\.solidmultiplatform\.video\.PlaybackService/g)?.length,
    1,
  );
  assert.deepEqual(
    applyAndroidConfig(phone.root, 'android', config()).removed,
    [],
  );
  assert.equal(phone.read(), manifest);
});

test('the CLI preserves the generated service after the app customizes it', (t) => {
  const phone = app(t, 'android');
  applyAndroidConfig(
    phone.root,
    'android',
    config({ video: { backgroundPlayback: true } }),
  );
  const custom = phone
    .read()
    .replace(
      'android:foregroundServiceType="mediaPlayback"',
      'android:foregroundServiceType="mediaPlayback" android:stopWithTask="true"',
    );
  writeFileSync(phone.file, custom);
  assert.deepEqual(
    applyAndroidConfig(phone.root, 'android', config()).removed,
    [],
  );
  assert.equal(phone.read(), custom);
});

test('the services the config lists get their manifest entries, once', (t) => {
  const phone = app(t, 'android');
  const settings = config({
    services: ['share', 'haptics', 'no-such-service'],
  });
  const written = applyAndroidConfig(phone.root, 'android', settings);
  assert.deepEqual(written.unavailable, ['no-such-service']);
  assert.deepEqual(written.added, [
    'uses-permission android.permission.VIBRATE',
    'action android.intent.action.SEND',
    'provider androidx.core.content.FileProvider',
    'res/xml/solid_file_paths.xml',
  ]);
  const first = phone.read();
  assert.match(
    first,
    /<uses-permission android:name="android\.permission\.VIBRATE" \/>/,
  );
  assert.match(
    first,
    /<action android:name="android\.intent\.action\.SEND" \/>/,
  );
  assert.match(first, /androidx\.core\.content\.FileProvider/);
  assert.equal(
    existsSync(path.join(phone.main, 'res/xml/solid_file_paths.xml')),
    true,
  );
  // A second build finds everything there, and has nothing to report.
  assert.deepEqual(
    applyAndroidConfig(phone.root, 'android', settings).added,
    [],
  );
  assert.equal(phone.read(), first);
  // A TV has no haptics provider: it is reported, and nothing is written.
  const tv = app(t, 'android-tv');
  const onTv = applyAndroidConfig(
    tv.root,
    'android-tv',
    config({ services: ['haptics'] }),
  );
  assert.deepEqual(onTv.unavailable, ['haptics']);
  assert.deepEqual(onTv.added, []);
  assert.equal(tv.read(), generated);
});

test('a target without a manifest is left alone', (t) => {
  const root = scratch(t);
  assert.deepEqual(applyAndroidConfig(root, 'android', config()).added, []);
  assert.deepEqual(applyAndroidConfig(root, 'web', config()).added, []);
});
