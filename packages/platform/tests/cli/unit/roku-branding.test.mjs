// rokuConfig in an app's targets/roku: the manifest's version, icons and
// splash come from the app config unless roku-config.ts passes them.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { rokuConfig } from '../../../hosts/roku/preset.mjs';
import { scratch } from './helpers.mjs';

const packages = fileURLToPath(new URL('../../../../', import.meta.url));

/** The header of a PNG of this size: all rokuConfig reads of it. */
function png(width, height) {
  const data = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(data);
  data.writeUInt32BE(13, 8);
  data.write('IHDR', 12, 'latin1');
  data.writeUInt32BE(width, 16);
  data.writeUInt32BE(height, 20);
  return data;
}

/**
 * An app whose config is `config`, with its Roku project at targets/roku
 * resolving the workspace's packages. Returns the project directory.
 */
function app(t, config, files = {}) {
  const root = scratch(t, {
    'solid-platform.config.json': JSON.stringify({
      name: 'demo-app',
      targets: ['web', 'roku'],
      ...config,
    }),
    'targets/roku/package.json': '{ "name": "host-roku" }\n',
    'targets/roku/work/main.ts': 'export {};\n',
    ...files,
  });
  const modules = path.join(
    root,
    'targets/roku/node_modules/@solid-multiplatform',
  );
  mkdirSync(modules, { recursive: true });
  for (const name of ['platform', 'renderer'])
    symlinkSync(path.join(packages, name), path.join(modules, name), 'dir');
  return path.join(root, 'targets/roku');
}

/** rokuConfig run from `dir`, as the SDK build runs it; console.warn captured. */
function configure(t, dir, options = {}) {
  const warnings = [];
  t.mock.method(console, 'warn', (line) => warnings.push(String(line)));
  const before = process.cwd();
  process.chdir(dir);
  try {
    const config = rokuConfig({
      title: 'Demo',
      entry: 'work/main.ts',
      ...options,
    });
    return {
      entries: config.app.manifestEntries,
      staticDir: config.app.staticAssetsDir,
      warnings,
    };
  } finally {
    process.chdir(before);
  }
}

test('the app config gives the manifest its version, icons and splash', (t) => {
  const roku = app(
    t,
    {
      version: '2.3.4',
      icons: {
        'roku-fhd': 'art/fhd.png',
        '290x218': 'art/hd.png',
        android: 'art/phone.png',
      },
      splash: 'art/splash.png',
    },
    {
      'art/fhd.png': png(540, 405),
      'art/hd.png': png(290, 218),
      'art/phone.png': png(512, 512),
      'art/splash.png': png(1920, 1080),
    },
  );
  const { entries, staticDir, warnings } = configure(t, roku);
  assert.equal(entries.major_version, 2);
  assert.equal(entries.minor_version, 3);
  assert.equal(entries.build_version, 4);
  assert.equal(entries.mm_icon_focus_fhd, 'pkg:/images/mm_icon_focus_fhd.png');
  assert.equal(entries.mm_icon_focus_hd, 'pkg:/images/mm_icon_focus_hd.png');
  assert.equal(entries.splash_screen_fhd, 'pkg:/images/splash_screen_fhd.png');
  // One generic splash fits one size; the others keep the firmware's.
  assert.equal(entries.splash_screen_hd, undefined);
  assert.equal(entries.splash_screen_sd, undefined);
  assert.deepEqual(
    readFileSync(path.join(staticDir, 'images/mm_icon_focus_hd.png')),
    png(290, 218),
  );
  assert.deepEqual(warnings, []);
});

test('a generic phone icon of another size is left out with one warning', (t) => {
  const roku = app(
    t,
    { version: '1.0.0', icons: 'art/icon.png' },
    { 'art/icon.png': png(512, 512) },
  );
  const { entries, warnings } = configure(t, roku);
  assert.equal(entries.mm_icon_focus_fhd, undefined);
  assert.equal(entries.mm_icon_focus_hd, undefined);
  assert.equal(warnings.length, 1);
  assert.match(
    warnings[0],
    /^solid-platform\.config\.json: icons: left out of the Roku channel: art\/icon\.png \(512x512\)\. Roku takes PNG files of 540x405 \(roku-fhd\), 290x218 \(roku-hd\)\.$/,
  );
});

test('a phone icon beside Roku icons is left out without a warning', (t) => {
  // The documented config: a phone `default` and both Roku sizes named.
  const roku = app(
    t,
    {
      icons: {
        default: 'art/icon.png',
        'roku-fhd': 'art/fhd.png',
        'roku-hd': 'art/hd.png',
      },
    },
    {
      'art/icon.png': png(1024, 1024),
      'art/fhd.png': png(540, 405),
      'art/hd.png': png(290, 218),
    },
  );
  const { entries, warnings } = configure(t, roku);
  assert.equal(entries.mm_icon_focus_fhd, 'pkg:/images/mm_icon_focus_fhd.png');
  assert.equal(entries.mm_icon_focus_hd, 'pkg:/images/mm_icon_focus_hd.png');
  assert.deepEqual(warnings, []);
});

test('the app config is not read for sizes roku-config.ts gives', (t) => {
  // The phone icon is missing: roku-config.ts names both icon sizes, so it
  // is neither read nor warned about.
  const roku = app(
    t,
    { icons: 'art/missing.png' },
    {
      'targets/roku/own-fhd.png': png(540, 405),
      'targets/roku/own-hd.png': png(290, 218),
    },
  );
  const { entries, warnings } = configure(t, roku, {
    icons: { fhd: 'own-fhd.png', hd: 'own-hd.png' },
  });
  assert.equal(entries.mm_icon_focus_fhd, 'pkg:/images/mm_icon_focus_fhd.png');
  assert.equal(entries.mm_icon_focus_hd, 'pkg:/images/mm_icon_focus_hd.png');
  assert.deepEqual(warnings, []);
});

test('a generic file of a Roku size is used for that size', (t) => {
  const roku = app(
    t,
    { icons: { default: 'art/icon.png' } },
    { 'art/icon.png': png(540, 405) },
  );
  const { entries, warnings } = configure(t, roku);
  assert.equal(entries.mm_icon_focus_fhd, 'pkg:/images/mm_icon_focus_fhd.png');
  assert.equal(entries.mm_icon_focus_hd, undefined);
  assert.deepEqual(warnings, []);
});

test('a file named for Roku must have its size', (t) => {
  const roku = app(
    t,
    { icons: { 'roku-hd': 'art/hd.png' } },
    { 'art/hd.png': png(300, 200) },
  );
  assert.throws(
    () => configure(t, roku),
    /^Error: mm_icon_focus_hd: .*art\/hd\.png is 300x200, and must be 290x218\.$/,
  );
});

test('a prerelease suffix is dropped from the version', (t) => {
  const roku = app(t, { version: '2.3.4-beta.1' });
  const { entries } = configure(t, roku);
  assert.deepEqual(
    [entries.major_version, entries.minor_version, entries.build_version],
    [2, 3, 4],
  );
});

test('what roku-config.ts passes wins, size by size', (t) => {
  const roku = app(
    t,
    {
      version: '2.3.4',
      icons: { 'roku-fhd': 'art/fhd.png', 'roku-hd': 'art/hd.png' },
    },
    {
      'art/fhd.png': png(540, 405),
      'art/hd.png': png(290, 218),
      'targets/roku/own-fhd.png': png(540, 405),
    },
  );
  const { entries, staticDir } = configure(t, roku, {
    version: '9.8.7',
    icons: { fhd: 'own-fhd.png' },
  });
  assert.deepEqual(
    [entries.major_version, entries.minor_version, entries.build_version],
    [9, 8, 7],
  );
  assert.equal(entries.mm_icon_focus_hd, 'pkg:/images/mm_icon_focus_hd.png');
  assert.deepEqual(
    readFileSync(path.join(staticDir, 'images/mm_icon_focus_fhd.png')),
    readFileSync(path.join(roku, 'own-fhd.png')),
  );
});

test('a Roku project outside an app keeps the defaults', (t) => {
  const roku = app(t, { version: '2.3.4' });
  // Not targets/roku: the config beside it is not this project's.
  const standalone = path.join(path.dirname(path.dirname(roku)), 'standalone');
  mkdirSync(path.join(standalone, 'work'), { recursive: true });
  writeFileSync(path.join(standalone, 'package.json'), '{}\n');
  writeFileSync(path.join(standalone, 'work/main.ts'), 'export {};\n');
  symlinkSync(
    path.join(roku, 'node_modules'),
    path.join(standalone, 'node_modules'),
    'dir',
  );
  const { entries } = configure(t, standalone);
  assert.deepEqual(
    [entries.major_version, entries.minor_version, entries.build_version],
    [1, 0, 1],
  );
  assert.equal(entries.mm_icon_focus_fhd, undefined);
});
