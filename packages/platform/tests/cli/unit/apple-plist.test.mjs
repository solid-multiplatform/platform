// The build writes what every Apple app needs, and what the app's config
// asks for, into the target's Info.plist: the scene manifest, the ProMotion
// key on iOS, the TV appearance on tvOS, the video settings and the
// services' background modes. It checks the usage descriptions only the app
// can write. Info.plist is the app's own file: what the author wrote is
// never changed, moved or removed, and a second build changes nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  applyAppleConfig,
  appleConfigPlist,
} from '../../../cli/apple-plist.mjs';
import { CliError } from '../../../cli/context.mjs';
import { config, scratch } from './helpers.mjs';

const template = (folder) =>
  readFileSync(
    new URL(
      `../../../examples/apple-tv/App_Resources/${folder}/Info.plist`,
      import.meta.url,
    ),
    'utf8',
  );
// The plists `init` gives a new app.
const starter = { ios: template('iOS'), 'apple-tv': template('tvOS') };

const plist = (body) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${body}</dict>
</plist>
`;

// An app scaffolded before the build wrote these keys.
const legacy = plist(`	<key>CFBundleDevelopmentRegion</key>
	<string>en</string>
	<key>UIRequiredDeviceCapabilities</key>
	<array>
		<string>arm64</string>
	</array>
`);

/**
 * The property list as values, read the way Apple's parser reads it:
 * comments are not there, and a key twice in one dictionary is an error.
 */
function parse(xml) {
  const tokens = [
    ...xml
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<\?xml[^>]*\?>|<!DOCTYPE[^>]*>/g, '')
      .matchAll(/<(\/?)(\w+)[^>]*?(\/?)>([^<]*)/g),
  ].map(([, close, tag, empty, text]) => ({ close, tag, empty, text }));
  let at = 0;
  const closes = (tag) => tokens[at].close && tokens[at].tag === tag;
  function value() {
    const { tag, empty, text } = tokens[at++];
    if (tag === 'true' || tag === 'false') {
      if (!empty) at++;
      return tag === 'true';
    }
    if (tag === 'string' || tag === 'integer') {
      if (empty) return '';
      at++;
      return tag === 'integer' ? Number(text) : text;
    }
    if (tag === 'array') {
      const items = [];
      if (empty) return items;
      while (!closes('array')) items.push(value());
      at++;
      return items;
    }
    if (tag === 'dict') {
      const entries = {};
      if (empty) return entries;
      while (!closes('dict')) {
        const key = tokens[at];
        assert.equal(key.tag, 'key', 'a dictionary entry starts with a key');
        at += 2;
        assert.ok(!Object.hasOwn(entries, key.text), 'duplicate ' + key.text);
        entries[key.text] = value();
      }
      at++;
      return entries;
    }
    throw new Error('Unexpected <' + tag + '>');
  }
  assert.equal(tokens[at++].tag, 'plist');
  const root = value();
  assert.ok(closes('plist'), 'one root dictionary');
  return root;
}

function app(t, target, contents = starter[target]) {
  const root = scratch(t);
  const folder = target === 'ios' ? 'iOS' : 'tvOS';
  const directory = path.join(root, 'targets', target, 'App_Resources');
  mkdirSync(path.join(directory, folder), { recursive: true });
  const file = path.join(directory, folder, 'Info.plist');
  writeFileSync(file, contents);
  return { root, file, read: () => readFileSync(file, 'utf8') };
}

const sceneManifest = { UIApplicationSupportsMultipleScenes: false };

test('the starter plists already carry the scene manifest, the ProMotion key and the TV appearance', (t) => {
  const ios = parse(starter.ios);
  const tv = parse(starter['apple-tv']);
  assert.deepEqual(ios.UIApplicationSceneManifest, sceneManifest);
  assert.equal(ios.CADisableMinimumFrameDurationOnPhone, true);
  assert.equal(ios.UIUserInterfaceStyle, undefined);
  assert.deepEqual(tv.UIApplicationSceneManifest, sceneManifest);
  assert.equal(tv.UIUserInterfaceStyle, 'Automatic');
  assert.equal(tv.CADisableMinimumFrameDurationOnPhone, undefined);
  // So the build has nothing to add to a new app.
  for (const target of ['ios', 'apple-tv']) {
    const scaffold = app(t, target);
    const written = applyAppleConfig(scaffold.root, target, config());
    assert.deepEqual(written, {
      file: scaffold.file,
      added: [],
      removed: [],
      unavailable: [],
    });
    assert.equal(scaffold.read(), starter[target]);
  }
});

test('an older app gets the scene manifest once, ProMotion only on iOS and the TV appearance only on tvOS', (t) => {
  const phone = app(t, 'ios', legacy);
  assert.deepEqual(applyAppleConfig(phone.root, 'ios', config()).added, [
    'UIApplicationSceneManifest',
    'CADisableMinimumFrameDurationOnPhone',
  ]);
  const written = phone.read();
  assert.deepEqual(parse(written), {
    ...parse(legacy),
    UIApplicationSceneManifest: sceneManifest,
    CADisableMinimumFrameDurationOnPhone: true,
  });
  // A second build changes nothing.
  assert.deepEqual(applyAppleConfig(phone.root, 'ios', config()).added, []);
  assert.equal(phone.read(), written);

  const tv = app(t, 'apple-tv', legacy);
  assert.deepEqual(applyAppleConfig(tv.root, 'apple-tv', config()).added, [
    'UIApplicationSceneManifest',
    'UIUserInterfaceStyle',
  ]);
  assert.deepEqual(parse(tv.read()), {
    ...parse(legacy),
    UIApplicationSceneManifest: sceneManifest,
    UIUserInterfaceStyle: 'Automatic',
  });
  const once = tv.read();
  applyAppleConfig(tv.root, 'apple-tv', config());
  assert.equal(tv.read(), once);
});

test("the author's own scene manifest, appearance and frame-rate keys are left alone", () => {
  const own = plist(`	<key>UIApplicationSceneManifest</key>
	<dict>
		<key>UIApplicationSupportsMultipleScenes</key>
		<true/>
		<key>UISceneConfigurations</key>
		<dict>
			<key>UIWindowSceneSessionRoleApplication</key>
			<array>
				<dict>
					<key>UISceneDelegateClassName</key>
					<string>MySceneDelegate</string>
				</dict>
			</array>
		</dict>
	</dict>
	<key>UIUserInterfaceStyle</key>
	<string>Dark</string>
	<key>CADisableMinimumFrameDurationOnPhone</key>
	<false/>
`);
  assert.equal(appleConfigPlist(own, 'ios', config()).plist, own);
  assert.equal(appleConfigPlist(own, 'apple-tv', config()).plist, own);
});

test('a key the author writes after the build added it replaces the build’s entry', () => {
  const built = appleConfigPlist(legacy, 'apple-tv', config()).plist;
  const authored = built.replace(
    '</dict>\n</plist>',
    '\t<key>UIUserInterfaceStyle</key>\n\t<string>Light</string>\n</dict>\n</plist>',
  );
  const after = appleConfigPlist(authored, 'apple-tv', config()).plist;
  assert.equal(parse(after).UIUserInterfaceStyle, 'Light');
  assert.doesNotMatch(after, /Automatic|solid-platform:apple:UIUserInterface/);
  assert.match(after, /solid-platform:apple:UIApplicationSceneManifest/);
});

test("a commented-out key is not the author's: the build still adds it", () => {
  const commented = plist(`	<!-- <key>UIApplicationSceneManifest</key><dict/> -->
	<key>CFBundleName</key>
	<string>Demo</string>
`);
  const { plist: after } = appleConfigPlist(commented, 'apple-tv', config());
  assert.deepEqual(parse(after).UIApplicationSceneManifest, sceneManifest);
});

test('hand-written XML keeps its comments, nested arrays and key order', () => {
  const written = plist(`	<!-- The app's own URL types. -->
	<key>CFBundleURLTypes</key>
	<array>
		<dict>
			<key>CFBundleURLSchemes</key>
			<array><string>manual</string><array><string>nested</string></array></array>
		</dict>
	</array>
	<key>UIBackgroundModes</key>
	<array>
		<!-- fetched by the app's own refresh -->
		<string>fetch</string>
	</array>
	<key>NSFaceIDUsageDescription</key>
	<string>Unlock your profile</string>
	<key>ZLast</key>
	<integer>3</integer>
`);
  const settings = config({
    services: ['biometrics', 'push'],
    video: { backgroundPlayback: true },
  });
  const { plist: after } = appleConfigPlist(written, 'ios', settings);
  for (const comment of [
    "<!-- The app's own URL types. -->",
    "<!-- fetched by the app's own refresh -->",
  ])
    assert.ok(after.includes(comment));
  const before = parse(written);
  const parsed = parse(after);
  // Every key the author wrote, in the author's order, with its value.
  assert.deepEqual(
    Object.keys(parsed).filter((key) => Object.hasOwn(before, key)),
    Object.keys(before),
  );
  for (const key of Object.keys(before))
    if (key !== 'UIBackgroundModes') assert.deepEqual(parsed[key], before[key]);
  assert.deepEqual(parsed.UIBackgroundModes, [
    'fetch',
    'audio',
    'remote-notification',
  ]);
  assert.equal(appleConfigPlist(after, 'ios', settings).plist, after);
});

test('iOS opts into the video features and combines background modes', () => {
  const existing = starter.ios.replace(
    '</dict>\n</plist>',
    `	<key>UIBackgroundModes</key>
	<array><string>fetch</string></array>
</dict>
</plist>`,
  );
  const opts = config({
    video: { pictureInPicture: true, backgroundPlayback: true },
  });
  const { plist: written } = appleConfigPlist(existing, 'ios', opts);
  const parsed = parse(written);
  assert.equal(parsed.SolidVideoPictureInPicture, true);
  assert.equal(parsed.SolidVideoBackgroundPlayback, true);
  assert.deepEqual(parsed.UIBackgroundModes, ['fetch', 'audio']);
  assert.equal(appleConfigPlist(written, 'ios', opts).plist, written);
});

test('PiP on its own declares audio mode and only its own capability', () => {
  assert.equal(
    appleConfigPlist(starter.ios, 'ios', config()).plist,
    starter.ios,
  );
  const { plist: written } = appleConfigPlist(
    starter.ios,
    'ios',
    config({ video: { pictureInPicture: true } }),
  );
  const parsed = parse(written);
  assert.deepEqual(parsed.UIBackgroundModes, ['audio']);
  assert.equal(parsed.SolidVideoPictureInPicture, true);
  assert.doesNotMatch(written, /SolidVideoBackgroundPlayback/);
});

test('tvOS takes no video settings: its player reads none', () => {
  const opts = config({
    video: { pictureInPicture: true, backgroundPlayback: true },
  });
  assert.equal(
    appleConfigPlist(starter['apple-tv'], 'apple-tv', opts).plist,
    starter['apple-tv'],
  );
});

test("turning a video option off removes the build's entries and keeps the author's", (t) => {
  const phone = app(
    t,
    'ios',
    starter.ios.replace(
      '</dict>\n</plist>',
      '\t<key>UIBackgroundModes</key>\n\t<array>\n\t\t<string>location</string>\n\t</array>\n</dict>\n</plist>',
    ),
  );
  const authored = phone.read();
  const on = config({
    video: { pictureInPicture: true, backgroundPlayback: true },
  });
  // In the plist's order: the author's array comes first.
  assert.deepEqual(applyAppleConfig(phone.root, 'ios', on).added, [
    'UIBackgroundModes audio',
    'SolidVideoPictureInPicture',
    'SolidVideoBackgroundPlayback',
  ]);
  const pipOnly = applyAppleConfig(
    phone.root,
    'ios',
    config({ video: { pictureInPicture: true } }),
  );
  assert.deepEqual(pipOnly.added, []);
  assert.deepEqual(pipOnly.removed, ['SolidVideoBackgroundPlayback']);
  const off = applyAppleConfig(phone.root, 'ios', config());
  assert.deepEqual(off.removed, [
    'UIBackgroundModes audio',
    'SolidVideoPictureInPicture',
  ]);
  assert.equal(phone.read(), authored);
  // An array the build made itself goes with its last entry.
  const bare = app(t, 'ios');
  applyAppleConfig(bare.root, 'ios', on);
  applyAppleConfig(bare.root, 'ios', config());
  assert.equal(bare.read(), starter.ios);
});

test('a service that needs a usage description fails the build until the plist has it', (t) => {
  const phone = app(t, 'ios');
  const settings = config({
    services: ['settings', 'biometrics', 'geolocation'],
  });
  assert.throws(
    () => applyAppleConfig(phone.root, 'ios', settings),
    (error) => {
      assert.ok(error instanceof CliError);
      const file = path.join(
        'targets',
        'ios',
        'App_Resources',
        'iOS',
        'Info.plist',
      );
      assert.ok(error.message.includes(file), error.message);
      assert.match(error.message, /NSFaceIDUsageDescription, for biometrics/);
      assert.match(
        error.message,
        /NSLocationWhenInUseUsageDescription, for geolocation/,
      );
      return true;
    },
  );
  // Nothing was written.
  assert.equal(phone.read(), starter.ios);
  // An empty sentence is not a description either.
  writeFileSync(
    phone.file,
    starter.ios.replace(
      '</dict>\n</plist>',
      '\t<key>NSFaceIDUsageDescription</key>\n\t<string>Sign in with your face</string>\n\t<key>NSLocationWhenInUseUsageDescription</key>\n\t<string> </string>\n</dict>\n</plist>',
    ),
  );
  assert.throws(
    () => applyAppleConfig(phone.root, 'ios', settings),
    (error) =>
      /NSLocationWhenInUseUsageDescription/.test(error.message) &&
      !/NSFaceIDUsageDescription/.test(error.message),
  );
  writeFileSync(
    phone.file,
    phone
      .read()
      .replace('<string> </string>', '<string>Find stores near you</string>'),
  );
  const declared = phone.read();
  assert.deepEqual(applyAppleConfig(phone.root, 'ios', settings), {
    file: phone.file,
    added: [],
    removed: [],
    unavailable: [],
  });
  assert.equal(phone.read(), declared);
});

test('tvOS has neither biometrics nor location, so it needs no description for them', (t) => {
  const tv = app(t, 'apple-tv');
  const written = applyAppleConfig(
    tv.root,
    'apple-tv',
    config({
      services: ['biometrics', 'geolocation', 'mediaSession', 'keyEvents'],
    }),
  );
  assert.deepEqual(written.unavailable, ['biometrics', 'geolocation']);
  assert.equal(tv.read(), starter['apple-tv']);
});

test('the media session declares no background mode: playing on is video.backgroundPlayback', () => {
  for (const target of ['ios', 'apple-tv'])
    assert.equal(
      appleConfigPlist(
        starter[target],
        target,
        config({ services: ['mediaSession'] }),
      ).plist,
      starter[target],
    );
});

test('push and jobs get their background modes; jobs needs the task identifiers', () => {
  const { plist: pushed } = appleConfigPlist(
    starter.ios,
    'ios',
    config({ services: ['push'] }),
  );
  assert.deepEqual(parse(pushed).UIBackgroundModes, ['remote-notification']);
  const missing = appleConfigPlist(
    starter.ios,
    'ios',
    config({ services: ['jobs'] }),
  );
  assert.deepEqual(missing.missing, [
    { key: 'BGTaskSchedulerPermittedIdentifiers', services: ['jobs'] },
  ]);
  // An empty list permits no task: BGTaskScheduler refuses every one.
  for (const empty of ['<array/>', '<array>\n\t</array>'])
    assert.deepEqual(
      appleConfigPlist(
        starter.ios.replace(
          '</dict>\n</plist>',
          `\t<key>BGTaskSchedulerPermittedIdentifiers</key>\n\t${empty}\n</dict>\n</plist>`,
        ),
        'ios',
        config({ services: ['jobs'] }),
      ).missing,
      [{ key: 'BGTaskSchedulerPermittedIdentifiers', services: ['jobs'] }],
    );
  const withTasks = starter.ios.replace(
    '</dict>\n</plist>',
    '\t<key>BGTaskSchedulerPermittedIdentifiers</key>\n\t<array>\n\t\t<string>com.example.refresh</string>\n\t</array>\n</dict>\n</plist>',
  );
  const jobs = appleConfigPlist(
    withTasks,
    'ios',
    config({ services: ['jobs'] }),
  );
  assert.deepEqual(jobs.missing, []);
  assert.deepEqual(parse(jobs.plist).UIBackgroundModes, ['fetch']);
});

test('services with no Apple provider are reported, and need nothing', () => {
  const settings = config({
    services: [
      'calendar',
      'contacts',
      'sensors',
      'keyEvents',
      'clipboard',
      'push',
    ],
  });
  const phone = appleConfigPlist(starter.ios, 'ios', settings);
  // keyEvents is the key bridge on both: a hardware keyboard on iOS.
  assert.deepEqual(phone.unavailable, ['calendar', 'contacts', 'sensors']);
  assert.deepEqual(phone.missing, []);
  const tv = appleConfigPlist(starter['apple-tv'], 'apple-tv', settings);
  assert.deepEqual(tv.unavailable, [
    'calendar',
    'contacts',
    'sensors',
    'clipboard',
    'push',
  ]);
  assert.equal(tv.plist, starter['apple-tv']);
});

test('a self-closing UIBackgroundModes array is filled, and one that is not an array is refused', () => {
  const empty = plist('\t<key>UIBackgroundModes</key>\n\t<array/>\n');
  const opts = config({ video: { backgroundPlayback: true } });
  const { plist: filled } = appleConfigPlist(empty, 'ios', opts);
  assert.deepEqual(parse(filled).UIBackgroundModes, ['audio']);
  assert.equal(appleConfigPlist(filled, 'ios', opts).plist, filled);
  assert.throws(
    () =>
      appleConfigPlist(
        plist('\t<key>UIBackgroundModes</key>\n\t<string>audio</string>\n'),
        'ios',
        opts,
      ),
    /UIBackgroundModes must be an array/,
  );
});

test('a target without an Info.plist, or not an Apple target, is left alone', (t) => {
  const root = scratch(t);
  assert.deepEqual(applyAppleConfig(root, 'ios', config()), {
    file: path.join(root, 'targets/ios/App_Resources/iOS/Info.plist'),
    added: [],
    removed: [],
    unavailable: [],
  });
  assert.deepEqual(applyAppleConfig(root, 'android', config()).added, []);
});
