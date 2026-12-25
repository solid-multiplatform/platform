// The raster icons a build stages (cli/icons.mjs): where each target keeps
// them, the base URL its scene is told, and that the app's own set is merged
// with the framework's rather than replacing it.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { appSettings } from '../../../cli/app-entry.mjs';
import { build } from '../../../cli/build.mjs';
import { framework } from '../../../cli/files.mjs';
import { iconPlace, stageIcons } from '../../../cli/icons.mjs';
import { allTargets, scratch } from './helpers.mjs';

const frameworkIcons = readdirSync(path.join(framework, 'assets/icons/png'))
  .filter((name) => name.endsWith('.png'))
  .sort();

const project = (targets) =>
  JSON.stringify({ id: 'com.example.demo', name: 'demo', targets });

test('the framework ships its five icons as PNG, with their sources', () => {
  assert.deepEqual(frameworkIcons, [
    'check.png',
    'chevron-down.png',
    'chevron-left.png',
    'chevron-right.png',
    'close.png',
  ]);
  for (const name of frameworkIcons) {
    const png = readFileSync(path.join(framework, 'assets/icons/png', name));
    // A PNG, 96 by 96.
    assert.equal(png.subarray(1, 4).toString(), 'PNG');
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [96, 96]);
    assert.ok(
      existsSync(
        path.join(framework, 'assets/icons', name.replace('.png', '.svg')),
      ),
      name + ' has no SVG source',
    );
  }
  // The package publishes them: the CLI of an installed package stages them.
  const files = JSON.parse(
    readFileSync(path.join(framework, 'package.json'), 'utf8'),
  ).files;
  assert.ok(files.includes('assets'));
});

// Beside the fonts on every target: a browser's `public`, the directory the
// desktop build copies beside the script, the Roku package's root, and the
// NativeScript bundle's app folder.
const places = {
  web: ['public/icons', './icons'],
  tizen: ['public/icons', './icons'],
  webos: ['public/icons', './icons'],
  vizio: ['public/icons', './icons'],
  ps4: ['public/icons', './icons'],
  desktop: ['work/icons', './icons'],
  roku: ['work/assets/icons', 'pkg:/icons'],
  android: ['work/icons', 'file:///app/icons'],
  'android-tv': ['work/icons', 'file:///app/icons'],
  ios: ['work/icons', 'file:///app/icons'],
  'apple-tv': ['work/icons', 'file:///app/icons'],
};

test('every target has a place for the icons', () => {
  assert.deepEqual(Object.keys(places).sort(), [...allTargets].sort());
  for (const target of allTargets) {
    const [dir, base] = places[target];
    assert.deepEqual(iconPlace(target), { dir, base }, target);
  }
});

for (const target of allTargets) {
  test(`${target}: the framework's icons are staged, and the app's own with them`, (t) => {
    const root = scratch(t, {
      'solid-platform.config.json': project([target]),
      // One icon of the app's own, one that replaces a framework icon, and
      // a file that is not an icon.
      'assets/icons/png/library.png': 'the app library icon',
      'assets/icons/png/close.png': 'the app close icon',
      'assets/icons/png/notes.txt': 'not an icon',
      'assets/icons/library.svg': '<svg/>',
    });
    const [dir, base] = places[target];
    const staged = stageIcons(root, target);
    assert.deepEqual(staged, {
      dir: path.join(root, 'targets', target, dir),
      base,
    });
    assert.deepEqual(
      readdirSync(staged.dir).sort(),
      [...frameworkIcons, 'library.png'].sort(),
    );
    const read = (name) => readFileSync(path.join(staged.dir, name));
    assert.equal(read('library.png').toString(), 'the app library icon');
    assert.equal(read('close.png').toString(), 'the app close icon');
    // A framework icon the app did not replace is the framework's file.
    assert.deepEqual(
      read('check.png'),
      readFileSync(path.join(framework, 'assets/icons/png/check.png')),
    );
  });
}

test('an app with no icons of its own gets the framework set; files already there stay', (t) => {
  const root = scratch(t, {
    'solid-platform.config.json': project(['web']),
    // A browser target's `public/icons` is the app's own directory.
    'targets/web/public/icons/favicon-192.png': 'the app favicon',
  });
  const staged = stageIcons(root, 'web');
  assert.deepEqual(
    readdirSync(staged.dir).sort(),
    [...frameworkIcons, 'favicon-192.png'].sort(),
  );
});

test("the app's settings carry the icon base, as they carry the fonts", (t) => {
  const root = scratch(t, {
    'solid-platform.config.json': project(['android']),
  });
  assert.match(
    appSettings(root, 'android', "'file:///app/fonts'", 'file:///app/icons')
      .settings,
    /icons: "file:\/\/\/app\/icons"/,
  );
  // Without a base the setting is left out and the scene uses `./icons`.
  assert.doesNotMatch(
    appSettings(root, 'android', "'file:///app/fonts'").settings,
    /icons:/,
  );
});

// The desktop build through cli/build.mjs, against a stand-in for the host's
// CLI (as desktop-build.test.mjs does): the icons were not staged for this
// target at all.
test('desktop: the build stages the icons and hands them to the host as assets', (t) => {
  const host = 'node_modules/@solid-multiplatform/host-desktop';
  const root = scratch(t, {
    'solid-platform.config.json': project(['desktop']),
    'src/app.tsx': 'export default function App() { return null; }\n',
    'assets/icons/png/library.png': 'the app library icon',
    'targets/desktop/.gitignore': 'work\n',
    [`${host}/package.json`]: '{"name":"@solid-multiplatform/host-desktop"}',
    [`${host}/cli/index.mjs`]: `
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const args = process.argv.slice(2);
appendFileSync(new URL('./calls.jsonl', import.meta.url), JSON.stringify(args) + '\\n');
const out = args[args.indexOf('--out') + 1];
mkdirSync(out, { recursive: true });
writeFileSync(path.join(out, 'app.js'), '');
`,
  });
  build(root, 'desktop');
  const [built] = readFileSync(path.join(root, host, 'cli/calls.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const icons = path.join(root, 'targets/desktop/work/icons');
  // `--assets <dir>` is copied beside the script under the directory's
  // name, so `./icons` is where the scene finds it.
  assert.equal(built[built.indexOf(icons) - 1], '--assets');
  assert.deepEqual(
    readdirSync(icons).sort(),
    [...frameworkIcons, 'library.png'].sort(),
  );
  assert.match(
    readFileSync(path.join(root, 'targets/desktop/work/entry.tsx'), 'utf8'),
    /icons: "\.\/icons"/,
  );
});

// The NativeScript targets: webpack copies `work/icons` and `work/media`
// into the bundle. The rule is in the framework's own webpack helper, which
// every scaffold calls, so an app scaffolded before them needs no edit.
test('NativeScript: the webpack helper copies work/icons and work/media into the bundle', () => {
  const { copyAppAssets } = createRequire(import.meta.url)(
    '../../../hosts/nativescript/webpack.cjs',
  );
  // The two members of a webpack-chain config the helper uses.
  const chain = (names) => {
    const args = [{ patterns: [{ from: '/app/work/fonts', to: 'fonts' }] }];
    return {
      args,
      plugins: { has: (name) => names.includes(name) },
      plugin: () => ({ tap: (edit) => edit(args) }),
    };
  };
  const config = chain(['CopyWebpackPlugin']);
  copyAppAssets(config, '/app/targets/android');
  assert.deepEqual(config.args[0].patterns, [
    { from: '/app/work/fonts', to: 'fonts' },
    {
      from: path.join('/app/targets/android', 'work/icons'),
      to: 'icons',
      noErrorOnMissing: true,
    },
    {
      from: path.join('/app/targets/android', 'work/media'),
      to: 'media',
      noErrorOnMissing: true,
    },
  ]);
  // A config without the copy plugin is left alone.
  const bare = chain([]);
  copyAppAssets(bare, '/app/targets/android');
  assert.equal(bare.args[0].patterns.length, 1);
});
