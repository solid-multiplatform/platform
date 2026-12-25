import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { loadConfig } from './config.mjs';
import { commandFor, whichOnPath } from './spawn.mjs';

export const framework = fileURLToPath(new URL('../', import.meta.url));
export const available = [
  'web',
  'tizen',
  'webos',
  'vizio',
  'ps4',
  'android',
  'roku',
  'android-tv',
  'apple-tv',
  'ios',
  'desktop',
];
export const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
export function write(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, value);
}
export const writeJson = (file, value) =>
  write(file, JSON.stringify(value, null, 2) + '\n');
export function copy(source, dest) {
  mkdirSync(path.dirname(dest), { recursive: true });
  cpSync(source, dest, { recursive: true });
}
export function template(file, values = {}) {
  return readFileSync(
    path.join(framework, 'cli/templates', file),
    'utf8',
  ).replace(/__([A-Z_]+)__/g, (token, name) => values[name] ?? token);
}
export function validateName(name) {
  if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(name) || name.length > 50) {
    throw new Error(
      'Use a lowercase app or plugin name of up to 50 letters, digits and hyphens.',
    );
  }
  return name;
}
export function targets(value, allowed = available) {
  const selected = [...new Set(value.split(','))];
  for (const name of selected)
    if (!allowed.includes(name))
      throw new Error(
        'Unsupported target ' + name + '. Available: ' + allowed.join(', '),
      );
  return selected;
}
export function freshDirectory(dest, populate) {
  if (existsSync(dest)) throw new Error('Destination already exists: ' + dest);
  const parent = path.dirname(dest);
  mkdirSync(parent, { recursive: true });
  const staging = mkdtempSync(path.join(parent, '.solid-init-'));
  try {
    populate(staging);
    renameSync(staging, dest);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}
// Runs a build tool with the terminal as its output, started as the system
// needs it (spawn.mjs). A tool that cannot start is one line naming it.
export function command(bin, args, cwd, env = process.env) {
  const platform = process.platform;
  const start = commandFor(bin, args, {
    platform,
    env,
    which: (name) => whichOnPath(name, env, platform),
    exists: existsSync,
  });
  const p = spawnSync(start.file, start.args, {
    cwd,
    env,
    stdio: 'inherit',
    shell: false,
    windowsVerbatimArguments: start.verbatim ?? false,
  });
  if (p.error)
    throw new Error(
      `${bin} could not start (${p.error.code ?? p.error.message}). Run \`solid-platform doctor\`.`,
    );
  if (p.status !== 0)
    throw Object.assign(
      new Error(bin + ' failed (' + (p.status ?? p.signal) + ')'),
      // Stopped by Ctrl+C or a SIGTERM; 130 is a shell's code for SIGINT.
      {
        signal:
          p.signal === 'SIGINT' || p.signal === 'SIGTERM'
            ? p.signal
            : p.status === 130
              ? 'SIGINT'
              : undefined,
      },
    );
}
// The project's settings: solid-platform.config.{mjs,js,json}, or
// solid-platform.json in apps created before the config file.
export function project(root) {
  return loadConfig(root);
}
