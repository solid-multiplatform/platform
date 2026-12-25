import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { commandNames, help, runCli } from '../../../cli/cli.mjs';
import { targets, targetNames } from '../../../cli/targets/index.mjs';
import { available } from '../../../cli/files.mjs';
import {
  allTargets,
  aresBin,
  aresInstalled,
  config,
  machine,
  stubbedApp,
} from './helpers.mjs';

const verbs = ['run', 'package', 'devices', 'logs', 'screenshot'];

test('the registry holds one complete definition per target', () => {
  assert.deepEqual([...targetNames].sort(), [...available].sort());
  assert.deepEqual([...targetNames].sort(), [...allTargets].sort());
  for (const target of targets) {
    assert.equal(typeof target.doctor, 'function', target.name);
    assert.equal(typeof target.build, 'function', target.name);
    assert.ok(target.family && target.summary, target.name);
    for (const verb of verbs)
      assert.ok(
        target[verb] === undefined || typeof target[verb] === 'function',
        `${target.name}.${verb}`,
      );
  }
});

test('help lists every command and every target from the registry', async () => {
  const m = machine();
  assert.equal(await m.cli('--help'), 0);
  assert.equal(m.out.join('\n'), help());
  for (const name of commandNames)
    assert.match(m.out[0], new RegExp(`solid-platform ${name}\\b`));
  for (const name of targetNames)
    assert.match(m.out[0], new RegExp(`^  ${name} `, 'm'));
  assert.equal(await machine().cli(), 0);
});

test('every command describes itself with --help and runs nothing', async () => {
  for (const name of commandNames) {
    const m = machine();
    assert.equal(await m.cli(name, '--help'), 0, name);
    assert.match(m.out[0], new RegExp(`^solid-platform ${name}\\b`));
    assert.deepEqual(m.calls, []);
    assert.deepEqual(m.err, []);
  }
});

test('an unknown command is one line and exit code 1', async () => {
  const m = machine();
  assert.equal(await m.cli('deploy', 'web'), 1);
  assert.deepEqual(m.err, [
    'Unknown command: deploy. Run `solid-platform --help`.',
  ]);
  assert.deepEqual(m.out, []);
});

test('an unknown target is one line naming the targets, exit code 1', async () => {
  for (const command of ['build', 'run', 'logs', 'package', 'devices']) {
    const m = machine();
    assert.equal(await m.cli(command, 'playstation'), 1, command);
    assert.equal(m.err.length, 1);
    assert.match(m.err[0], /^Unknown target: playstation\. Targets: web, /);
    assert.deepEqual(m.calls, []);
  }
});

test('a command a target does not implement exits 2 with one line naming both', async () => {
  const unsupported = [
    ['logs', 'web'],
    ['screenshot', 'desktop', 'shot.png'],
    ['package', 'vizio'],
    ['logs', 'ps4'],
    ['devices', 'web'],
    ['screenshot', 'ios', 'shot.png'],
  ];
  for (const [command, target, ...rest] of unsupported) {
    const m = machine();
    assert.equal(
      await m.cli(command, target, ...rest),
      2,
      command + ' ' + target,
    );
    assert.equal(m.err.length, 1);
    assert.ok(
      m.err[0].startsWith(`${target} does not implement ${command}.`),
      m.err[0],
    );
    assert.ok(!m.err[0].includes('\n') && !m.err[0].includes('    at '));
    assert.deepEqual(m.out, []);
    assert.deepEqual(m.calls, []);
  }
});

test('every target and command pair either runs or is refused, never ignored', async () => {
  for (const target of targets)
    for (const verb of verbs) {
      if (typeof target[verb] === 'function') continue;
      const m = machine();
      const args =
        verb === 'screenshot' ? [target.name, 'a.png'] : [target.name];
      assert.equal(await m.cli(verb, ...args), 2, `${verb} ${target.name}`);
      assert.match(
        m.err[0],
        new RegExp(`^${target.name} does not implement ${verb}`),
      );
    }
});

test('wrong arguments and unknown options are usage errors without a stack', async () => {
  for (const argv of [
    ['build'],
    ['build', 'web', 'extra'],
    ['screenshot', 'roku'],
    ['plugin', 'create', 'x'],
    ['plugins', 'run', 'web'],
    ['add', 'audio', 'x.tgz'],
    ['add', 'target'],
    ['add', 'target', 'roku', 'extra'],
    ['run', 'web', '--port', 'eighty'],
    ['build', 'web', '--frobnicate'],
  ]) {
    const m = machine();
    assert.equal(await m.cli(...argv), 1, argv.join(' '));
    assert.equal(m.err.length, 1);
    assert.ok(!m.err[0].includes('    at '), m.err[0]);
  }
});

test('build, dev and plugins run reach the pipeline through the registry', async () => {
  const m = machine();
  assert.equal(await m.cli('build', 'web'), 0);
  assert.equal(await m.cli('build', 'tizen', '--legacy'), 0);
  assert.equal(await m.cli('build', 'tizen', '--backend', 'canvas'), 0);
  assert.equal(await m.cli('build', 'webos', '--backend', 'webgl'), 0);
  assert.equal(await m.cli('dev', 'web'), 0);
  assert.equal(await m.cli('plugins', 'run', 'desktop'), 0);
  assert.equal(await m.cli('build', 'android-tv'), 0);
  // One options object: what was given, and nothing else.
  assert.deepEqual(m.calls, [
    ['build', 'web', { dev: false }],
    ['build', 'tizen', { dev: false, legacy: true }],
    ['build', 'tizen', { dev: false, backend: 'canvas' }],
    ['build', 'webos', { dev: false, backend: 'webgl' }],
    ['build', 'web', { dev: true }],
    ['build', 'desktop', { dev: 'plugins' }],
    ['build', 'android-tv', { dev: false }],
  ]);
});

test('--host reaches the web dev server; other dev sessions and non-browser runs refuse what they would drop', async () => {
  const m = machine();
  assert.equal(await m.cli('dev', 'web', '--host'), 0);
  assert.equal(await m.cli('dev', 'web', '--host=192.0.2.9'), 0);
  assert.deepEqual(m.calls, [
    ['build', 'web', { dev: true, host: '0.0.0.0' }],
    ['build', 'web', { dev: true, host: '192.0.2.9' }],
  ]);
  for (const [argv, message] of [
    [
      ['dev', 'android', '--host'],
      '--host serves the dev server of web; dev android takes no --host',
    ],
    [
      ['run', 'android', '--legacy'],
      '--legacy and --backend choose a browser build; run android takes neither',
    ],
    [
      ['run', 'roku', '--backend', 'canvas'],
      '--legacy and --backend choose a browser build; run roku takes neither',
    ],
    // Only a served build listens on an address and a port.
    [
      ['run', 'tizen', '--host'],
      '--host and --port serve the build of web, vizio, ps4; run tizen takes neither',
    ],
    [
      ['run', 'android', '--port', '8080'],
      '--host and --port serve the build of web, vizio, ps4; run android takes neither',
    ],
  ]) {
    const refused = machine();
    assert.equal(await refused.cli(...argv), 1, argv.join(' '));
    assert.deepEqual(refused.err, [message]);
    assert.deepEqual(refused.calls, []);
  }
  // A browser target's run builds with the flags it was given.
  const tv = machine();
  assert.equal(await tv.cli('run', 'vizio', '--backend', 'canvas'), 1);
  assert.deepEqual(tv.calls, [['build', 'vizio', { dev: false, backend: 'canvas' }]]);
});

test('--backend is webgl or canvas; anything else is a usage error before the build', async () => {
  for (const argv of [
    ['build', 'tizen', '--backend', 'gl'],
    ['build', 'tizen', '--backend', ''],
    ['package', 'webos', '--backend', 'Canvas'],
    ['dev', 'web', '--backend', 'dom'],
  ]) {
    const m = machine();
    assert.equal(await m.cli(...argv), 1, argv.join(' '));
    assert.deepEqual(m.err, ['--backend expects webgl or canvas']);
    assert.deepEqual(m.calls, []);
  }
  // A package that is not a browser TV's would drop them: refused before
  // anything is built.
  for (const [target, flag] of [
    ['android', ['--backend', 'canvas']],
    ['roku', ['--legacy']],
    ['desktop', ['--backend', 'webgl']],
  ]) {
    const m = machine();
    assert.equal(await m.cli('package', target, ...flag), 1, target);
    assert.deepEqual(m.err, [
      `--legacy and --backend choose a browser TV's build; package ${target} takes neither`,
    ]);
    assert.deepEqual(m.calls, []);
  }
});

test('build makes a TV app directory only; package builds it, then packages it', async () => {
  const tv = () => {
    const written = [];
    const m = machine({
      texts: aresInstalled,
      exec: () => ({ status: 0 }),
      writeFile: (file) => written.push(file),
    });
    return Object.assign(m, { written });
  };
  const b = tv();
  assert.equal(await b.cli('build', 'tizen'), 0);
  assert.equal(await b.cli('build', 'webos', '--legacy'), 0);
  // Nothing past the build: no manifest, no vendor tool.
  assert.deepEqual(b.calls, [
    ['build', 'tizen', { dev: false }],
    ['build', 'webos', { dev: false, legacy: true }],
  ]);
  assert.deepEqual(b.written, []);
  assert.deepEqual(b.out, []);

  const p = tv();
  assert.equal(await p.cli('package', 'tizen'), 0);
  assert.equal(await p.cli('package', 'webos', '--legacy'), 0);
  assert.deepEqual(p.calls[0], ['build', 'tizen', { dev: false }]);
  assert.deepEqual(p.calls[1], ['build', 'webos', { dev: false, legacy: true }]);
  // Tizen without a signing profile: the manifest, no `tizen package`.
  // webOS: the manifest, then ares-package.
  assert.equal(p.calls.length, 3);
  assert.deepEqual(p.calls[2].slice(0, 2), [
    process.execPath,
    aresBin('ares-package'),
  ]);
  assert.deepEqual(p.written, [
    '/app/targets/tizen/dist/config.xml',
    '/app/targets/webos/dist-legacy/appinfo.json',
  ]);
  assert.match(p.out[0], /unsigned app/);
  assert.match(p.out[1], /requires Tizen 6\.5/);
  assert.match(p.out[2], /dist-legacy-package/);
});

test('run desktop opens the built app', async () => {
  const m = machine({
    files: ['/app/targets/desktop/work/bundle/app.hbc'],
    exec: () => ({ status: 0 }),
  });
  assert.equal(await m.cli('run', 'desktop', '--no-build'), 0);
  const [bin, ...args] = m.calls[0];
  assert.equal(bin, process.execPath);
  assert.match(args[0], /host-desktop\/cli\/index\.mjs$/);
  assert.deepEqual(args.slice(1), [
    'run',
    '/app/targets/desktop/work/bundle/app.hbc',
  ]);
});

test('a target the app does not list is refused before anything runs', async () => {
  const m = machine({ config: config({ targets: ['web', 'tizen'] }) });
  assert.equal(await m.cli('build', 'roku'), 1);
  assert.equal(
    m.err[0],
    'Target roku is not in the targets of solid-platform.config.json (web, tizen).',
  );
  assert.equal(await m.cli('run', 'android', '--no-build'), 1);
  assert.deepEqual(m.calls, []);
});

test('a build failure is its message and exit code 1', async () => {
  const m = machine({
    buildProject() {
      throw new Error('corepack failed (1)');
    },
  });
  assert.equal(await m.cli('build', 'web'), 1);
  assert.deepEqual(m.err, ['corepack failed (1)']);
});

test('dev runs where there is a dev session; elsewhere it exits 2 naming those targets', async () => {
  for (const target of ['tizen', 'webos', 'vizio', 'ps4', 'roku', 'android-tv', 'apple-tv']) {
    const m = machine();
    assert.equal(await m.cli('dev', target), 2, target);
    assert.deepEqual(m.err, [
      `${target} has no dev session. Targets with dev: web, desktop, android, ios. Use \`solid-platform build ${target}\`.`,
    ]);
    assert.deepEqual(m.calls, []);
  }
  const m = machine();
  assert.match(help(), /solid-platform dev <web\|desktop\|android\|ios> /);
  assert.equal(await m.cli('dev', 'playstation'), 1);
});

test('a target the config lists without a project gets one on its first build', { skip: process.platform === 'win32' && 'needs a POSIX shell' }, (t) => {
  const app = stubbedApp(t);
  const result = app.run('build', 'webos');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split('\n'), [
    'Created targets/webos: solid-platform.config.json lists webos and the app had no project for it.',
  ]);
  const pkg = JSON.parse(
    readFileSync(path.join(app.root, 'targets/webos/package.json'), 'utf8'),
  );
  assert.equal(pkg.devDependencies['@webos-tools/cli'], '3.2.6');
  assert.equal(
    pkg.dependencies['@solid-multiplatform/platform'],
    'file:../../vendor/p.tgz',
  );
  assert.ok(existsSync(path.join(app.root, 'targets/webos/work/main.ts')));
  // The next build has it.
  const again = app.run('build', 'webos');
  assert.equal(again.status, 0, again.stderr);
  assert.equal(again.stdout, '');
});

test('a target that installs linked packages installs them afresh on every build', { skip: process.platform === 'win32' && 'needs a POSIX shell' }, (t) => {
  const app = stubbedApp(t, {
    'package.json': JSON.stringify({
      dependencies: {
        '@solid-multiplatform/platform': 'link:checkout/platform',
        '@solid-multiplatform/renderer': 'link:checkout/renderer',
        'solid-js': '1.9.17',
      },
    }),
    'checkout/platform/package.json': '{}',
    'checkout/renderer/package.json': '{}',
  });
  rmSync(path.join(app.root, 'targets/web'), { recursive: true });
  const calls = path.join(app.root, 'calls');
  writeFileSync(
    path.join(path.dirname(app.env.STUB_DEV), 'corepack'),
    `#!/bin/sh\necho "$*" >> '${calls}'\n`,
  );
  const installs = () =>
    readFileSync(calls, 'utf8')
      .split('\n')
      .filter((line) => line.startsWith('pnpm install'));
  const web = (file) => path.join(app.root, 'targets/web', file);
  assert.equal(app.run('build', 'web').status, 0);
  // What an install left: a lockfile and the copies, which pnpm does not
  // refresh in a hoisted node_modules, and a registry package.
  for (const file of [
    'pnpm-lock.yaml',
    'node_modules/@solid-multiplatform/platform/dist/index.js',
    'node_modules/solid-js/package.json',
  ]) {
    mkdirSync(path.dirname(web(file)), { recursive: true });
    writeFileSync(web(file), '');
  }
  const again = app.run('build', 'web');
  assert.equal(again.status, 0, again.stderr);
  assert.deepEqual(installs(), [
    'pnpm install --no-frozen-lockfile',
    'pnpm install --no-frozen-lockfile',
  ]);
  assert.equal(existsSync(web('node_modules/@solid-multiplatform/platform')), false);
  assert.ok(existsSync(web('node_modules/solid-js/package.json')));
  // An app on archives keeps its lockfile frozen and its install as it is.
  const vendor = stubbedApp(t);
  writeFileSync(
    path.join(path.dirname(vendor.env.STUB_DEV), 'corepack'),
    `#!/bin/sh\necho "$*" >> '${calls}'\n`,
  );
  writeFileSync(path.join(vendor.root, 'targets/web/pnpm-lock.yaml'), '');
  assert.equal(vendor.run('build', 'web').status, 0);
  assert.equal(installs().at(-1), 'pnpm install --frozen-lockfile');
});

test('add target lists the target in a JSON config and creates its project', async (t) => {
  const app = stubbedApp(t, {
    'solid-platform.config.json':
      JSON.stringify(
        { id: 'com.example.demo', name: 'demo-app', targets: ['web'] },
        null,
        2,
      ) + '\n',
  });
  const out = [];
  const add = (...args) =>
    runCli(['add', 'target', ...args], {
      root: app.root,
      out: (line) => out.push(line),
      err: (line) => out.push(line),
    });
  const configFile = path.join(app.root, 'solid-platform.config.json');
  assert.equal(await add('webos'), 0);
  assert.deepEqual(out.splice(0), [
    'Added webos to the targets in solid-platform.config.json.',
    'Created targets/webos. Build it with `solid-platform build webos`.',
  ]);
  assert.deepEqual(JSON.parse(readFileSync(configFile, 'utf8')).targets, [
    'web',
    'webos',
  ]);
  assert.ok(existsSync(path.join(app.root, 'targets/webos/package.json')));
  // Again: nothing to change.
  assert.equal(await add('webos'), 0);
  assert.deepEqual(out.splice(0), [
    'targets/webos exists; it is kept as it is.',
  ]);
  // A config the new target would make invalid is left as it was.
  writeFileSync(
    configFile,
    JSON.stringify({ id: 'com.example.demo', name: 'demo-app', version: '256.0.0', targets: ['web'] }),
  );
  assert.equal(await add('tizen'), 1);
  assert.match(out.splice(0)[0], /^solid-platform\.config\.json: version: /);
  assert.deepEqual(JSON.parse(readFileSync(configFile, 'utf8')).targets, ['web']);
  assert.equal(existsSync(path.join(app.root, 'targets/tizen')), false);
  assert.equal(await add('playstation'), 1);
  assert.match(out.splice(0)[0], /^Unknown target: playstation\. Targets: web, /);
});

test('add target with a config module says what to change in it', async (t) => {
  const app = stubbedApp(t);
  rmSync(path.join(app.root, 'solid-platform.config.json'));
  writeFileSync(
    path.join(app.root, 'solid-platform.config.mjs'),
    "export default { id: 'com.example.demo', name: 'demo-app', targets: ['web', 'tizen'] };\n",
  );
  const err = [];
  const code = await runCli(['add', 'target', 'roku'], {
    root: app.root,
    err: (line) => err.push(line),
  });
  assert.equal(code, 1);
  assert.deepEqual(err, [
    "solid-platform.config.mjs is a module: change its targets to `targets: ['web', 'tizen', 'roku'],` then run `solid-platform add target roku` again.",
  ]);
  assert.equal(existsSync(path.join(app.root, 'targets/roku')), false);
});
