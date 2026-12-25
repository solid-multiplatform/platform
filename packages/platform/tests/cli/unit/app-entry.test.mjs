// The generated entry: how src/app is recognised as a component or as an
// older `mount` app, and the settings each target's entry starts it with.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFileSync, readdirSync, rmSync } from 'node:fs';
import {
  NATIVE_FORMS,
  appModule,
  appSettings,
  mountComponent,
  nativeComponent,
  rokuComponentEntry,
  videoEngine,
} from '../../../cli/app-entry.mjs';
import { scratch, stubbedApp } from './helpers.mjs';

const config = (app) =>
  JSON.stringify({ name: 'demo', targets: ['web', 'roku', 'android-tv'], app });
const atlas = { 'assets/fonts/Lato-Regular.msdf.json': '{}' };

test('a default export makes src/app a component; `options` is noticed', (t) => {
  const kinds = {
    'export default function App() {}': { component: true, options: false },
    'const App = () => null;\nexport default App;\nexport const options = {};':
      { component: true, options: true },
    'function App() {}\nconst options = {};\nexport { App as default, options };':
      { component: true, options: true },
    // An app from before the component entry, and a mention in a comment.
    '// export default was not used\nexport function mount(plugins) {}\nexport function appOptions() {}':
      { component: false, options: false },
  };
  for (const [source, expected] of Object.entries(kinds)) {
    const work = scratch(t, { 'src/app.tsx': source });
    assert.deepEqual(appModule(work), expected, source);
  }
  assert.deepEqual(appModule(scratch(t)), { component: false, options: false });
});

test('fonts default to the atlases in assets/fonts, addressed where the target serves them', (t) => {
  const root = scratch(t, {
    'solid-platform.config.json': config({ theme: 'dark' }),
    ...atlas,
    'assets/fonts/Lato-Regular.msdf.png': '',
  });
  assert.deepEqual(appSettings(root, 'web', "'./fonts'"), {
    imports: '',
    settings:
      `{ fonts: [{ type: 'msdf', fontFamily: "Lato", atlasUrl: './fonts' + "/Lato-Regular.msdf.png", ` +
      `atlasDataUrl: './fonts' + "/Lato-Regular.msdf.json" }], theme: "dark" }`,
    fonts: 1,
  });
  // Without a font root no atlas is loaded.
  assert.equal(
    appSettings(root, 'tizen', undefined).settings,
    '{ fonts: [], theme: "dark" }',
  );
});

test('a Canvas 2D build loads the font files in assets/fonts, not the atlases', (t) => {
  const root = scratch(t, {
    'solid-platform.config.json': config(undefined),
    ...atlas,
    'assets/fonts/Lato-Regular.msdf.png': '',
    'assets/fonts/Lato-Regular.ttf': '',
    'assets/fonts/Lato-OFL.txt': '',
  });
  assert.deepEqual(appSettings(root, 'tizen', "'./fonts'", undefined, 'canvas'), {
    imports: '',
    settings: `{ fonts: [{ fontFamily: "Lato", fontUrl: './fonts' + "/Lato-Regular.ttf" }] }`,
    fonts: 1,
  });
  // The same app on WebGL loads the atlas.
  assert.match(
    appSettings(root, 'tizen', "'./fonts'", undefined, 'webgl').settings,
    /^\{ fonts: \[\{ type: 'msdf', fontFamily: "Lato"/,
  );
  // `app.fonts` names the file; one that is not in assets/fonts is skipped.
  const configured = scratch(t, {
    'solid-platform.config.json': config({
      fonts: [
        { family: 'Brand', atlas: 'Brand.msdf', file: 'Brand.woff2' },
        { family: 'Gone', file: 'Missing.ttf' },
      ],
    }),
    'assets/fonts/Brand.woff2': '',
  });
  assert.equal(
    appSettings(configured, 'webos', "'./fonts'", undefined, 'canvas').settings,
    `{ fonts: [{ fontFamily: "Brand", fontUrl: './fonts' + "/Brand.woff2" }] }`,
  );
  // No font file: nothing to load, and the count says so.
  const none = scratch(t, {
    'solid-platform.config.json': config(undefined),
    ...atlas,
  });
  assert.deepEqual(appSettings(none, 'vizio', "'./fonts'", undefined, 'canvas'), {
    imports: '',
    settings: '{ fonts: [] }',
    fonts: 0,
  });
});

test('a Canvas 2D build of an app without a font file warns once', { skip: process.platform === 'win32' && 'needs a POSIX shell' }, (t) => {
  const app = stubbedApp(t, {
    'assets/fonts/Lato-Regular.msdf.json': '{}',
    'assets/fonts/Lato-Regular.ttf': '',
  });
  const main = () =>
    readFileSync(path.join(app.root, 'targets/webos/work/main.ts'), 'utf8');
  const withFont = app.run('build', 'webos', '--backend', 'canvas');
  assert.equal(withFont.status, 0, withFont.stderr);
  assert.equal(withFont.stderr, '');
  assert.match(main(), /fontUrl: '\.\/fonts' \+ "\/Lato-Regular\.ttf"/);
  assert.match(main(), /import \{ canvasHost \} from '@solid-multiplatform\/platform\/browser-tv\/canvas';/);
  rmSync(path.join(app.root, 'assets/fonts/Lato-Regular.ttf'));
  const without = app.run('build', 'webos', '--legacy');
  assert.equal(without.status, 0, without.stderr);
  assert.deepEqual(without.stderr.trim().split('\n'), [
    "webos (Canvas 2D): no font file (.ttf, .otf, .woff, .woff2) in assets/fonts, so text is drawn in the TV's sans-serif. Add the app's font there (`init` copies Lato-Regular.ttf).",
  ]);
  assert.match(main(), /fonts: \[\]/);
  // WebGL draws from the atlas: no warning.
  const webgl = app.run('build', 'webos');
  assert.equal(webgl.status, 0, webgl.stderr);
  assert.equal(webgl.stderr, '');
});

test('only a Canvas 2D build ships the font files; every build ships the atlases', { skip: process.platform === 'win32' && 'needs a POSIX shell' }, (t) => {
  const app = stubbedApp(t, {
    'assets/fonts/Lato-Regular.msdf.json': '{}',
    'assets/fonts/Lato-Regular.ttf': '',
    'assets/fonts/Lato-OFL.txt': '',
  });
  const staged = (target) =>
    readdirSync(path.join(app.root, 'targets', target, 'public/fonts')).sort();
  assert.equal(app.run('build', 'web').status, 0);
  assert.deepEqual(staged('web'), ['Lato-OFL.txt', 'Lato-Regular.msdf.json']);
  assert.equal(app.run('build', 'webos', '--backend', 'canvas').status, 0);
  assert.deepEqual(staged('webos'), [
    'Lato-OFL.txt',
    'Lato-Regular.msdf.json',
    'Lato-Regular.ttf',
  ]);
  // The next WebGL build of the same target leaves out the Canvas build's
  // font file, and a font removed from assets/fonts is gone too.
  rmSync(path.join(app.root, 'assets/fonts/Lato-OFL.txt'));
  assert.equal(app.run('build', 'webos').status, 0);
  assert.deepEqual(staged('webos'), ['Lato-Regular.msdf.json']);
});

test('the design size reaches TV targets only', (t) => {
  const root = scratch(t, {
    'solid-platform.config.json': config({
      designSize: { width: 1920, height: 1080 },
    }),
  });
  const size = 'designSize: {"width":1920,"height":1080}';
  for (const target of [
    'tizen',
    'webos',
    'vizio',
    'ps4',
    'roku',
    'android-tv',
    'apple-tv',
  ])
    assert.ok(appSettings(root, target, "'r'").settings.includes(size), target);
  for (const target of ['web', 'android', 'ios', 'desktop'])
    assert.equal(
      appSettings(root, target, "'r'").settings,
      '{ fonts: [] }',
      target,
    );
});

test('the overscan setting reaches TV targets only', (t) => {
  for (const overscan of [0, 0.03, 'auto', { top: 27, right: 48, bottom: 27, left: 48 }]) {
    const root = scratch(t, {
      'solid-platform.config.json': config({ overscan }),
    });
    const setting = `overscan: ${JSON.stringify(overscan)}`;
    for (const target of ['tizen', 'roku', 'android-tv', 'apple-tv'])
      assert.ok(
        appSettings(root, target, "'r'").settings.includes(setting),
        target,
      );
    for (const target of ['web', 'android', 'ios', 'desktop'])
      assert.equal(
        appSettings(root, target, "'r'").settings,
        '{ fonts: [] }',
        target,
      );
  }
});

test('Roku imports font files; `app.fonts` replaces the convention', (t) => {
  const root = scratch(t, {
    'solid-platform.config.json': config({
      fonts: [
        { family: 'Brand', atlas: 'Brand.msdf', file: 'Brand.ttf' },
        { family: 'Gone', file: 'Missing.ttf' },
      ],
    }),
    ...atlas,
    'targets/roku/fonts/Brand.ttf': '',
    'targets/roku/fonts/Lato-Regular.ttf': '',
  });
  assert.deepEqual(appSettings(root, 'roku', "'pkg:/fonts'"), {
    imports: 'import font0 from "../fonts/Brand.ttf";',
    settings: '{ fonts: [{ fontFamily: "Brand", fontUrl: font0 }] }',
    fonts: 1,
  });
  assert.match(
    appSettings(root, 'android-tv', "'file:///app/fonts'").settings,
    /^\{ fonts: \[\{ type: 'msdf', fontFamily: "Brand", atlasUrl: 'file:\/\/\/app\/fonts' \+ "\/Brand\.msdf\.png"/,
  );
  // Without `app.fonts`, Roku loads what is in targets/roku/fonts.
  const plain = scratch(t, {
    'solid-platform.config.json': config(undefined),
    'targets/roku/fonts/Lato-Regular.ttf': '',
    'targets/roku/fonts/Lato-OFL.txt': '',
  });
  assert.deepEqual(appSettings(plain, 'roku', "'pkg:/fonts'"), {
    imports: 'import font0 from "../fonts/Lato-Regular.ttf";',
    settings: '{ fonts: [{ fontFamily: "Lato", fontUrl: font0 }] }',
    fonts: 1,
  });
});

test('Roku starts a component with startApp, not a mount wrapper', () => {
  const body = rokuComponentEntry('{ fonts: [] }', true, 'demo');
  assert.match(body, /import App, \{ options \} from '\.\/src\/app';/);
  assert.match(body, /appEntry\(App, plugins, \{ fonts: \[\] \}, options\)/);
  assert.match(body, /startApp\(\s*rokuHost\(\{ namespace: "demo" \}\),/);
  // The component is the app; the project options keep the remote's key map.
  assert.match(body, /return entry\.root\(\);/);
  assert.match(body, /\{ \.\.\.entry\.options, keyMap: rokuKeyMap \}/);
  assert.match(
    body,
    /import \{ rokuHost, rokuKeyMap \} from '@solid-multiplatform\/platform\/roku';/,
  );
  assert.doesNotMatch(body, /mountApp\(|export function mount/);
  // Without an `options` export there is nothing to spread into appEntry.
  assert.match(
    rokuComponentEntry('{}', false, 'demo'),
    /import App from '\.\/src\/app';/,
  );
  assert.match(
    rokuComponentEntry('{}', false, 'demo'),
    /appEntry\(App, plugins, \{\}\)/,
  );
});

test('every self-rendering host mounts a component with the same statement', () => {
  const body = mountComponent('{ fonts: [] }', true);
  assert.match(body, /appEntry\(App, plugins, \{ fonts: \[\] \}, options\)/);
  assert.match(
    body,
    /mountApp\(\s*entry\.root,\s*\{ keys: host\.keys, pointer: host\.input, semantics: host\.semantics, history: host\.history, back: host\.back, exit: host\.exit, target: host\.target, native: host\.root \},\s*entry\.options,\s*\)/,
  );
  // The desktop scene owns its input scope.
  assert.match(mountComponent('{}', false, 'input'), /pointer: input,/);
  assert.doesNotMatch(mountComponent('{}', false), /options\)/);
});

test('each NativeScript target starts its own host form through startApp', () => {
  // One form per native target, and every generated entry keeps that shape.
  assert.deepEqual(NATIVE_FORMS, {
    android: 'phone',
    'android-tv': 'tv',
    ios: 'ios',
    'apple-tv': 'tvOS',
  });
  for (const [target, form] of Object.entries(NATIVE_FORMS)) {
    const body = nativeComponent('{ fonts: [] }', true, form);
    assert.match(
      body,
      /const entry = appEntry\(App, plugins, \{ fonts: \[\] \}, options\);/,
      target,
    );
    assert.match(
      body,
      new RegExp(`nativeHost\\(\\{ form: ${JSON.stringify(form)}, host \\}\\)`),
      target,
    );
    assert.match(body, /startApp\(\s*nativeHost\(/, target);
    assert.match(body, /\(\) => entry\.root\(\),/, target);
    assert.match(body, /entry\.options,/, target);
    // The host contract owns the wiring: no direct mount in the entry.
    assert.doesNotMatch(body, /mountApp/, target);
    // The component's options export is optional.
    assert.doesNotMatch(nativeComponent('{}', false, form), /, options\)/);
  }
});

test("the entry installs the target's playback engine, where it has one", () => {
  for (const [target, module, name] of [
    ['web', 'web', 'loadWebVideo'],
    ['android', 'android', 'androidVideo'],
    ['android-tv', 'android', 'androidVideo'],
    ['ios', 'apple', 'appleVideo'],
    ['apple-tv', 'apple', 'appleTVVideo'],
    ['tizen', 'web', 'loadWebVideo'],
    ['webos', 'web', 'loadWebVideo'],
    ['vizio', 'web', 'loadWebVideo'],
    ['ps4', 'web', 'loadWebVideo'],
  ]) {
    const lines = videoEngine(target);
    const call = module === 'web' ? '\\(\\)' : '';
    // As a function: the engine's module loads with the first video.
    assert.match(
      lines,
      new RegExp(
        `videoPlayer: \\(\\) => import\\('@solid-multiplatform/video/${module}'\\)\\.then\\(\\(m\\) => m\\.${name}${call}\\)`,
      ),
      target,
    );
    assert.match(lines, /from '@solid-multiplatform\/platform\/services'/);
  }
  // No surface under the scene there yet: nothing is installed, and
  // `<Video>` reports the missing service.
  for (const target of ['roku', 'desktop'])
    assert.equal(videoEngine(target), '', target);
});
