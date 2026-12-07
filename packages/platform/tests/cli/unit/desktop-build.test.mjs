// The desktop target's build pipeline (cli/build.mjs) against a stand-in for
// the host's CLI: it writes what the real `build` writes (app.js, and app.hbc
// only with --bytecode) and its `run` fails unless the script exists, as the
// runtime does. No runtime is needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { build } from '../../../cli/build.mjs';
import { scratch } from './helpers.mjs';

const host = 'node_modules/@solid-multiplatform/host-desktop';
const fakeCli = `
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const args = process.argv.slice(2);
appendFileSync(new URL('./calls.jsonl', import.meta.url), JSON.stringify(args) + '\\n');
if (args[0] === 'build') {
  const out = args[args.indexOf('--out') + 1];
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, 'app.js'), '');
  if (args.includes('--bytecode')) writeFileSync(path.join(out, 'app.hbc'), '');
} else if (args[0] === 'run' && !existsSync(args[1])) {
  console.error('no script at ' + args[1]);
  process.exit(1);
}
`;

function app(t) {
  return scratch(t, {
    'solid-platform.config.json': JSON.stringify({
      name: 'demo',
      targets: ['desktop'],
    }),
    'src/app.tsx': 'export default function App() { return null; }\n',
    'targets/desktop/.gitignore': 'work\n',
    [`${host}/package.json`]: '{"name":"@solid-multiplatform/host-desktop"}',
    [`${host}/cli/index.mjs`]: fakeCli,
  });
}

const calls = (root) =>
  readFileSync(path.join(root, host, 'cli/calls.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));

test('dev desktop runs the script it just built', (t) => {
  const root = app(t);
  build(root, 'desktop', true);
  const [built, ran] = calls(root);
  assert.equal(built[0], 'build');
  assert.ok(!built.includes('--bytecode'));
  // The script it built, with the staged icons as its assets.
  assert.deepEqual(ran, [
    'run',
    path.join(root, 'targets/desktop/work/bundle/app.js'),
    '--assets',
    path.join(root, 'targets/desktop/work/icons'),
  ]);
});

test('build desktop makes bytecode and runs nothing', (t) => {
  const root = app(t);
  build(root, 'desktop');
  const all = calls(root);
  assert.equal(all.length, 1);
  assert.ok(all[0].includes('--bytecode'));
});

test('desktop build installs embedded playback when the app declares video', (t) => {
  const root = app(t);
  writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({
      dependencies: { '@solid-multiplatform/video': 'file:vendor/video.tgz' },
    }),
  );
  build(root, 'desktop');
  const rendered = readFileSync(
    path.join(root, 'targets/desktop/work/entry.tsx'),
    'utf8',
  );
  assert.match(
    rendered,
    /import \{ desktopVideo \} from '@solid-multiplatform\/video\/desktop-runtime'/,
  );
  assert.match(rendered, /installDesktopVideo\(desktopVideo\(\)\)/);
});
