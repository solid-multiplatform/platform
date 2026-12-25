// @ts-check
// How a tool is started on each system. Elsewhere a tool's name or path is
// started as it is. On Windows, Node starts only executables without a
// shell: npm and Corepack (`.cmd` wrappers there) start through their
// JavaScript entries, and a `.cmd` or `.bat` tool (Tizen Studio's `tizen`)
// through `cmd.exe` with every argument quoted for it, so a path with a space
// or a `%` reaches the tool intact.
import { existsSync } from 'node:fs';
import path from 'node:path';

/**
 * @typedef {object} Machine what the start of a tool depends on
 * @property {string} platform `process.platform`
 * @property {Record<string, string | undefined>} env
 * @property {(bin: string) => string | null} which the full path of a tool on PATH
 * @property {(file: string) => boolean} exists
 */

/**
 * @typedef {object} Command what to start
 * @property {string} file
 * @property {string[]} args
 * @property {boolean} [verbatim] `args` are one command line already quoted
 *   for cmd.exe: Node must pass them on as they are (`windowsVerbatimArguments`)
 */

/**
 * The full path of `bin` on PATH, or null. On Windows a name is also tried
 * with the extensions an executable or a wrapper script has there.
 * @param {string} bin
 * @param {Record<string, string | undefined>} env
 * @param {string} platform
 * @returns {string | null}
 */
export function whichOnPath(bin, env, platform) {
  const extensions = platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const dir of (env.PATH ?? env.Path ?? '').split(
    platform === 'win32' ? ';' : path.delimiter,
  ))
    for (const ext of extensions)
      if (dir && existsSync(path.join(dir, bin + ext)))
        return path.join(dir, bin + ext);
  return null;
}

// The characters cmd.exe reads as syntax, as cross-spawn escapes them
// (https://qntm.org/cmd): each gets a caret, quotes included, so cmd never
// enters a quoted span and a `%` never starts a variable name.
const cmdSyntax = /([()\][%!^"`<>&|;, *?])/g;

/**
 * One argument of a cmd.exe command line: quoted for the program's own
 * parser (the C runtime's rules: backslashes before a quote doubled, the
 * quote escaped), then escaped for cmd.exe.
 * @param {string} arg
 */
export function cmdArgument(arg) {
  const quoted = arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1');
  return `"${quoted}"`.replace(cmdSyntax, '^$1');
}

/** The script a `.cmd` or `.bat` runs: the path, escaped for cmd.exe. @param {string} file */
const cmdCommand = (file) => file.replace(cmdSyntax, '^$1');

/** npm and Corepack ship `.cmd` wrappers on Windows; these run their code. */
const nodeEntries = /** @type {Record<string, string>} */ ({
  npm: 'node_modules/npm/bin/npm-cli.js',
  corepack: 'node_modules/corepack/dist/corepack.js',
});

/**
 * What to start for `bin args` on `machine`. Off Windows this is `bin` and
 * `args`. On Windows: npm and Corepack are their JavaScript entries run by
 * this Node; a name is looked up on PATH; a `.cmd` or `.bat` runs through
 * `cmd.exe /d /s /c` with a command line quoted here.
 * @param {string} bin a name or a path
 * @param {string[]} args
 * @param {Machine} machine
 * @returns {Command}
 */
export function commandFor(bin, args, machine) {
  if (machine.platform !== 'win32') return { file: bin, args };
  const entry = Object.hasOwn(nodeEntries, bin)
    ? [
        path.dirname(process.execPath),
        ...(machine.env.PATH ?? machine.env.Path ?? '').split(';'),
      ]
        .filter(Boolean)
        .map((dir) => path.join(dir, /** @type {string} */ (nodeEntries[bin])))
        .find((file) => machine.exists(file))
    : undefined;
  if (entry) return { file: process.execPath, args: [entry, ...args] };
  const file = /[\\/]/.test(bin) ? bin : (machine.which(bin) ?? bin);
  if (!/\.(?:cmd|bat)$/i.test(file)) return { file, args };
  const line = [cmdCommand(file), ...args.map(cmdArgument)].join(' ');
  return {
    file: machine.env.ComSpec ?? machine.env.COMSPEC ?? 'cmd.exe',
    args: ['/d', '/s', '/c', `"${line}"`],
    verbatim: true,
  };
}
