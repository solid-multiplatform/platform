// @ts-check
// What every command and target receives. Tests replace `env`, the start of
// a process (`exec`, `spawn`), `which`, the file checks and the output sinks,
// so nothing in a target reads the machine directly.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { networkInterfaces } from 'node:os';
import { createInterface } from 'node:readline';
import { spawn, spawnSync } from 'node:child_process';
import { loadConfig } from './config.mjs';
import { commandFor, whichOnPath } from './spawn.mjs';

/** An expected failure: printed as one line, never as a stack trace. */
export class CliError extends Error {
  /**
   * @param {string} message
   * @param {number} [exitCode] 1 for usage and build failures, 2 for a command a target does not implement
   */
  constructor(message, exitCode = 1) {
    super(message);
    this.exitCode = exitCode;
  }
}

const secretName = /^(?:ROKU_DEV_|ANDROID_)|PASSWORD|PASSWD|SECRET|TOKEN/i;

/**
 * Removes the values of device and credential variables from a line of
 * output. Commands never print them on purpose; this covers messages that
 * come back from tools and the network stack.
 * @param {Record<string, string | undefined>} env
 * @returns {(text: string) => string}
 */
export function redactor(env) {
  const values = Object.entries(env)
    .filter(([name, value]) => secretName.test(name) && value && value.length >= 3)
    .map(([, value]) => /** @type {string} */ (value))
    .sort((a, b) => b.length - a.length);
  return (text) => {
    let result = String(text);
    for (const value of values) result = result.split(value).join('[hidden]');
    return result;
  };
}

/**
 * Runs a tool to its end: Node's spawnSync.
 * @param {Record<string, string | undefined>} env
 * @param {string} file
 * @param {string[]} args
 * @param {import('./types.d.ts').ExecOptions} options
 * @returns {import('./types.d.ts').ExecResult}
 */
function runTool(env, file, args, options) {
  const result = spawnSync(file, args, {
    cwd: options.cwd,
    env: /** @type {NodeJS.ProcessEnv} */ (env),
    stdio: options.stdio ?? 'pipe',
    encoding: options.binary ? 'buffer' : 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    shell: false,
    windowsVerbatimArguments: options.verbatim ?? false,
  });
  return {
    status: result.error ? null : result.status,
    stdout: result.stdout ?? '',
    stderr: result.error ? result.error.message : (result.stderr ?? ''),
    ...(result.signal && { signal: result.signal }),
  };
}

/**
 * Starts a tool that keeps running (a tunnel to a TV) and reads its output
 * line by line: Node's spawn.
 * @param {Record<string, string | undefined>} env
 * @param {string} file
 * @param {string[]} args
 * @param {import('./types.d.ts').SpawnOptions} options
 * @returns {import('./types.d.ts').RunningTool}
 */
function startTool(env, file, args, options) {
  const child = spawn(file, args, {
    cwd: options.cwd,
    env: /** @type {NodeJS.ProcessEnv} */ (env),
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: false,
    windowsVerbatimArguments: options.verbatim ?? false,
  });
  for (const stream of [child.stdout, child.stderr])
    createInterface({ input: stream }).on('line', (line) =>
      options.onLine?.(line),
    );
  /** @type {Promise<{ status: number | null, reason?: string }>} */
  const exited = new Promise((resolve) => {
    child.once('error', (error) =>
      resolve({ status: null, reason: error.message }),
    );
    child.once('close', (status, signal) =>
      resolve(signal ? { status: null, reason: signal } : { status }),
    );
  });
  return {
    exited,
    stop() {
      if (child.exitCode === null && child.signalCode === null) child.kill();
    },
  };
}

/** The machine's IPv4 addresses on its networks, loopback excluded. */
function networkAddresses() {
  return Object.values(networkInterfaces())
    .flat()
    .filter((entry) => entry?.family === 'IPv4' && !entry.internal)
    .map((entry) => /** @type {{ address: string }} */ (entry).address);
}

/**
 * The context of one command. `exec` and `spawn` start a tool the way the
 * system needs (`commandFor`); an `exec` or `spawn` override replaces only
 * the start of the process, so tests see the command line a system gets.
 * @param {Partial<import('./types.d.ts').TargetContext>} [overrides]
 * @returns {import('./types.d.ts').TargetContext}
 */
export function createContext(overrides = {}) {
  const env = overrides.env ?? process.env;
  const platform = overrides.platform ?? process.platform;
  const root = overrides.root ?? process.cwd();
  const redact = redactor(env);
  const run =
    overrides.exec ??
    ((file, args, options = {}) => runTool(env, file, args, options));
  const start =
    overrides.spawn ??
    ((file, args, options = {}) => startTool(env, file, args, options));
  /** @type {import('./config.d.ts').ResolvedConfig | undefined} */
  let config = overrides.config;
  /** @type {import('./types.d.ts').TargetContext} */
  const ctx = {
    root,
    env,
    platform,
    arch: process.arch,
    nodeVersion: process.versions.node,
    exists: existsSync,
    readdir: (dir) => (existsSync(dir) ? readdirSync(dir) : []),
    readFile: (file) => readFileSync(file, 'utf8'),
    fileSize: (file) => statSync(file, { throwIfNoEntry: false })?.size,
    writeFile(file, data) {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, data);
    },
    which: (bin) => whichOnPath(bin, env, platform),
    networkAddresses,
    ...overrides,
    exec(bin, args, options = {}) {
      const command = commandFor(bin, args, ctx);
      return run(
        command.file,
        command.args,
        command.verbatim ? { ...options, verbatim: true } : options,
      );
    },
    spawn(bin, args, options = {}) {
      const command = commandFor(bin, args, ctx);
      return start(
        command.file,
        command.args,
        command.verbatim ? { ...options, verbatim: true } : options,
      );
    },
    out: (line) => (overrides.out ?? console.log)(redact(line)),
    err: (line) => (overrides.err ?? console.error)(redact(line)),
    get config() {
      return (config ??= loadConfig(root));
    },
  };
  return ctx;
}

/**
 * Runs a tool and returns its text output, or throws one line naming it.
 * @param {import('./types.d.ts').TargetContext} ctx
 * @param {string} bin
 * @param {string[]} args
 * @param {string} what what the tool was doing, for the error
 */
export function run(ctx, bin, args, what) {
  const result = ctx.exec(bin, args);
  if (result.status !== 0)
    throw new CliError(
      `${what} failed: ${String(result.stderr).trim().split('\n').pop() || bin + ' exited with ' + result.status}`,
    );
  return String(result.stdout);
}
