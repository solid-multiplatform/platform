import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { validateConfig } from '../../../cli/config.mjs';
import {
  androidNativeLinks,
  appleAssociatedDomains,
  appleURLTypes,
  syncNativeAppLinks,
} from '../../../cli/native-links.mjs';

const empty = { schemes: [], hosts: [] };

const android = `<manifest xmlns:android="http://schemas.android.com/apk/res/android">
  <application>
    <activity android:name="com.example.Secondary">
      <intent-filter><data android:scheme="custom" /></intent-filter>
    </activity>
    <activity android:name='com.tns.NativeScriptActivity' android:exported="true">
      <intent-filter><data android:scheme="manual" /></intent-filter>
    </activity>
  </application>
</manifest>
`;

const plist = (body) =>
  `<plist version="1.0">\n<dict>\n${body}</dict>\n</plist>\n`;

const customURL = plist(`	<key>CFBundleURLTypes</key>
	<array>
		<dict>
			<key>CFBundleURLSchemes</key>
			<array><string>manual</string></array>
		</dict>
	</array>
	<key>UIBackgroundModes</key>
	<array><string>audio</string></array>
`);

const customDomains = plist(`	<key>com.apple.developer.associated-domains</key>
	<array>
		<string>webcredentials:accounts.example.com</string>
		<string>applinks:manual.example.com</string>
	</array>
	<key>aps-environment</key>
	<string>development</string>
`);

test('Android uses separate filters and leaves custom activities and filters intact', () => {
  const links = {
    schemes: ['music', 'music'],
    hosts: ['links.example.com', '*.example.net'],
  };
  const output = androidNativeLinks(android, links);
  const [untouched, launcher] = output.split(
    "android:name='com.tns.NativeScriptActivity'",
  );
  assert.match(untouched, /android:scheme="custom"/);
  assert.doesNotMatch(untouched, /solid-platform/);
  assert.match(launcher, /android:scheme="manual"/);
  assert.equal(launcher.match(/android:scheme="music"/g)?.length, 1);
  assert.equal(launcher.match(/android:autoVerify="true"/g)?.length, 2);
  assert.match(
    launcher,
    /android:scheme="http"[^<]*\/>\s*<data android:scheme="https"[^<]*\/>\s*<data android:host="links\.example\.com"/,
  );
  assert.equal(androidNativeLinks(output, links), output);
  const replacement = androidNativeLinks(output, {
    schemes: ['other'],
    hosts: ['new.example.com'],
  });
  assert.doesNotMatch(replacement, /links\.example\.com|example\.net|music/);
  assert.equal(androidNativeLinks(replacement, empty), android);
});

test('iOS schemes preserve existing nested URL types and unrelated plist entries', () => {
  const after = appleURLTypes(customURL, ['music', 'music']);
  assert.equal(after.match(/<string>music<\/string>/g)?.length, 1);
  assert.match(after, /<array><string>manual<\/string><\/array>/);
  assert.match(after, /<array><string>audio<\/string><\/array>/);
  assert.equal(appleURLTypes(after, ['music']), after);
  assert.equal(appleURLTypes(after, []), customURL);
  assert.equal(
    appleURLTypes(appleURLTypes(plist(''), ['music']), []),
    plist(''),
  );
});

test('iOS domain sync keeps custom values and drops only CLI associations', () => {
  const out = appleAssociatedDomains(customDomains, [
    'manual.example.com',
    'links.example.com',
  ]);
  assert.equal(out.match(/applinks:manual\.example\.com/g)?.length, 1);
  assert.match(out, /applinks:links\.example\.com/);
  assert.match(out, /webcredentials:accounts\.example\.com/);
  assert.match(
    out,
    /<key>aps-environment<\/key>\s*<string>development<\/string>/,
  );
  const changed = appleAssociatedDomains(out, ['*.new.example.com']);
  assert.doesNotMatch(changed, /applinks:links\.example\.com/);
  assert.match(changed, /applinks:\*\.new\.example\.com/);
  assert.equal(appleAssociatedDomains(changed, []), customDomains);
});

test('iOS leaves a source entitlements file after removing the last managed host', (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), 'solid-native-links-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'App_Resources/iOS/app.entitlements');
  syncNativeAppLinks(directory, 'ios', {
    schemes: [],
    hosts: ['links.example.com'],
  });
  assert.match(readFileSync(file, 'utf8'), /applinks:links\.example\.com/);
  syncNativeAppLinks(directory, 'ios', empty);
  const after = readFileSync(file, 'utf8');
  assert.match(after, /<dict>\s*<\/dict>/);
  assert.doesNotMatch(after, /associated-domains|links\.example\.com/);
});

test('apple-tv syncs schemes and associated domains under App_Resources/tvOS', (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), 'solid-native-links-tv-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const tvDir = path.join(directory, 'App_Resources/tvOS');
  mkdirSync(tvDir, { recursive: true });
  writeFileSync(path.join(tvDir, 'Info.plist'), plistWithCustom);
  syncNativeAppLinks(directory, 'apple-tv', {
    schemes: ['solidprobe'],
    hosts: ['tv.example.com'],
  });
  assert.match(
    readFileSync(path.join(tvDir, 'Info.plist'), 'utf8'),
    /<string>solidprobe<\/string>/,
  );
  assert.match(
    readFileSync(path.join(tvDir, 'app.entitlements'), 'utf8'),
    /applinks:tv\.example\.com/,
  );
});

test('the config accepts DNS host names and declines URL paths or web schemes as custom schemes', () => {
  const config = { name: 'links', targets: ['android', 'ios'] };
  assert.deepEqual(
    validateConfig({
      ...config,
      deepLinks: { hosts: ['Links.Example.COM', '*.example.net'] },
    }).deepLinks.hosts,
    ['links.example.com', '*.example.net'],
  );
  for (const host of [
    'https://example.com',
    'example.com:443',
    'example.com/album',
    '../example.com',
    '127.0.0.1',
  ])
    assert.throws(
      () => validateConfig({ ...config, deepLinks: { hosts: [host] } }),
      /deepLinks\.hosts\[0\]/,
    );
  assert.throws(
    () => validateConfig({ ...config, deepLinks: { schemes: ['https'] } }),
    /deepLinks\.schemes\[0\]/,
  );
});
