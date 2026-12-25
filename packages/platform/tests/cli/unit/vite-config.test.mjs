// The browser build profile and the Vite project each build writes
// (cli/vite-config.mjs): the syntax floor and the backend are two choices,
// and the config follows both.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import {
  buildProfile,
  defaultFloor,
  engines,
  indexHtml,
  legacyFloor,
  viteConfig,
} from '../../../cli/vite-config.mjs';
import { browserEntry } from '../../../cli/build.mjs';
import { config, stubbedApp } from './helpers.mjs';

const dir = path.join(path.sep, 'app', 'targets', 'tizen');

/**
 * The generated config's imports, and its object as Vite would receive it:
 * the plugins are stand-ins that record their arguments.
 */
function generated(target, profile, dev = false, host = undefined) {
  const text = viteConfig({ target, dir, profile, dev, host });
  const imports = [...text.matchAll(/^import .* from '([^']+)';$/gm)].map(
    (m) => m[1],
  );
  const body = text
    .replace(/^import .*$/gm, '')
    .replace('export default ', 'return ');
  const object = new Function(
    'defineConfig',
    'solid',
    'legacy',
    'variantUpdates',
    body,
  )(
    (value) => value,
    (options) => ({ plugin: 'solid', options }),
    (options) => ({ plugin: 'legacy', options }),
    (...args) => ({ plugin: 'variants', args }),
  );
  return { text, imports, config: object };
}

const profile = (target, overrides = {}, options) =>
  buildProfile(target, config(overrides), options);

test('a TV build is WebGL at the Chromium 85 floor unless the config names an older TV', () => {
  for (const target of ['tizen', 'webos', 'vizio'])
    assert.deepEqual(profile(target), {
      backend: 'webgl',
      floor: defaultFloor,
      outDir: 'dist',
    });
  assert.equal(defaultFloor, 85);
  // The web keeps Vite's default and the PS4 its ES2017.
  assert.deepEqual(profile('web'), {
    backend: 'webgl',
    floor: undefined,
    outDir: 'dist',
  });
  assert.equal(profile('ps4').floor, undefined);
  // minVersion picks the engine of that TV, from the one table.
  for (const [version, chromium] of engines.tizen)
    assert.equal(profile('tizen', { tizen: { minVersion: version } }).floor, chromium);
  for (const [version, chromium] of engines.webos)
    assert.equal(profile('webos', { webos: { minVersion: version } }).floor, chromium);
  assert.equal(profile('tizen', { tizen: { minVersion: '4.0' } }).floor, 56);
  assert.equal(profile('webos', { webos: { minVersion: '3' } }).floor, 38);
});

test('the backend and the floor are separate; --legacy is Canvas 2D at Chromium 38 in dist-legacy', () => {
  const tizen4 = { tizen: { minVersion: '4.0' } };
  assert.deepEqual(profile('tizen', tizen4, { backend: 'canvas' }), {
    backend: 'canvas',
    floor: 56,
    outDir: 'dist',
  });
  assert.deepEqual(profile('tizen', tizen4, { backend: 'webgl' }), {
    backend: 'webgl',
    floor: 56,
    outDir: 'dist',
  });
  for (const target of ['tizen', 'webos', 'vizio', 'ps4'])
    assert.deepEqual(profile(target, tizen4, { legacy: true }), {
      backend: 'canvas',
      floor: legacyFloor,
      outDir: 'dist-legacy',
    });
  assert.deepEqual(
    profile('webos', {}, { legacy: true, backend: 'canvas' }).backend,
    'canvas',
  );
  assert.throws(
    () => profile('tizen', {}, { legacy: true, backend: 'webgl' }),
    /^Error: --legacy is the Canvas 2D build for Chromium 38\. For WebGL on an older TV set tizen\.minVersion or webos\.minVersion/,
  );
  assert.throws(
    () => profile('web', {}, { legacy: true }),
    /^Error: --legacy requires a browser TV or PS4 target$/,
  );
  for (const target of ['web', 'roku', 'android-tv', 'desktop'])
    assert.throws(
      () => profile(target, {}, { backend: 'canvas' }),
      /^Error: --backend chooses what draws a browser TV or PS4 build/,
      target,
    );
});

test('below Chromium 85 the build polyfills with plugin-legacy for the floor; at 85 and up esbuild targets it', () => {
  // Tizen 4.0, WebGL.
  const old = generated('tizen', profile('tizen', { tizen: { minVersion: '4.0' } }));
  assert.ok(old.imports.includes('@vitejs/plugin-legacy'));
  assert.equal(old.config.build.target, undefined);
  assert.deepEqual(
    old.config.plugins.find((p) => p.plugin === 'legacy').options,
    { targets: ['chrome >= 56'], renderModernChunks: false },
  );
  // The polyfill loader is compiled again for the same floor.
  assert.deepEqual(
    old.config.plugins.find((p) => p.plugin === 'variants').args,
    ['tizen', 56],
  );
  assert.deepEqual(old.config.resolve.conditions, ['browser', 'import']);
  assert.ok(!old.text.includes("'canvas'"));

  // The default Tizen build.
  const modern = generated('tizen', profile('tizen'));
  assert.equal(modern.config.build.target, 'chrome85');
  assert.ok(!modern.imports.includes('@vitejs/plugin-legacy'));
  assert.ok(!modern.config.plugins.some((p) => p.plugin === 'legacy'));
  assert.deepEqual(
    modern.config.plugins.find((p) => p.plugin === 'variants').args,
    ['tizen'],
  );
  // webOS 22 is newer than the default floor: esbuild still targets it.
  assert.equal(
    generated('webos', profile('webos', { webos: { minVersion: '22' } })).config
      .build.target,
    'chrome87',
  );
  // The PS4's WebKit: ES2017. The web: Vite's default, no TV conditions.
  assert.equal(generated('ps4', profile('ps4')).config.build.target, 'es2017');
  const web = generated('web', profile('web'));
  assert.equal(web.config.build.target, undefined);
  assert.equal(web.config.resolve.conditions, undefined);
  assert.ok(!web.imports.includes('@vitejs/plugin-legacy'));
});

test('a Canvas 2D build resolves the canvas condition and starts on canvasHost; WebGL on webHost', () => {
  const canvas = generated('webos', profile('webos', {}, { backend: 'canvas' }));
  assert.deepEqual(canvas.config.resolve.conditions, [
    'canvas',
    'browser',
    'import',
  ]);
  const legacy = generated('webos', profile('webos', {}, { legacy: true }));
  assert.deepEqual(legacy.config.resolve.conditions[0], 'canvas');
  assert.deepEqual(
    legacy.config.plugins.find((p) => p.plugin === 'legacy').options.targets,
    ['chrome >= 38'],
  );
  assert.equal(legacy.config.build.outDir, path.join(dir, 'dist-legacy'));

  const app = { component: true, options: false };
  const entry = (backend, target = 'webos', remoteKeys = ['ColorF0Red']) =>
    browserEntry(
      target,
      backend,
      { name: 'demo', remoteKeys },
      "'./fonts'",
      app,
      '{ fonts: [] }',
    );
  assert.match(
    entry('canvas'),
    /import \{ canvasHost \} from '@solid-multiplatform\/platform\/browser-tv\/canvas';/,
  );
  assert.match(entry('canvas'), /tvHost\(canvasHost, \{ target: 'webos'/);
  assert.doesNotMatch(entry('canvas'), /webHost/);
  assert.match(
    entry('webgl'),
    /import \{ webHost \} from '@solid-multiplatform\/platform\/host\/web';/,
  );
  assert.match(entry('webgl'), /tvHost\(webHost, \{ target: 'webos'/);
  assert.doesNotMatch(entry('webgl'), /canvasHost/);
  assert.match(entry('canvas', 'ps4'), /ps4Host\(canvasHost, /);
  // tizen.remoteKeys reach the Tizen host only.
  assert.match(
    entry('webgl', 'tizen'),
    /tvHost\(webHost, \{ target: 'tizen', namespace: "demo", remoteKeys: \["ColorF0Red"\] \}\)/,
  );
  assert.match(
    entry('webgl', 'tizen', []),
    /tvHost\(webHost, \{ target: 'tizen', namespace: "demo" \}\)/,
  );
  assert.doesNotMatch(entry('webgl'), /remoteKeys/);
});

test('the project lives in work/: root, public files, output and __DEV__ follow the build', () => {
  const build = generated('tizen', profile('tizen'));
  assert.equal(build.config.root, path.join(dir, 'work'));
  assert.equal(build.config.publicDir, path.join(dir, 'public'));
  assert.equal(build.config.envDir, dir);
  assert.equal(build.config.build.outDir, path.join(dir, 'dist'));
  assert.equal(build.config.build.emptyOutDir, true);
  assert.equal(build.config.base, './');
  assert.deepEqual(build.config.define, {
    SOLIDTV_DOM_RENDERING: false,
    __DEV__: false,
  });
  const dev = generated('web', profile('web'), true);
  assert.deepEqual(dev.config.define, {
    SOLIDTV_DOM_RENDERING: false,
    __DEV__: true,
  });
  assert.deepEqual(
    dev.config.plugins.map((p) => p.plugin),
    ['variants', 'solid'],
  );
  // The dev server compiles the framework's JSX with the app's.
  assert.deepEqual(dev.config.optimizeDeps.exclude, [
    '@solid-multiplatform/platform',
    '@solid-multiplatform/renderer',
  ]);
  // It listens on Vite's default (localhost) unless `dev web --host` asks
  // for a network; a build has no server.
  assert.equal(dev.config.server, undefined);
  assert.deepEqual(
    generated('web', profile('web'), true, '0.0.0.0').config.server,
    { host: '0.0.0.0' },
  );
  assert.equal(
    generated('web', profile('web'), false, '0.0.0.0').config.server,
    undefined,
  );
});

test('the page: the app title, the entry, and the web manifest only on the web', () => {
  const web = indexHtml({ target: 'web', title: 'Tom & "Jerry" <TV>' });
  assert.match(web, /<title>Tom &amp; &quot;Jerry&quot; &lt;TV&gt;<\/title>/);
  assert.match(web, /<script type="module" src="\.\/main\.ts"><\/script>/);
  // A public file, so Vite links it as it is rather than hashing a copy.
  assert.match(web, /<link rel="manifest" href="\/manifest\.webmanifest" \/>/);
  const tv = indexHtml({ target: 'tizen', title: 'demo' });
  assert.doesNotMatch(tv, /manifest/);
  assert.match(tv, /<div id="app"><\/div>/);
});

test('a build runs Vite on the project it writes; the files an older init wrote get one line', { skip: process.platform === 'win32' && 'needs a POSIX shell' }, (t) => {
  const app = stubbedApp(t, {
    'targets/web/vite.config.mjs': 'export default {};\n',
    'targets/web/index.html': '<!doctype html>\n',
  });
  const work = path.join(app.root, 'targets/web/work');
  const old = app.run('build', 'web');
  assert.equal(old.status, 0, old.stderr);
  assert.deepEqual(
    old.stdout.split('\n').filter((line) => line.startsWith('targets/web:')),
    [
      'targets/web: vite.config.mjs, index.html are no longer read; each build writes its own into targets/web/work. Delete them.',
    ],
  );
  assert.match(readFileSync(path.join(work, 'vite.config.mjs'), 'utf8'), /__DEV__: false/);
  assert.match(readFileSync(path.join(work, 'index.html'), 'utf8'), /<title>demo-app<\/title>/);
  rmSync(path.join(app.root, 'targets/web/vite.config.mjs'));
  rmSync(path.join(app.root, 'targets/web/index.html'));
  const clean = app.run('build', 'web');
  assert.equal(clean.status, 0, clean.stderr);
  assert.doesNotMatch(clean.stdout, /no longer read/);
});
