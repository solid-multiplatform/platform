// The lab's environment: device variables from the owner's .env (outside the
// repository), the fixed tool paths of this workstation, and redaction of
// everything that could identify a device. Values loaded here are secrets:
// nothing in the lab prints them; every line it prints passes redact().
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_ENV_FILE = '/mnt/ALPH/code/solid-multiplatform/.env';

/** Where leases, state and per-agent scratch live. */
export const labHome = (env = process.env) =>
  env.LAB_HOME || '/var/tmp/smp-lab';

/** `KEY=value` lines, with optional `export` and quotes; comments ignored. */
export function parseEnvFile(text) {
  const vars = {};
  for (const line of text.split(/\r?\n/)) {
    const match =
      /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    let value = match[2];
    const quoted = /^(['"])(.*)\1$/.exec(value);
    if (quoted) value = quoted[2];
    else value = value.replace(/\s+#.*$/, '');
    vars[match[1]] = value;
  }
  return vars;
}

const secrets = new Set();

/** Masks `value` wherever redact() sees it from now on. */
export function addSecret(value) {
  const text = String(value ?? '').trim();
  // Short values (a flag, "0") would mask unrelated text.
  if (text.length >= 4) secrets.add(text);
}

const octet = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
const ipv4 = new RegExp(`\\b${octet}(?:\\.${octet}){3}\\b`, 'g');
const ipv6 =
  /\b(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}\b|(?:\b[0-9a-f]{1,4})?(?::[0-9a-f]{1,4})*::(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4})*)?\b/gi;
const mac = /\b[0-9a-f]{2}(?:[:-][0-9a-f]{2}){5}\b/gi;

/**
 * The text with secrets, IP addresses (loopback and 0.0.0.0 stay) and MAC
 * addresses masked.
 */
export function redact(text) {
  let out = String(text);
  for (const secret of [...secrets].sort((a, b) => b.length - a.length))
    out = out.split(secret).join('<redacted>');
  return out
    .replace(ipv4, (ip) =>
      ip.startsWith('127.') || ip === '0.0.0.0' ? ip : '<ip>',
    )
    .replace(ipv6, (ip) => (ip.length > 3 && /\d/.test(ip) ? '<ip>' : ip))
    .replace(mac, '<mac>');
}

/** Every string inside a JSON-like value, redacted. */
export function redactDeep(value) {
  if (typeof value === 'string') return redact(value);
  if (Array.isArray(value)) return value.map(redactDeep);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, redactDeep(item)]),
    );
  return value;
}

/** The fixed tool locations of the lab workstation. */
export function toolPaths(home = os.homedir()) {
  return {
    node24: path.join(home, '.local/opt/node24/bin'),
    javaHome: '/usr/lib/jvm/java-21-openjdk',
    androidHome: path.join(home, 'Android/Sdk'),
  };
}

/**
 * The environment of the programs a verb runs (builds, emulators, X tools,
 * ssh): the caller's with the fixed tools first on PATH, and nothing from the
 * device file. ANDROID_SERIAL is dropped: adb is always given `-s`.
 */
export function toolEnv(base = process.env, home = os.homedir()) {
  const tools = toolPaths(home);
  const env = { ...base };
  const bins = [tools.node24, path.join(tools.javaHome, 'bin')].filter((dir) =>
    existsSync(dir),
  );
  env.PATH = [...bins, base.PATH ?? ''].join(':');
  env.JAVA_HOME = tools.javaHome;
  env.ANDROID_HOME = tools.androidHome;
  env.ANDROID_SDK_ROOT = tools.androidHome;
  delete env.ANDROID_SERIAL;
  delete env.SMP_DEVICE_ENV_LOADED;
  return env;
}

/**
 * The environment of the verbs (`ctx.env`): the device file's variables, the
 * caller's over them, then the fixed tools. ANDROID_SERIAL in the device file
 * names the owner's physical Android TV; it is kept as
 * SMP_PHYSICAL_ANDROID_SERIAL so adb never picks it by default.
 */
export function loadEnv(base = process.env, home = os.homedir()) {
  const file = base.SMP_DEVICE_ENV || DEFAULT_ENV_FILE;
  const fromFile = existsSync(file)
    ? parseEnvFile(readFileSync(file, 'utf8'))
    : {};
  for (const value of Object.values(fromFile))
    if (!path.isAbsolute(value)) addSecret(value);
  if (fromFile.ANDROID_SERIAL !== undefined) {
    fromFile.SMP_PHYSICAL_ANDROID_SERIAL = fromFile.ANDROID_SERIAL;
    delete fromFile.ANDROID_SERIAL;
  }
  const env = { ...fromFile, ...base, ...toolEnv(base, home) };
  env.SMP_DEVICE_ENV_LOADED = existsSync(file) ? '1' : '0';
  return env;
}
