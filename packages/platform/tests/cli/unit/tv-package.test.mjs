import test from 'node:test';
import assert from 'node:assert/strict';
import { validateConfig } from '../../../cli/config.mjs';
import {
  packageTV,
  tizenConfigXml,
  tizenEngines,
  tizenIds,
  tizenProfile,
  tizenRequiredVersion,
  webosAppInfo,
} from '../../../cli/tv-package.mjs';
import {
  defaultFloor,
  engines,
  legacyFloor,
} from '../../../cli/vite-config.mjs';
import { checkTizenConfig, checkWebosAppInfo } from '../tv-manifest-check.mjs';
import { aresBin, aresInstalled, config, machine } from './helpers.mjs';

const livingRoom = { id: 'com.example.living_room', name: 'living-room' };
const attribute = (xml, element, name) =>
  new RegExp(`<${element}\\b[^>]*\\s${name}="([^"]*)"`).exec(xml)?.[1];
const all = (xml, element, name) =>
  [
    ...xml.matchAll(new RegExp(`<${element}\\b[^>]*\\s${name}="([^"]*)"`, 'g')),
  ].map((m) => m[1]);

test('the Tizen ids follow Tizen grammar and come from the app id', () => {
  const xml = tizenConfigXml(livingRoom, defaultFloor);
  const id = attribute(xml, 'tizen:application', 'id');
  const packageId = attribute(xml, 'tizen:application', 'package');
  assert.match(id, /^[0-9a-zA-Z]{10}\.[0-9a-zA-Z]{1,52}$/);
  assert.equal(id, packageId + '.livingroom');
  // The widget id is the app's own, not a domain the framework invented.
  assert.equal(
    attribute(xml, 'widget', 'id'),
    'http://com.example.living_room/',
  );
  // A rename keeps the package; only the application id's name part moves.
  const renamed = tizenIds({ ...livingRoom, name: 'den' });
  assert.equal(renamed.packageId, packageId);
  assert.equal(renamed.applicationId, packageId + '.den');
  // Another app id is another package.
  assert.notEqual(
    tizenIds({ ...livingRoom, id: 'com.example.other' }).packageId,
    packageId,
  );
  // The explicit package id wins.
  const shipped = tizenIds({
    ...livingRoom,
    tizen: { packageId: 'Ab3dE5gH9k' },
  });
  assert.deepEqual(
    [shipped.packageId, shipped.applicationId],
    ['Ab3dE5gH9k', 'Ab3dE5gH9k.livingroom'],
  );
  // Without a config id: the id init writes, so an old app gets a stable one too.
  assert.equal(
    tizenIds({ name: 'living-room' }).packageId,
    tizenIds({ name: 'living-room', id: 'dev.solidapp.alivingroom' }).packageId,
  );
});

test('a Tizen app may reach the network: the internet privilege and an access origin', () => {
  const xml = tizenConfigXml(livingRoom, defaultFloor);
  assert.deepEqual(all(xml, 'tizen:privilege', 'name'), [
    'http://tizen.org/privilege/internet',
    'http://tizen.org/privilege/tv.inputdevice',
  ]);
  assert.match(xml, /<access origin="\*" subdomains="true"\/>/);
  assert.equal(all(xml, 'access', 'origin').length, 1);
  assert.deepEqual(checkTizenConfig(xml), []);

  const configured = tizenConfigXml(
    {
      ...livingRoom,
      tizen: {
        access: ['https://api.example.com', 'https://*.cdn.example.com'],
        privileges: [
          'http://developer.samsung.com/privilege/productinfo',
          'http://tizen.org/privilege/internet',
          'http://developer.samsung.com/privilege/productinfo',
        ],
      },
    },
    defaultFloor,
  );
  // The configured origins replace the default; `*.` means the subdomains too.
  assert.deepEqual(all(configured, 'access', 'origin'), [
    'https://api.example.com',
    'https://cdn.example.com',
  ]);
  assert.deepEqual(all(configured, 'access', 'subdomains'), ['false', 'true']);
  // Each privilege once, after the two every app has.
  assert.deepEqual(all(configured, 'tizen:privilege', 'name'), [
    'http://tizen.org/privilege/internet',
    'http://tizen.org/privilege/tv.inputdevice',
    'http://developer.samsung.com/privilege/productinfo',
  ]);
  assert.deepEqual(checkTizenConfig(configured), []);
});

test('required_version is the oldest Tizen that parses the build', () => {
  const required = (floor) =>
    attribute(
      tizenConfigXml(livingRoom, floor),
      'tizen:application',
      'required_version',
    );
  assert.equal(required(defaultFloor), '6.5');
  // Chrome 38 syntax: every Chromium-based Tizen; the WebKit 2.x TVs are out.
  assert.equal(required(legacyFloor), '3.0');
  // The table, oldest first, ends at the modern floor.
  assert.deepEqual(
    tizenEngines.map(([, chromium]) => chromium),
    [...tizenEngines.map(([, chromium]) => chromium)].sort((a, b) => a - b),
  );
  assert.equal(tizenRequiredVersion(70), '6.0');
  assert.throws(
    () => tizenRequiredVersion(200),
    /No Tizen TV in the table runs Chromium 200/,
  );
});

test('the manifests take the version from the config, else the old constant', () => {
  const version = (c) => attribute(tizenConfigXml(c, 85), 'widget', 'version');
  assert.equal(version(livingRoom), '0.2.0');
  assert.equal(version({ ...livingRoom, version: '3.1.4-beta.2' }), '3.1.4');
  assert.equal(
    webosAppInfo({ ...livingRoom, version: '3.1.4-beta.2' }).version,
    '3.1.4',
  );
});

test('the display name is escaped in config.xml and is the webOS title', () => {
  const displayName = `Tom & Jerry's <"TV">`;
  const xml = tizenConfigXml({ ...livingRoom, displayName }, 85);
  assert.match(
    xml,
    /<name>Tom &amp; Jerry&apos;s &lt;&quot;TV&quot;&gt;<\/name>/,
  );
  assert.deepEqual(checkTizenConfig(xml), []);
  assert.equal(webosAppInfo({ ...livingRoom, displayName }).title, displayName);
  // Without one, the name.
  assert.match(tizenConfigXml(livingRoom, 85), /<name>living-room<\/name>/);
  assert.equal(webosAppInfo(livingRoom).title, 'living-room');
});

test('every display name the config accepts makes a well-formed config.xml', () => {
  const app = {
    id: 'com.example.livingroom',
    name: 'living-room',
    targets: ['tizen', 'webos'],
  };
  for (const displayName of [
    'Living Room 📺',
    ']]> & <!-- -->',
    `<?xml ?>'"`,
    'Ünïcødé – 日本語',
  ]) {
    const config = validateConfig({ ...app, displayName });
    assert.deepEqual(checkTizenConfig(tizenConfigXml(config, 85)), []);
    assert.equal(webosAppInfo(config).title, displayName);
  }
  // What the config refuses, the validator would have caught in the XML.
  const xml = tizenConfigXml({ ...livingRoom, displayName: 'A\u0001B' }, 85);
  assert.match(checkTizenConfig(xml).join(), /U\+0001, which XML forbids/);
  assert.throws(() => validateConfig({ ...app, displayName: 'A\u0001B' }));
});

test('required_version follows every floor the build can have', () => {
  const required = (floor) =>
    attribute(
      tizenConfigXml(livingRoom, floor),
      'tizen:application',
      'required_version',
    );
  assert.equal(required(56), '4.0');
  assert.equal(required(defaultFloor), '6.5');
  assert.equal(required(legacyFloor), '3.0');
  // Each tizen.minVersion builds for its engine, which requires it again.
  for (const [version, chromium] of engines.tizen)
    assert.equal(required(chromium), version);
  // A webOS floor (webOS 4: Chromium 53) needs the Tizen whose engine has it.
  assert.equal(required(53), '4.0');
});

test('appinfo.json hands Back to the app and carries the vendor', () => {
  const app = { id: 'com.example.livingroom', name: 'living-room' };
  const info = webosAppInfo({
    ...app,
    displayName: 'Living Room',
    webos: { vendor: 'Example Inc.' },
  });
  assert.equal(info.disableBackHistoryAPI, true);
  assert.equal(info.resolution, '1920x1080');
  assert.equal(info.title, 'Living Room');
  assert.equal(info.vendor, 'Example Inc.');
  assert.equal(info.id, 'com.example.livingroom');
  assert.deepEqual(checkWebosAppInfo(info), []);
  assert.equal(webosAppInfo(app).vendor, 'Application developer');
  // Without a config id: the id webOS builds have always had.
  assert.equal(
    webosAppInfo({ name: 'living-room' }).id,
    'dev.solidapp.living-room',
  );
});

test('the validator catches what the old manifests got wrong', () => {
  const good = tizenConfigXml(livingRoom, 85);
  const broken = (from, to) => checkTizenConfig(good.replace(from, to));
  assert.match(
    broken(
      /<tizen:privilege name="http:\/\/tizen.org\/privilege\/internet"\/>/,
      '',
    ).join(),
    /no http:\/\/tizen\.org\/privilege\/internet privilege/,
  );
  assert.match(broken(/<access [^>]*\/>/, '').join(), /no <access> origin/);
  assert.match(
    broken(/required_version="6\.5"/, 'required_version="2.3"').join(),
    /WebKit/,
  );
  assert.match(
    broken(/\.livingroom"/, '.living-room"').join(),
    /application id/,
  );
  assert.match(
    broken(/<name>living-room/, '<name>A & B').join(),
    /unescaped "&"/,
  );
  assert.match(
    broken(/<name>living-room/, '<name><b>').join(),
    /<\/name> closes <b>/,
  );
  assert.match(
    broken(/<content src/, '<content a="<" src').join(),
    /not well formed/,
  );
  assert.match(
    checkWebosAppInfo({
      ...webosAppInfo(livingRoom),
      disableBackHistoryAPI: false,
    }).join(),
    /disableBackHistoryAPI/,
  );
  for (const id of [
    'com.Example.app',
    'com.example.my_app',
    'com.palm.thing',
    'com.lge',
  ])
    assert.match(
      checkWebosAppInfo({ ...webosAppInfo(livingRoom), id }).join(),
      /^id /,
    );
  assert.match(checkWebosAppInfo({ type: 'web' }).join(), /title is required/);
  // ares-package refuses a leading zero.
  assert.match(
    checkWebosAppInfo({
      ...webosAppInfo(livingRoom),
      version: '01.2.3',
    }).join(),
    /version 01\.2\.3 is not x\.y\.z without leading zeros/,
  );
});

test('an empty profile setting is unset, in doctor and in packaging alike', () => {
  const ctx = (signing, env = {}) =>
    machine({ config: config({ signing }), env }).ctx();
  assert.equal(tizenProfile(ctx({})), undefined);
  assert.equal(tizenProfile(ctx({ tizen: { profile: '' } })), undefined);
  assert.equal(
    tizenProfile(
      ctx({ tizen: { profile: '' } }, { TIZEN_SECURITY_PROFILE: 'env' }),
    ),
    'env',
  );
  assert.equal(
    tizenProfile(
      ctx({ tizen: { profile: 'release' } }, { TIZEN_SECURITY_PROFILE: 'env' }),
    ),
    'release',
  );
  assert.equal(
    tizenProfile(ctx({}, { TIZEN_SECURITY_PROFILE: '' })),
    undefined,
  );
});

// packageTV through the CLI context: what it writes and which tools it runs.
function packaging(options = {}) {
  const written = new Map();
  const m = machine({
    exec: () => ({ status: 0 }),
    writeFile: (file, data) => written.set(file, String(data)),
    ...options,
  });
  return { m, written };
}

test('package tizen writes config.xml and signs only with a profile', () => {
  const { m, written } = packaging();
  packageTV(m.ctx(), 'tizen');
  const xml = written.get('/app/targets/tizen/dist/config.xml');
  assert.deepEqual(checkTizenConfig(xml), []);
  assert.deepEqual(m.calls, []);
  assert.match(m.out[0], /unsigned app to targets\/tizen\/dist/);
  assert.equal(
    m.out[1],
    'config.xml requires Tizen 6.5 or later: the bundle needs Chromium 85.',
  );

  const signed = packaging({
    config: config({ signing: { tizen: { profile: 'release' } } }),
    tools: ['corepack', 'tizen'],
  });
  packageTV(signed.m.ctx(), 'tizen', { legacy: true });
  assert.match(
    signed.written.get('/app/targets/tizen/dist-legacy/config.xml'),
    /required_version="3\.0"/,
  );
  assert.deepEqual(signed.m.calls, [
    [
      '/usr/bin/tizen',
      'package',
      '-t',
      'wgt',
      '-s',
      'release',
      '--',
      '/app/targets/tizen/dist-legacy',
    ],
  ]);
  assert.match(signed.m.out[0], /signed \.wgt in targets\/tizen\/dist-legacy/);
  assert.match(signed.m.out[1], /Tizen 3\.0 .*Chromium 38/);
});

test('the package takes the floor of the build it packs: minVersion, --backend, --legacy', () => {
  const tizen = packaging({ config: config({ tizen: { minVersion: '4.0' } }) });
  packageTV(tizen.m.ctx(), 'tizen');
  assert.match(
    tizen.written.get('/app/targets/tizen/dist/config.xml'),
    /required_version="4\.0"/,
  );
  assert.equal(
    tizen.m.out[1],
    'config.xml requires Tizen 4.0 or later: the bundle needs Chromium 56.',
  );
  // The backend does not move the build or its floor; --legacy does both.
  packageTV(tizen.m.ctx(), 'tizen', { backend: 'canvas' });
  assert.match(
    tizen.written.get('/app/targets/tizen/dist/config.xml'),
    /required_version="4\.0"/,
  );
  packageTV(tizen.m.ctx(), 'tizen', { legacy: true });
  assert.match(
    tizen.written.get('/app/targets/tizen/dist-legacy/config.xml'),
    /required_version="3\.0"/,
  );
  const webos = packaging({
    config: config({ webos: { minVersion: '3' } }),
    texts: aresInstalled,
  });
  packageTV(webos.m.ctx(), 'webos');
  assert.match(webos.m.out[0], /dist-package\. The bundle needs Chromium 38 /);
});

test('package webos writes appinfo.json and runs ares-package without minifying', () => {
  const { m, written } = packaging({ texts: aresInstalled });
  packageTV(m.ctx(), 'webos');
  const info = JSON.parse(written.get('/app/targets/webos/dist/appinfo.json'));
  assert.deepEqual(checkWebosAppInfo(info), []);
  assert.equal(info.id, 'com.example.demo');
  // This Node runs the script of LG's CLI in targets/webos: no wrapper, on
  // any system.
  assert.equal(m.calls.length, 1);
  assert.deepEqual(m.calls[0], [
    process.execPath,
    aresBin('ares-package'),
    '--no-minify',
    '/app/targets/webos/dist',
    '--outdir',
    '/app/targets/webos/dist-package',
  ]);
  assert.match(
    m.out[0],
    /^Packaged targets\/webos\/dist-package\. The bundle needs Chromium 85/,
  );
});

test('a failing vendor tool is one line that names it', () => {
  const failing = packaging({
    texts: aresInstalled,
    exec: () => ({ status: 3 }),
  });
  assert.throws(
    () => packageTV(failing.m.ctx(), 'webos', { legacy: true }),
    /^Error: ares-package failed with exit code 3$/,
  );
  const signing = config({ signing: { tizen: { profile: 'release' } } });
  const unstartable = packaging({
    config: signing,
    tools: ['corepack', 'tizen'],
    exec: () => ({ status: null, stderr: 'spawnSync /usr/bin/tizen EACCES' }),
  });
  assert.throws(
    () => packageTV(unstartable.m.ctx(), 'tizen'),
    (error) => {
      assert.equal(
        error.message,
        'tizen package could not start (spawnSync /usr/bin/tizen EACCES). Run `solid-platform doctor tizen`.',
      );
      assert.doesNotMatch(error.message, /release/);
      return true;
    },
  );
  // Ended by a signal: said so, not "could not start".
  const killed = packaging({
    config: signing,
    tools: ['corepack', 'tizen'],
    exec: () => ({ status: null, signal: 'SIGKILL' }),
  });
  assert.throws(
    () => packageTV(killed.m.ctx(), 'tizen'),
    /^Error: tizen package was stopped \(SIGKILL\)\.$/,
  );
  // Not installed: where to get it, before anything runs.
  const absent = packaging({ config: signing });
  assert.throws(
    () => packageTV(absent.m.ctx(), 'tizen'),
    /^Error: Tizen Studio's tizen was not found\. .*TIZEN_STUDIO_HOME/,
  );
  assert.deepEqual(absent.m.calls, []);
});
