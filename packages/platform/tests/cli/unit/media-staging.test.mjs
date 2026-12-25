// An app's own assets reaching each target through the build: assets/media
// staged where the icons go, with the base URL the scene loads it from in
// the app's settings, and on Roku the font files of `app.fonts` read from
// the app's assets/fonts (a target project is generated and git-ignored, so
// it has no fonts of the app's).
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFileSync, readdirSync } from 'node:fs';
import { appSettings, rokuComponentEntry } from '../../../cli/app-entry.mjs';
import { build } from '../../../cli/build.mjs';
import { mediaPlace, stageMedia } from '../../../cli/icons.mjs';
import { scratch } from './helpers.mjs';

const project = (targets, app) =>
  JSON.stringify({ id: 'com.example.demo', name: 'demo', targets, app });

const media = {
  'assets/media/art.json': '{"v":1}',
  'assets/media/art/poster-00-160.jpg': 'a poster',
  'assets/media/clip.mp4': 'a clip',
};

// Beside the icons on every target.
const places = {
  web: ['public/media', './media'],
  roku: ['work/assets/media', 'pkg:/media'],
  desktop: ['work/media', './media'],
  android: ['work/media', 'file:///app/media'],
};

for (const [target, [dir, base]] of Object.entries(places)) {
  test(`${target}: assets/media lands in ${dir}, loaded from ${base}`, (t) => {
    const root = scratch(t, {
      'solid-platform.config.json': project([target]),
      ...media,
    });
    assert.deepEqual(mediaPlace(target), { dir, base });
    const staged = stageMedia(root, target);
    assert.deepEqual(staged, {
      dir: path.join(root, 'targets', target, dir),
      base,
    });
    // Every file, folders kept.
    assert.deepEqual(
      readdirSync(staged.dir, { recursive: true }).sort(),
      ['art', 'art.json', 'art/poster-00-160.jpg', 'clip.mp4'].map((name) =>
        name.split('/').join(path.sep),
      ),
    );
    assert.equal(
      readFileSync(path.join(staged.dir, 'art/poster-00-160.jpg'), 'utf8'),
      'a poster',
    );
    // The scene is told where it is, as it is told where the icons are.
    assert.match(
      appSettings(root, target, "'r'", 'icons-base', undefined, base).settings,
      new RegExp(`media: ${JSON.stringify(base).replace(/[/.]/g, '\\$&')}`),
    );
  });
}

test('an app without assets/media stages nothing and gets no media base', (t) => {
  const root = scratch(t, { 'solid-platform.config.json': project(['web']) });
  assert.equal(stageMedia(root, 'web'), undefined);
  assert.doesNotMatch(
    appSettings(root, 'web', "'r'", './icons').settings,
    /media:/,
  );
});

// The desktop build through cli/build.mjs, against a stand-in for the host's
// CLI (as icons.test.mjs does): the media goes beside the script as one more
// `--assets`, and the entry says `./media`.
test('desktop: the build hands the media to the host as assets', (t) => {
  const host = 'node_modules/@solid-multiplatform/host-desktop';
  const root = scratch(t, {
    'solid-platform.config.json': project(['desktop']),
    'src/app.tsx': 'export default function App() { return null; }\n',
    ...media,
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
  const dir = path.join(root, 'targets/desktop/work/media');
  assert.equal(built[built.indexOf(dir) - 1], '--assets');
  assert.equal(readFileSync(path.join(dir, 'clip.mp4'), 'utf8'), 'a clip');
  assert.match(
    readFileSync(path.join(root, 'targets/desktop/work/entry.tsx'), 'utf8'),
    /media: "\.\/media"/,
  );
});

const roboto = {
  fonts: [
    {
      family: 'Roboto',
      atlas: 'Roboto-Regular.msdf',
      file: 'Roboto-Regular.ttf',
    },
    { family: 'Roboto700', atlas: 'Roboto-Bold.msdf', file: 'Roboto-Bold.ttf' },
  ],
};

test('roku: the font files of app.fonts come from the app’s assets/fonts', (t) => {
  const root = scratch(t, {
    'solid-platform.config.json': project(['roku'], roboto),
    'assets/fonts/Roboto-Regular.ttf': 'regular',
    'assets/fonts/Roboto-Bold.ttf': 'bold',
  });
  const settings = appSettings(root, 'roku', "'pkg:/fonts'");
  // Imported from targets/roku/work/main.ts: three levels up is the app.
  assert.equal(
    settings.imports,
    'import font0 from "../../../assets/fonts/Roboto-Regular.ttf";\n' +
      'import font1 from "../../../assets/fonts/Roboto-Bold.ttf";',
  );
  assert.equal(
    settings.settings,
    '{ fonts: [{ fontFamily: "Roboto", fontUrl: font0 }, { fontFamily: "Roboto700", fontUrl: font1 }] }',
  );
  // The generated entry registers both.
  const entry =
    settings.imports +
    '\n' +
    rokuComponentEntry(settings.settings, false, 'demo');
  for (const name of ['Roboto-Regular.ttf', 'Roboto-Bold.ttf'])
    assert.ok(entry.includes(`"../../../assets/fonts/${name}"`), name);
  assert.match(
    entry,
    /appEntry\(App, plugins, \{ fonts: \[\{ fontFamily: "Roboto", fontUrl: font0 \}, \{ fontFamily: "Roboto700", fontUrl: font1 \}\] \}\)/,
  );
});

test('roku: a font only the target has (init’s starter) is still read from targets/roku/fonts', (t) => {
  const root = scratch(t, {
    'solid-platform.config.json': project(['roku'], roboto),
    'assets/fonts/Roboto-Regular.ttf': 'regular',
    'targets/roku/fonts/Roboto-Bold.ttf': 'bold',
  });
  assert.equal(
    appSettings(root, 'roku', "'pkg:/fonts'").imports,
    'import font0 from "../../../assets/fonts/Roboto-Regular.ttf";\n' +
      'import font1 from "../fonts/Roboto-Bold.ttf";',
  );
  // A file neither has is left out, not imported to fail the bundle.
  const none = scratch(t, {
    'solid-platform.config.json': project(['roku'], roboto),
  });
  assert.deepEqual(appSettings(none, 'roku', "'pkg:/fonts'"), {
    imports: '',
    settings: '{ fonts: [] }',
    fonts: 0,
  });
});
