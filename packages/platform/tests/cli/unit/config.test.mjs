import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, validateConfig } from '../../../cli/config.mjs';
import { project } from '../../../cli/files.mjs';
import { scratch } from './helpers.mjs';

const good = {
  id: 'com.example.app',
  name: 'my-app',
  displayName: 'My App & Co.',
  version: '1.4.0',
  targets: ['web', 'roku', 'android-tv'],
  app: {
    fonts: [{ family: 'Lato', atlas: 'Lato-Regular.msdf', file: 'Lato.ttf' }],
    designSize: { width: 1920, height: 1080 },
    theme: 'dark',
    overscan: 0.03,
  },
  icons: { default: 'assets/icon.png' },
  splash: 'assets/splash.png',
  deepLinks: { schemes: ['myapp'], hosts: ['example.com'] },
  services: ['storage', 'network'],
  signing: {
    'android-tv': {
      keystore: 'release.jks',
      alias: 'upload',
      storePasswordEnv: 'STORE_PASSWORD',
      keyPasswordEnv: 'KEY_PASSWORD',
    },
    tizen: { profile: 'release' },
  },
  tizen: {
    packageId: 'Ab3dE5gH9k',
    access: ['*', 'https://*.example.com', 'http://192.0.2.1:8080'],
    privileges: ['http://developer.samsung.com/privilege/productinfo'],
    minVersion: '4.0',
    remoteKeys: ['ColorF0Red', 'ChannelUp', '0'],
  },
  webos: { vendor: 'Example Inc.', minVersion: '4' },
};

// assert.throws matches a pattern against "Error: message"; these patterns
// are anchored to the message itself.
const throwsMessage = (fn, pattern) =>
  assert.throws(fn, (error) => {
    assert.match(error.message, pattern);
    return true;
  });

test('a complete config is returned as written, with its source', () => {
  assert.deepEqual(validateConfig(good, 'solid-platform.config.json'), {
    ...good,
    desktop: { titleBar: undefined },
    video: { pictureInPicture: false, backgroundPlayback: false },
    source: 'solid-platform.config.json',
  });
});

test('the video settings are validated', () => {
  assert.deepEqual(
    validateConfig({
      ...good,
      video: { pictureInPicture: true, backgroundPlayback: true },
    }).video,
    { pictureInPicture: true, backgroundPlayback: true },
  );
  throwsMessage(
    () => validateConfig({ ...good, video: true }, 'app.json'),
    /^app\.json: video: expected \{ pictureInPicture, backgroundPlayback \}/,
  );
  throwsMessage(
    () => validateConfig({ ...good, video: { pip: true } }, 'app.json'),
    /^app\.json: video\.pip: unknown key/,
  );
  throwsMessage(
    () =>
      validateConfig(
        { ...good, video: { pictureInPicture: 'yes' } },
        'app.json',
      ),
    /^app\.json: video\.pictureInPicture: expected true or false/,
  );
  throwsMessage(
    () =>
      validateConfig(
        { ...good, video: { backgroundPlayback: 'yes' } },
        'app.json',
      ),
    /^app\.json: video\.backgroundPlayback: expected true or false/,
  );
});

test('the desktop title bar mode is validated', () => {
  for (const titleBar of ['native', 'custom', 'hidden'])
    assert.deepEqual(
      validateConfig({ ...good, desktop: { titleBar } }).desktop,
      { titleBar },
    );
  assert.throws(
    () => validateConfig({ ...good, desktop: 'custom' }),
    /desktop: expected \{ titleBar, window \}/,
  );
  assert.throws(
    () => validateConfig({ ...good, desktop: { titlebar: 'custom' } }),
    /desktop\.titlebar: unknown key \(known: titleBar, window\)/,
  );
  assert.throws(
    () => validateConfig({ ...good, desktop: { titleBar: 'frameless' } }),
    /desktop\.titleBar: expected one of native, custom, hidden/,
  );
});

test('the desktop window size is validated, in layout units', () => {
  const window = { width: 1000, height: 600, minWidth: 640, minHeight: 400 };
  assert.deepEqual(validateConfig({ ...good, desktop: { window } }).desktop, {
    titleBar: undefined,
    window,
  });
  // Any part alone: the runtime fills in 1280 x 720 and no minimum.
  for (const part of [{ width: 800 }, { minHeight: 300 }, {}])
    assert.deepEqual(
      validateConfig({ ...good, desktop: { window: part } }).desktop.window,
      part,
    );
  throwsMessage(
    () => validateConfig({ ...good, desktop: { window: [1000, 600] } }),
    /^config: desktop\.window: expected \{ width, height, minWidth, minHeight \}/,
  );
  throwsMessage(
    () => validateConfig({ ...good, desktop: { window: { w: 1000 } } }),
    /^config: desktop\.window\.w: unknown key \(known: width, height, minWidth, minHeight\)/,
  );
  for (const [key, value, range] of [
    ['width', 0, '1 to 65535'],
    ['height', '600', '1 to 65535'],
    ['width', 70000, '1 to 65535'],
    ['minWidth', -1, '0 to 65535'],
    ['minHeight', Number.NaN, '0 to 65535'],
  ])
    throwsMessage(
      () => validateConfig({ ...good, desktop: { window: { [key]: value } } }),
      new RegExp(
        `^config: desktop\\.window\\.${key}: expected a number from ${range}`,
      ),
    );
  // A minimum above the size, given or the default.
  for (const window of [{ width: 600, minWidth: 640 }, { minHeight: 800 }])
    throwsMessage(
      () => validateConfig({ ...good, desktop: { window } }),
      /^config: desktop\.window: the minimum is larger than the size/,
    );
});

test('optional sections get empty defaults', () => {
  const config = validateConfig({ name: 'my-app', targets: ['web'] });
  assert.deepEqual(config.deepLinks, { schemes: [], hosts: [] });
  assert.deepEqual(config.services, []);
  assert.deepEqual(config.signing, {});
  // No desktop section: the native title bar, the runtime's default.
  assert.deepEqual(config.desktop, { titleBar: undefined });
  // No `app` section: fonts by convention, no design size, the system theme.
  assert.deepEqual(config.app, {
    fonts: undefined,
    designSize: undefined,
    theme: undefined,
    overscan: undefined,
  });
  assert.equal(config.id, undefined);
  assert.equal(config.version, undefined);
  // The TV packages' defaults live in tv-package.mjs: the name, every origin,
  // the vendor the webOS packages have always named.
  assert.equal(config.displayName, undefined);
  // No minimum TV: the build's default floor (cli/vite-config.mjs).
  assert.deepEqual(config.tizen, {
    packageId: undefined,
    access: undefined,
    privileges: [],
    minVersion: undefined,
    remoteKeys: [],
  });
  assert.deepEqual(config.webos, { vendor: undefined, minVersion: undefined });
});

test('with webOS among the targets, the id follows LG rules', () => {
  const webos = { name: 'my-app', targets: ['web', 'webos'] };
  for (const id of [
    'com.Example.app',
    'com.example.my_app',
    'com.palm.thing',
  ]) {
    throwsMessage(
      () => validateConfig({ ...webos, id }, 'solid-platform.config.json'),
      /^solid-platform\.config\.json: id: (a webOS app id has only lowercase|webOS reserves)/,
    );
    // The shared reverse-DNS rule alone, for the other targets.
    assert.equal(
      validateConfig({ ...webos, targets: ['web', 'tizen'], id }).id,
      id,
    );
  }
  for (const id of ['com.lge', 'com.webos.app', 'com.palmdts.x'])
    throwsMessage(
      () => validateConfig({ ...webos, id }, 'app.json'),
      /^app\.json: id: webOS reserves ids under com\.palm/,
    );
  for (const id of [
    'com.example.my-app',
    'dev.solidapp.amyapp',
    'com.lgeapps.x',
  ])
    assert.equal(validateConfig({ ...webos, id }).id, id);
});

test('with Tizen among the targets, the version fits a widget version', () => {
  const tizen = { name: 'my-app', targets: ['web', 'tizen'] };
  for (const version of ['256.0.0', '0.256.0', '1.0.65536'])
    throwsMessage(
      () => validateConfig({ ...tizen, version }, 'app.json'),
      /^app\.json: version: a Tizen version is at most 255\.255\.65535$/,
    );
  for (const version of ['255.255.65535', '0.0.0', '1.2.3-beta.4'])
    assert.equal(validateConfig({ ...tizen, version }).version, version);
  // The other targets take any three numbers.
  assert.equal(
    validateConfig({ ...tizen, targets: ['web'], version: '256.0.70000' })
      .version,
    '256.0.70000',
  );
  assert.deepEqual(
    validateConfig({ ...tizen, tizen: { access: ['http://localhost:65535'] } })
      .tizen.access,
    ['http://localhost:65535'],
  );
});

test('each mistake is reported with the file and the key path', () => {
  const cases = [
    [null, /^app\.json: expected an object$/],
    [{ targets: ['web'] }, /^app\.json: name: required string$/],
    [{ name: 'My App', targets: ['web'] }, /^app\.json: name: Use a lowercase/],
    [{ name: 'my-app' }, /^app\.json: targets: required non-empty array/],
    [{ name: 'my-app', targets: 'web' }, /^app\.json: targets: required/],
    [{ name: 'my-app', targets: [] }, /^app\.json: targets: required/],
    [
      { name: 'my-app', targets: ['web', 'playstation'] },
      /^app\.json: targets\[1\]: unknown target "playstation" \(available: web, /,
    ],
    [
      { name: 'my-app', targets: ['web', 7] },
      /^app\.json: targets\[1\]: unknown target 7/,
    ],
    [
      { name: 'my-app', targets: ['web', 'web'] },
      /targets: lists a target twice/,
    ],
    [{ ...good, id: 'not an id' }, /^app\.json: id: expected a reverse-DNS/],
    [{ ...good, version: 2 }, /^app\.json: version: expected a version/],
    [{ ...good, version: 'two' }, /^app\.json: version: /],
    [{ ...good, icons: 4 }, /^app\.json: icons: expected a file path/],
    [
      { ...good, icons: { large: 1 } },
      /^app\.json: icons\.large: expected a string/,
    ],
    [{ ...good, deepLinks: [] }, /^app\.json: deepLinks: expected/],
    [
      { ...good, deepLinks: { schemes: 'myapp' } },
      /^app\.json: deepLinks\.schemes: expected an array of strings/,
    ],
    [
      { ...good, deepLinks: { schemes: ['myapp://'] } },
      /^app\.json: deepLinks\.schemes\[0\]: expected a custom URL scheme/,
    ],
    [
      { ...good, deepLinks: { hosts: [5] } },
      /^app\.json: deepLinks\.hosts\[0\]: /,
    ],
    [
      { ...good, deepLinks: { paths: [] } },
      /^app\.json: deepLinks\.paths: unknown key/,
    ],
    [{ ...good, services: {} }, /^app\.json: services: expected an array/],
    [{ ...good, services: ['ok', ''] }, /^app\.json: services\[1\]: /],
    [{ ...good, signing: [] }, /^app\.json: signing: expected an object/],
    [
      { ...good, signing: { xbox: {} } },
      /^app\.json: signing\.xbox: unknown target/,
    ],
    [
      { ...good, signing: { android: 'yes' } },
      /^app\.json: signing\.android: expected an object/,
    ],
    [
      { ...good, signing: { android: { alias: 3 } } },
      /^app\.json: signing\.android\.alias: expected a string/,
    ],
    [
      { ...good, signing: { android: { storePassword: 'hunter2' } } },
      /^app\.json: signing\.android\.storePassword: do not store credentials/,
    ],
    [{ ...good, colour: 'red' }, /^app\.json: colour: unknown key/],
    [
      { ...good, app: [] },
      /^app\.json: app: expected \{ fonts, designSize, theme \}$/,
    ],
    [{ ...good, app: { font: [] } }, /^app\.json: app\.font: unknown key/],
    [
      { ...good, app: { fonts: [{ atlas: 'Lato.msdf' }] } },
      /^app\.json: app\.fonts\[0\]\.family: required string$/,
    ],
    [
      { ...good, app: { fonts: [{ family: 'Lato' }] } },
      /^app\.json: app\.fonts\[0\]: needs an atlas/,
    ],
    [
      { ...good, app: { fonts: [{ family: 'Lato', atlas: '../Lato.msdf' }] } },
      /^app\.json: app\.fonts\[0\]\.atlas: expected a file name without a directory$/,
    ],
    [
      { ...good, app: { designSize: { width: 1920 } } },
      /^app\.json: app\.designSize: expected \{ width, height \}/,
    ],
    [
      { ...good, app: { designSize: { width: 0, height: 1080 } } },
      /^app\.json: app\.designSize: expected \{ width, height \}/,
    ],
    [
      { ...good, app: { theme: 'blue' } },
      /^app\.json: app\.theme: expected one of system, light, dark$/,
    ],
    ...[0.5, -0.1, 'none', { top: 54, bottom: 54 }].map((overscan) => [
      { ...good, app: { overscan } },
      /^app\.json: app\.overscan: expected 'auto', a fraction from 0 to 0\.5/,
    ]),
    [
      { ...good, displayName: ' ' },
      /^app\.json: displayName: expected a non-empty string$/,
    ],
    [
      { ...good, displayName: 4 },
      /^app\.json: displayName: expected a non-empty string$/,
    ],
    [
      { ...good, tizen: [] },
      /^app\.json: tizen: expected \{ packageId, access, privileges, minVersion, remoteKeys \}$/,
    ],
    [
      { ...good, tizen: { packageId: 'abc' } },
      /^app\.json: tizen\.packageId: expected 10 letters and digits$/,
    ],
    [
      { ...good, tizen: { packageId: 'Ab3dE5gH9-' } },
      /^app\.json: tizen\.packageId: /,
    ],
    [
      { ...good, tizen: { profile: 'release' } },
      /^app\.json: tizen\.profile: unknown key \(known: packageId, access, privileges, minVersion, remoteKeys\)$/,
    ],
    [
      { ...good, tizen: { access: '*' } },
      /^app\.json: tizen\.access: expected an array of strings$/,
    ],
    [
      { ...good, tizen: { access: [] } },
      /^app\.json: tizen\.access: expected at least one origin$/,
    ],
    [
      { ...good, tizen: { access: ['*', 'example.com'] } },
      /^app\.json: tizen\.access\[1\]: expected "\*" or an origin/,
    ],
    [
      { ...good, tizen: { access: ['https://example.com/path'] } },
      /^app\.json: tizen\.access\[0\]: /,
    ],
    [
      { ...good, tizen: { privileges: ['internet'] } },
      /^app\.json: tizen\.privileges\[0\]: expected a privilege URI/,
    ],
    // A minimum TV is a version of the engine table, as a string.
    [
      { ...good, tizen: { minVersion: '2.4' } },
      /^app\.json: tizen\.minVersion: expected one of "3\.0", "4\.0", "5\.0", "5\.5", "6\.0", "6\.5"$/,
    ],
    [{ ...good, tizen: { minVersion: 4 } }, /^app\.json: tizen\.minVersion: /],
    // The media keys are always registered; Back, the arrows and Enter need
    // no registration; Volume and Exit stay the TV's.
    [
      { ...good, tizen: { remoteKeys: 'ColorF0Red' } },
      /^app\.json: tizen\.remoteKeys: expected an array of strings$/,
    ],
    ...['MediaPlay', 'VolumeUp', 'Exit', 'Back', 'red'].map((key) => [
      { ...good, tizen: { remoteKeys: ['ColorF1Green', key] } },
      /^app\.json: tizen\.remoteKeys\[1\]: expected one of "ColorF0Red", .*"9" \(the media keys are always registered\)$/,
    ]),
    [
      { ...good, webos: { minVersion: '2' } },
      /^app\.json: webos\.minVersion: expected one of "3", "4", "5", "6", "22"$/,
    ],
    [{ ...good, webos: { minVersion: 22 } }, /^app\.json: webos\.minVersion: /],
    [
      { ...good, webos: 'LG' },
      /^app\.json: webos: expected \{ vendor, minVersion \}$/,
    ],
    [
      { ...good, webos: { vendor: '' } },
      /^app\.json: webos\.vendor: expected a non-empty string$/,
    ],
    [
      { ...good, webos: { title: 'x' } },
      /^app\.json: webos\.title: unknown key \(known: vendor, minVersion\)$/,
    ],
    // A control character or an XML noncharacter breaks config.xml.
    ...['A\u0001B', 'Two\nlines', 'Tab\tbed', 'x\uFFFE'].map((name) => [
      { ...good, displayName: name },
      /^app\.json: displayName: expected text without control characters$/,
    ]),
    [
      { ...good, webos: { vendor: 'Example\u0000Inc.' } },
      /^app\.json: webos\.vendor: expected text without control characters$/,
    ],
    [
      { ...good, tizen: { access: ['https://example.com:65536'] } },
      /^app\.json: tizen\.access\[0\]: /,
    ],
    // ares-package rejects a leading zero.
    [{ ...good, version: '01.2.3' }, /^app\.json: version: expected a version/],
    [{ ...good, version: '1.2.03-rc.1' }, /^app\.json: version: /],
  ];
  for (const [raw, expected] of cases)
    throwsMessage(() => validateConfig(raw, 'app.json'), expected);
});

test('a rejected credential is not repeated in the error', () => {
  assert.throws(
    () =>
      validateConfig({
        ...good,
        signing: { android: { password: 'SENTINEL-CONFIG-PASSWORD' } },
      }),
    (error) => !error.message.includes('SENTINEL-CONFIG-PASSWORD'),
  );
});

test('json, mjs and js config files load, in that order of preference', (t) => {
  const json = scratch(t, {
    'solid-platform.config.json': JSON.stringify(good),
  });
  assert.equal(loadConfig(json).name, 'my-app');
  assert.equal(loadConfig(json).source, 'solid-platform.config.json');
  assert.deepEqual(project(json), loadConfig(json));

  const mjs = scratch(t, {
    'solid-platform.config.mjs': `export default { name: 'from-mjs', targets: ['web'] };\n`,
    'solid-platform.config.json': JSON.stringify(good),
  });
  assert.equal(loadConfig(mjs).name, 'from-mjs');
  assert.equal(loadConfig(mjs).source, 'solid-platform.config.mjs');

  const js = scratch(t, {
    'package.json': '{"type":"module"}',
    'solid-platform.config.js': `const targets = ['web', 'desktop'];\nexport default { name: 'from-js', targets };\n`,
  });
  assert.deepEqual(loadConfig(js).targets, ['web', 'desktop']);
});

test('an app from before the config file still loads from solid-platform.json', (t) => {
  const root = scratch(t, {
    'solid-platform.json': '{"name":"old-app","targets":["web","tizen"]}',
  });
  const config = project(root);
  assert.equal(config.name, 'old-app');
  assert.deepEqual(config.targets, ['web', 'tizen']);
  assert.equal(config.id, undefined);
  assert.equal(config.source, 'solid-platform.json');
});

test('loading reports a missing, unreadable or invalid file by name', (t) => {
  throwsMessage(
    () => loadConfig(scratch(t)),
    /^No solid-platform\.config\.json in /,
  );
  throwsMessage(
    () => loadConfig(scratch(t, { 'solid-platform.config.json': '{oops' })),
    /^solid-platform\.config\.json: /,
  );
  throwsMessage(
    () =>
      loadConfig(
        scratch(t, {
          'solid-platform.config.mjs': `export default { name: 'x', targets: ['nope'] };\n`,
        }),
      ),
    /^solid-platform\.config\.mjs: targets\[0\]: unknown target "nope"/,
  );
  throwsMessage(
    () =>
      loadConfig(
        scratch(t, {
          'solid-platform.config.mjs': `await 1;\nexport default {};\n`,
        }),
      ),
    /^solid-platform\.config\.mjs: /,
  );
});
