// A machine made of plain data for CLI tests: environment, tools on PATH,
// files and tool results all come from the test, never from this computer.
import path from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { validateConfig } from '../../../cli/config.mjs';
import { runCli } from '../../../cli/cli.mjs';
import { createContext } from '../../../cli/context.mjs';

export const allTargets = [
  'web',
  'tizen',
  'webos',
  'vizio',
  'ps4',
  'roku',
  'android',
  'android-tv',
  'ios',
  'apple-tv',
  'desktop',
];

export const config = (overrides = {}) =>
  validateConfig(
    {
      id: 'com.example.demo',
      name: 'demo-app',
      version: '1.2.3',
      targets: allTargets,
      ...overrides,
    },
    'solid-platform.config.json',
  );

// LG's webOS CLI as a build installs it in targets/webos.
const aresDir = '/app/targets/webos/node_modules/@webos-tools/cli';
export const aresTools = [
  'ares-package',
  'ares-setup-device',
  'ares-install',
  'ares-launch',
  'ares-inspect',
];
/** The script of an `ares-*` tool, which the CLI runs with this Node. */
export const aresBin = (tool) => `${aresDir}/bin/${tool}.js`;
/** `texts` of a machine on which a build has installed LG's CLI. */
export const aresInstalled = {
  [aresDir + '/package.json']: JSON.stringify({
    name: '@webos-tools/cli',
    bin: Object.fromEntries(aresTools.map((t) => [t, `bin/${t}.js`])),
  }),
};

/**
 * @param {object} [machine]
 * @param {Record<string, string>} [machine.env]
 * @param {string[]} [machine.tools] names `which` finds
 * @param {string[]} [machine.files] paths that exist
 * @param {Record<string, string>} [machine.texts] what `readFile` returns per path
 * @param {Record<string, string[]>} [machine.dirs] directory listings
 * @param {(bin: string, args: string[], options: object) => object | undefined} [machine.exec]
 * @param {(bin: string, args: string[], options: object) => object | undefined} [machine.spawned]
 *   a tool started with `spawn`: its handle, or nothing for one that ends at once with exit code 1
 */
export function machine({
  env = {},
  tools = ['corepack'],
  files = [],
  texts = {},
  dirs = {},
  exec,
  spawned,
  ...rest
} = {}) {
  const out = [];
  const err = [];
  const calls = [];
  const overrides = {
    root: '/app',
    env,
    platform: 'linux',
    arch: 'x64',
    nodeVersion: '24.15.0',
    config: config(),
    which: (bin) => (tools.includes(bin) ? '/usr/bin/' + bin : null),
    // Addresses from the documentation range, never this machine's.
    networkAddresses: () => ['192.0.2.20'],
    exists: (file) =>
      files.includes(file) ||
      Object.hasOwn(dirs, file) ||
      Object.hasOwn(texts, file),
    readdir: (dir) => dirs[dir] ?? [],
    readFile: (file) => texts[file] ?? '',
    fileSize: () => undefined,
    writeFile: () => {},
    exec(bin, args, options = {}) {
      calls.push([bin, ...args]);
      const result = exec?.(bin, args, options);
      if (result) return { status: 0, stdout: '', stderr: '', ...result };
      if (bin === 'corepack' && args.join(' ') === 'pnpm --version')
        return { status: 0, stdout: '10.33.4\n', stderr: '' };
      return { status: 1, stdout: '', stderr: bin + ': not available' };
    },
    spawn(bin, args, options = {}) {
      calls.push(['spawn', bin, ...args]);
      return (
        spawned?.(bin, args, options) ?? {
          exited: Promise.resolve({ status: 1 }),
          stop() {},
        }
      );
    },
    out: (line) => out.push(String(line)),
    err: (line) => err.push(String(line)),
    buildProject: (_root, target, options) =>
      calls.push(['build', target, options]),
    ...rest,
  };
  return {
    out,
    err,
    calls,
    overrides,
    /** Everything printed, for assertions about what must never appear. */
    text: () => [...out, ...err].join('\n'),
    cli: (...argv) => runCli(argv, overrides),
    ctx: () => createContext(overrides),
  };
}

/** A real directory for tests that read or write files. */
export function scratch(t, files = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'solid-cli-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), content);
  }
  return root;
}

export const java21 = (bin, args) =>
  args[0] === '-version' && bin.endsWith('java')
    ? { stderr: 'openjdk version "21.0.5" 2024-10-15\n' }
    : undefined;

// Serials here are made up; the address is from the documentation range.
export const adbListing = `List of devices attached
emulator-5554          device product:sdk_gphone64_x86_64 model:sdk_gphone64_x86_64 device:emu64xa transport_id:1
R58M00EXAMPLE          device usb:1-4 product:beyond1 model:SM_G973F device:beyond1 transport_id:2
192.0.2.10:5555        offline product:tv model:Example_TV device:tv transport_id:3
0A1B2C3D4E             unauthorized usb:1-5 transport_id:4

`;

export const cliMain = fileURLToPath(
  new URL('../../../cli/main.mjs', import.meta.url),
);

/**
 * A real app directory whose builds run no tool: the `corepack` first on
 * PATH does nothing, except that a Vite dev server (`pnpm exec vite
 * --config ...`, no `build`) touches $STUB_DEV and waits as one does. `run`
 * starts the real CLI in the app. POSIX only.
 */
export function stubbedApp(t, files = {}) {
  const root = scratch(t, {
    'solid-platform.config.json': JSON.stringify({
      id: 'com.example.demo',
      name: 'demo-app',
      targets: ['web', 'webos'],
    }),
    'package.json': JSON.stringify({
      dependencies: {
        '@solid-multiplatform/platform': 'file:vendor/p.tgz',
        '@solid-multiplatform/renderer': 'file:vendor/r.tgz',
        'solid-js': '1.9.17',
      },
    }),
    'src/app.tsx': 'export default function App() {\n  return null;\n}\n',
    'targets/web/package.json': '{ "name": "web-host" }\n',
    ...files,
  });
  const bin = mkdtempSync(path.join(tmpdir(), 'solid-cli-bin-'));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  writeFileSync(
    path.join(bin, 'corepack'),
    '#!/bin/sh\nif [ "$3 $4" = "vite --config" ]; then : > "$STUB_DEV"; exec sleep 60; fi\n',
  );
  chmodSync(path.join(bin, 'corepack'), 0o755);
  const env = {
    ...process.env,
    PATH: bin + path.delimiter + process.env.PATH,
    STUB_DEV: path.join(bin, 'dev-started'),
  };
  return {
    root,
    env,
    run: (...args) =>
      spawnSync(process.execPath, [cliMain, ...args], {
        cwd: root,
        env,
        encoding: 'utf8',
      }),
  };
}
