// Small pieces every lab command shares: option parsing, numbers, durations,
// errors with exit codes, child processes, and the human form of a result.
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, openSync, writeSync } from 'node:fs';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Exit codes the lab uses. */
export const EXIT = {
  ok: 0,
  failed: 1,
  usage: 2,
  unsupported: 3,
  busy: 4,
};

/** An Error that lab.mjs turns into exit code `code`; `result` is printed. */
export function fail(message, code = EXIT.failed, result) {
  const error = new Error(message);
  error.exitCode = code;
  if (result !== undefined) error.result = result;
  return error;
}

/** `20m`, `90s`, `1500ms`, `2h` or a bare number of seconds, in ms. */
export function parseDuration(text) {
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h)?$/.exec(String(text).trim());
  if (!match)
    throw fail(`Not a duration: ${text} (use 500ms, 30s, 20m, 1h)`, 2);
  const unit = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 }[match[2] ?? 's'];
  return Math.round(Number(match[1]) * unit);
}

/**
 * Splits `argv` into options and positional arguments. `spec` maps an option
 * name to 'boolean', 'string', 'number', 'duration' or 'list' (repeatable).
 * Unknown `--options` are a usage error.
 */
export function options(argv, spec = {}) {
  const opts = {};
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      rest.push(...argv.slice(i + 1));
      break;
    }
    const match = /^--([a-z][a-z0-9-]*)(?:=(.*))?$/.exec(arg);
    if (!match) {
      rest.push(arg);
      continue;
    }
    const [, name, inline] = match;
    const kind = spec[name];
    if (!kind) throw fail(`Unknown option --${name}`, EXIT.usage);
    if (kind === 'boolean') {
      opts[name] = inline === undefined ? true : inline !== 'false';
      continue;
    }
    const value = inline ?? argv[++i];
    if (value === undefined) throw fail(`--${name} needs a value`, EXIT.usage);
    if (kind === 'number') {
      if (value.trim() === '' || !Number.isFinite(Number(value)))
        throw fail(`--${name} expects a number`, EXIT.usage);
      opts[name] = Number(value);
    } else if (kind === 'duration') opts[name] = parseDuration(value);
    else if (kind === 'list') (opts[name] ??= []).push(value);
    else opts[name] = value;
  }
  return { opts, rest };
}

/** A whole number from an argument, or a usage error naming it. */
export function integer(value, name) {
  if (!/^-?\d+$/.test(String(value ?? '')))
    throw fail(`${name} must be a whole number, not "${value}"`, EXIT.usage);
  return Number(value);
}

/**
 * Whole-number positionals by name: `integers(['1', '2'], ['x', 'y'])` is
 * `[1, 2]`. A name in `defaults` may be left out; any other missing one is a
 * usage error, never NaN.
 */
export function integers(argv, names, defaults = {}) {
  if (argv.length > names.length)
    throw fail(`expected ${names.join(' ')}`, EXIT.usage);
  return names.map((name, i) => integer(argv[i] ?? defaults[name], name));
}

/** A number from `min` to `max`, or a usage error naming it. */
export function number(value, name, min = -Infinity, max = Infinity) {
  const n = Number(value);
  if (value === undefined || value === '' || !Number.isFinite(n))
    throw fail(`${name} must be a number, not "${value}"`, EXIT.usage);
  if (n < min || n > max)
    throw fail(`${name} must be from ${min} to ${max}`, EXIT.usage);
  return n;
}

/** The last `lines` lines of a text, for error messages. */
export const tail = (text, lines = 15) =>
  String(text ?? '')
    .trimEnd()
    .split('\n')
    .slice(-lines)
    .join('\n');

/**
 * Runs a command to its end without blocking the event loop:
 * `{ code, stdout, stderr }`, never rejects. A missing program is code 127, a
 * timeout (default 120 s, 0 for none) kills it and is code 124. `binary`
 * keeps stdout a Buffer; `logFile` gets both streams appended as they come;
 * `input` is written to its standard input.
 */
export function exec(command, args = [], options = {}) {
  const { env, cwd, input, binary = false, timeout = 120_000 } = options;
  return new Promise((resolve) => {
    const child = spawn(command, args, { env, cwd });
    const out = [];
    const err = [];
    const log = options.logFile && openSync(options.logFile, 'a');
    const keep = (list) => (chunk) => {
      list.push(chunk);
      if (log) writeSync(log, chunk);
    };
    let timedOut = false;
    child.stdout.on('data', keep(out));
    child.stderr.on('data', keep(err));
    const timer =
      timeout > 0 &&
      setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, timeout);
    let finished = false;
    const finish = (code, message) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (log) closeSync(log);
      const stdout = Buffer.concat(out);
      resolve({
        code: timedOut ? 124 : code,
        stdout: binary ? stdout : stdout.toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8') || message || '',
      });
    };
    child.once('error', (error) =>
      finish(error.code === 'ENOENT' ? 127 : 126, error.message),
    );
    child.once('close', (code, signal) => finish(code ?? (signal ? 128 : 1)));
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? '');
  });
}

/** `exec` that fails (exit 1) with the end of the output unless it succeeded. */
export async function must(command, args = [], options) {
  const result = await exec(command, args, options);
  if (result.code !== 0)
    throw fail(
      `${command} ${args.slice(0, 3).join(' ')} failed (${result.code}): ${tail(result.stderr || result.stdout, 8)}`,
    );
  return result.stdout;
}

/**
 * Runs a command to completion: `{ code, stdout, stderr }`. `opts.stream`
 * sends the child's output to this process's stderr instead (long builds).
 */
export function run(command, args = [], opts = {}, env = process.env) {
  const result = spawnSync(command, args, {
    cwd: opts.cwd,
    env: opts.env ?? env,
    input: opts.input,
    timeout: opts.timeout,
    maxBuffer: 256 * 1024 * 1024,
    encoding: opts.encoding === 'buffer' ? undefined : 'utf8',
    stdio: opts.stream ? ['ignore', 2, 2] : undefined,
  });
  return {
    code: result.status ?? (result.error ? 127 : 128),
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? (result.error ? String(result.error.message) : ''),
  };
}

const scalar = (value) =>
  value === null || ['string', 'number', 'boolean'].includes(typeof value);

/** A result as `key: value` lines; nested values as compact or indented JSON. */
export function formatHuman(result) {
  if (!result || typeof result !== 'object') return String(result ?? '');
  const lines = [];
  for (const [key, value] of Object.entries(result)) {
    if (value === undefined) continue;
    if (scalar(value)) {
      lines.push(`${key}: ${value}`);
      continue;
    }
    const compact = JSON.stringify(value);
    if (compact.length <= 100) lines.push(`${key}: ${compact}`);
    else
      lines.push(
        `${key}:`,
        JSON.stringify(value, null, 2)
          .split('\n')
          .map((line) => '  ' + line)
          .join('\n'),
      );
  }
  return lines.join('\n');
}
