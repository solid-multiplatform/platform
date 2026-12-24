// Small pieces every lab command shares: option parsing, durations, errors
// with exit codes, child processes, and the human form of a result.
import { spawnSync } from 'node:child_process';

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
export function options(argv, spec) {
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
      if (!Number.isFinite(Number(value)))
        throw fail(`--${name} expects a number`, EXIT.usage);
      opts[name] = Number(value);
    } else if (kind === 'duration') opts[name] = parseDuration(value);
    else if (kind === 'list') (opts[name] ??= []).push(value);
    else opts[name] = value;
  }
  return { opts, rest };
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
