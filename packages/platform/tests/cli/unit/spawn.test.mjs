// How tools are started on each system: Windows command lines for .cmd and
// .bat tools, the JavaScript entries of npm and Corepack, and the errors of a
// tool that cannot start. Windows is simulated: the context's platform and
// `which` say win32, and the test reads the command line the system gets.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { command } from '../../../cli/files.mjs';
import { commandFor } from '../../../cli/spawn.mjs';
import { createContext } from '../../../cli/context.mjs';
import { config, machine } from './helpers.mjs';

const tizenBat = 'C:\\Tizen Studio\\tools\\ide\\bin\\tizen.bat';
const cmdSyntax = /[()[\]%!^"`<>&|;,*?]/;

/**
 * What a program receives from `cmd.exe /d /s /c "<line>"`: /s drops the
 * outer quotes, a caret makes the next character plain, an unescaped space
 * ends the script's path, and the script's arguments are read by the C
 * runtime's rules (CommandLineToArgvW).
 * @param {string} line
 */
function throughCmd(line) {
  assert.ok(line.startsWith('"') && line.endsWith('"'), line);
  const inner = line.slice(1, -1);
  // Nothing is left for cmd to read as syntax: no variable, no pipe, no quote.
  assert.doesNotMatch(inner.replace(/\^./g, ''), cmdSyntax, inner);
  let script = '';
  let i = 0;
  for (; i < inner.length && inner[i] !== ' '; i++)
    script += inner[i] === '^' ? inner[++i] : inner[i];
  return [script, ...cRuntimeArgs(inner.slice(i + 1).replace(/\^(.)/g, '$1'))];
}

/** @param {string} text */
function cRuntimeArgs(text) {
  const args = [];
  let current = '';
  let started = false;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') {
      let n = 0;
      while (text[i] === '\\') (n++, i++);
      current += '\\'.repeat(text[i] === '"' ? Math.floor(n / 2) : n);
      if (text[i] === '"') {
        if (n % 2) current += '"';
        else quoted = !quoted;
      } else i--;
      started = true;
    } else if (text[i] === '"') {
      quoted = !quoted;
      started = true;
    } else if (text[i] === ' ' && !quoted) {
      if (started) args.push(current);
      current = '';
      started = false;
    } else {
      current += text[i];
      started = true;
    }
  }
  if (started) args.push(current);
  return args;
}

const windows = (extra = {}) => ({
  platform: 'win32',
  env: {},
  which: (bin) => (bin === 'tizen' ? tizenBat : null),
  exists: () => false,
  ...extra,
});

test('off Windows a tool starts as named, with its arguments as they are', () => {
  for (const platform of ['linux', 'darwin'])
    assert.deepEqual(
      commandFor('tizen', ['package', 'a b', '100%'], windows({ platform })),
      { file: 'tizen', args: ['package', 'a b', '100%'] },
    );
});

test('on Windows a .bat runs through cmd.exe and every argument arrives intact', () => {
  const args = [
    'package',
    'C:\\Users\\Dev\\my app\\targets\\tizen\\dist',
    'say "hi"',
    '100%',
    '%PATH%',
    'a & b | c',
    'x^y',
    'ends with \\',
    '\\\\server\\share\\',
    '',
    '!delayed!',
    'semi;colon, (parens) [brackets] <angle> `tick` *?',
  ];
  const start = commandFor('tizen', args, windows());
  assert.equal(start.file, 'cmd.exe');
  assert.deepEqual(start.args.slice(0, 3), ['/d', '/s', '/c']);
  assert.equal(start.args.length, 4);
  assert.equal(start.verbatim, true);
  assert.deepEqual(throughCmd(/** @type {string} */ (start.args[3])), [
    tizenBat,
    ...args,
  ]);
  // A path given directly is not looked up; COMSPEC names the shell.
  const direct = commandFor(
    'D:\\tools\\ares.cmd',
    ['x'],
    windows({ env: { ComSpec: 'C:\\Windows\\system32\\cmd.exe' } }),
  );
  assert.equal(direct.file, 'C:\\Windows\\system32\\cmd.exe');
  assert.deepEqual(throughCmd(/** @type {string} */ (direct.args[3])), [
    'D:\\tools\\ares.cmd',
    'x',
  ]);
  // An executable needs no shell.
  assert.deepEqual(
    commandFor('sdb', ['devices'], windows({ which: () => 'C:\\t\\sdb.exe' })),
    { file: 'C:\\t\\sdb.exe', args: ['devices'] },
  );
});

test('on Windows npm and Corepack run their JavaScript entry with this Node', () => {
  const entry = path.join(
    path.dirname(process.execPath),
    'node_modules/corepack/dist/corepack.js',
  );
  assert.deepEqual(
    commandFor(
      'corepack',
      ['pnpm', 'install'],
      windows({ exists: (file) => file === entry }),
    ),
    { file: process.execPath, args: [entry, 'pnpm', 'install'] },
  );
  // Without the entry, the .cmd wrapper on PATH runs through cmd.exe.
  const wrapper = commandFor(
    'corepack',
    ['pnpm'],
    windows({ which: () => 'C:\\nodejs\\corepack.cmd' }),
  );
  assert.equal(wrapper.file, 'cmd.exe');
  assert.deepEqual(throughCmd(/** @type {string} */ (wrapper.args[3])), [
    'C:\\nodejs\\corepack.cmd',
    'pnpm',
  ]);
});

test('package tizen on Windows runs tizen.bat through cmd.exe with the app path intact', async () => {
  const root = 'C:\\Users\\Dev\\living room';
  const seen = [];
  const m = machine({
    root,
    platform: 'win32',
    which: (bin) => (bin === 'tizen' ? tizenBat : null),
    config: config({ signing: { tizen: { profile: 'release' } } }),
    exec: (bin, args, options) => {
      seen.push({ bin, args, verbatim: options.verbatim });
      return { status: 0 };
    },
  });
  assert.equal(await m.cli('package', 'tizen'), 0, m.err.join('\n'));
  assert.equal(seen.length, 1);
  const [call] = seen;
  assert.equal(call.bin, 'cmd.exe');
  assert.equal(call.verbatim, true);
  assert.deepEqual(throughCmd(call.args[3]), [
    tizenBat,
    'package',
    '-t',
    'wgt',
    '-s',
    'release',
    '--',
    path.join(root, 'targets', 'tizen', 'dist'),
  ]);
  assert.match(m.out[0], /^Packaged a signed \.wgt/);
});

test('a tool that cannot start is one line naming it and the doctor command', async () => {
  const m = machine({
    platform: 'win32',
    which: (bin) => (bin === 'tizen' ? tizenBat : null),
    config: config({ signing: { tizen: { profile: 'release' } } }),
    exec: () => ({ status: null, stderr: 'spawnSync cmd.exe ENOENT' }),
  });
  assert.equal(await m.cli('package', 'tizen'), 1);
  assert.deepEqual(m.err, [
    'tizen package could not start (spawnSync cmd.exe ENOENT). Run `solid-platform doctor tizen`.',
  ]);
  // The build pipeline's own tools say the same in one line.
  assert.throws(
    () => command('solid-platform-no-such-tool', [], process.cwd()),
    /^Error: solid-platform-no-such-tool could not start \(ENOENT\)\. Run `solid-platform doctor`\.$/,
  );
});

test('the context starts a long-running tool, reads its lines and stops it', async () => {
  const ctx = createContext({ config: config() });
  const lines = [];
  const tool = ctx.spawn(
    process.execPath,
    [
      '-e',
      "console.log('one'); console.error('two'); setInterval(() => {}, 1000)",
    ],
    { onLine: (line) => lines.push(line) },
  );
  while (lines.length < 2) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(lines.sort(), ['one', 'two']);
  tool.stop();
  assert.deepEqual(await tool.exited, { status: null, reason: 'SIGTERM' });
  tool.stop();
  const ended = ctx.spawn(process.execPath, ['-e', 'process.exit(3)']);
  assert.deepEqual(await ended.exited, { status: 3 });
  const missing = ctx.spawn('solid-platform-no-such-tool', []);
  const { status, reason } = await missing.exited;
  assert.equal(status, null);
  assert.match(reason, /ENOENT/);
});
