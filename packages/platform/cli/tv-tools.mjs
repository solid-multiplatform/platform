// @ts-check
// The vendors' tools for the browser TVs, found, run and read: Samsung's
// `sdb` and `tizen` CLI (Tizen Studio) and LG's webOS CLI (`ares-*`, a
// dependency of targets/webos). Every call goes through the context's exec
// and spawn, so tests give canned output and no TV is touched.
import path from 'node:path';
import { CliError } from './context.mjs';

/** @typedef {import('./types.d.ts').TargetContext} TargetContext */
/** @typedef {{ serial: string, state: string, name: string, emulator: boolean }} TizenDevice */
/** @typedef {{ name: string, isDefault: boolean, emulator: boolean, profile: string }} WebosDevice */

/** @param {string | Uint8Array} text */
const lastLine = (text) =>
  String(text)
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .pop() ?? '';

/**
 * Runs a vendor tool to its end and returns what it printed, or throws one
 * line: what failed, or that the tool could not start and how to check it.
 * @param {TargetContext} ctx
 * @param {'tizen' | 'webos'} target for `solid-platform doctor <target>`
 * @param {string} name the tool and step, as the user knows them
 * @param {string} file
 * @param {string[]} args
 * @param {import('./types.d.ts').ExecOptions} [options]
 */
export function vendorTool(ctx, target, name, file, args, options = {}) {
  const result = ctx.exec(file, args, options);
  if (result.status === 0) return String(result.stdout);
  if (result.signal)
    throw new CliError(`${name} was stopped (${result.signal}).`);
  if (result.status === null)
    throw new CliError(
      `${name} could not start (${lastLine(result.stderr) || 'no reason given'}). Run \`solid-platform doctor ${target}\`.`,
    );
  const said = lastLine(result.stderr) || lastLine(result.stdout);
  throw new CliError(
    `${name} failed${said ? ': ' + said : ' with exit code ' + result.status}`,
  );
}

// Tizen Studio

/**
 * Tizen Studio's `sdb` or `tizen`: on PATH, else in TIZEN_STUDIO_HOME
 * (`tools/sdb`, `tools/ide/bin/tizen`; `.exe` and `.bat` on Windows).
 * @param {TargetContext} ctx
 * @param {'sdb' | 'tizen'} tool
 * @returns {string | null}
 */
export function findTizenTool(ctx, tool) {
  const onPath = ctx.which(tool);
  if (onPath) return onPath;
  const home = ctx.env.TIZEN_STUDIO_HOME;
  if (!home) return null;
  const file =
    tool === 'sdb'
      ? path.join(home, 'tools', ctx.platform === 'win32' ? 'sdb.exe' : 'sdb')
      : path.join(
          home,
          'tools',
          'ide',
          'bin',
          ctx.platform === 'win32' ? 'tizen.bat' : 'tizen',
        );
  return ctx.exists(file) ? file : null;
}

/** @param {TargetContext} ctx @param {'sdb' | 'tizen'} tool */
export function tizenTool(ctx, tool) {
  const found = findTizenTool(ctx, tool);
  if (!found)
    throw new CliError(
      `Tizen Studio's ${tool} was not found. Install Tizen Studio, then add its ${tool === 'sdb' ? 'tools' : 'tools/ide/bin'} directory to PATH or set TIZEN_STUDIO_HOME to the Tizen Studio directory; \`solid-platform doctor tizen\` checks it.`,
    );
  return found;
}

/**
 * Reads `sdb devices`: a serial, a state and the device's name per line.
 * @param {string} text
 * @returns {TizenDevice[]}
 */
export function parseSdbDevices(text) {
  /** @type {TizenDevice[]} */
  const devices = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (
      !trimmed ||
      /^List of devices/i.test(trimmed) ||
      trimmed.startsWith('*')
    )
      continue;
    const [serial, state, ...name] = trimmed.split(/\s+/);
    if (!serial || !state) continue;
    devices.push({
      serial,
      state,
      name: name.join(' '),
      emulator: serial.startsWith('emulator-'),
    });
  }
  return devices;
}

/**
 * The device to use: the one `--device` names (a serial or a name), else the
 * only connected one. More than one needs `--device`.
 * @param {TizenDevice[]} devices
 * @param {string | undefined} requested
 */
export function selectTizenDevice(devices, requested) {
  if (requested) {
    const chosen = devices.find(
      (d) => d.serial === requested || d.name === requested,
    );
    if (!chosen)
      throw new CliError(
        `Tizen device ${requested} is not connected. Run \`solid-platform devices tizen\`.`,
      );
    if (chosen.state !== 'device')
      throw new CliError(
        `Tizen device ${requested} is ${chosen.state}, not ready.`,
      );
    return chosen;
  }
  const ready = devices.filter((d) => d.state === 'device');
  if (ready.length === 1) return /** @type {TizenDevice} */ (ready[0]);
  if (!ready.length)
    throw new CliError(
      'No Samsung TV or Tizen emulator is connected. Connect a TV in developer mode with `sdb connect <address>`, then run `solid-platform devices tizen`.',
    );
  throw new CliError(
    `${ready.length} Tizen devices are connected. Choose one with --device <serial>; \`solid-platform devices tizen\` lists them.`,
  );
}

/** @param {TargetContext} ctx */
export function tizenDevices(ctx) {
  return parseSdbDevices(
    vendorTool(ctx, 'tizen', 'sdb devices', tizenTool(ctx, 'sdb'), ['devices']),
  );
}

/**
 * The inspector port of an app that `sdb shell 0 debug` started in debug
 * mode. Samsung's Web Inspector tool (Wits, lib/appLaunchHelper.js) reads it
 * the same way from a line such as `... port: 34567`.
 * @param {string} text
 * @returns {number | undefined}
 */
export function parseDebugPort(text) {
  const port = /port.*:\s+(\d+)/.exec(text)?.[1];
  return port === undefined ? undefined : Number(port);
}

// webOS

/**
 * The script of an `ares-*` tool in targets/webos, run by this Node: the
 * webOS CLI is a JavaScript package, so no `.cmd` wrapper is involved on
 * Windows.
 * @param {TargetContext} ctx
 * @param {string} tool `ares-install`, `ares-launch`, ...
 * @returns {string}
 */
export function aresScript(ctx, tool) {
  const dir = path.join(
    ctx.root,
    'targets/webos/node_modules/@webos-tools/cli',
  );
  /** @type {Record<string, string> | undefined} */
  let bins;
  try {
    bins = JSON.parse(ctx.readFile(path.join(dir, 'package.json'))).bin;
  } catch {
    // Not installed yet: the message below says how to install it.
  }
  const script = bins?.[tool];
  if (!script)
    throw new CliError(
      `${tool} is not installed in targets/webos. LG's webOS CLI is a dependency of that project: run \`solid-platform build webos\` to install it.`,
    );
  return path.join(dir, script);
}

/**
 * Whether targets/webos has LG's CLI with `tool`.
 * @param {TargetContext} ctx
 * @param {string} [tool]
 */
export function aresInstalled(ctx, tool = 'ares-setup-device') {
  try {
    aresScript(ctx, tool);
    return true;
  } catch {
    return false;
  }
}

/**
 * Runs an `ares-*` tool to its end in targets/webos.
 * @param {TargetContext} ctx
 * @param {string} tool
 * @param {string[]} args
 * @param {import('./types.d.ts').ExecOptions} [options]
 */
export function ares(ctx, tool, args, options = {}) {
  return vendorTool(
    ctx,
    'webos',
    tool,
    process.execPath,
    [aresScript(ctx, tool), ...args],
    { cwd: path.join(ctx.root, 'targets/webos'), ...options },
  );
}

/**
 * Reads `ares-setup-device --listfull`, the devices LG's CLI knows. The entry
 * named `emulator` comes with the CLI and cannot be removed.
 * @param {string} text
 * @returns {WebosDevice[]}
 */
export function parseAresDevices(text) {
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  /** @type {unknown} */
  let list;
  try {
    list = JSON.parse(text.slice(start, end + 1));
  } catch {
    // Reported below.
  }
  if (start < 0 || !Array.isArray(list))
    throw new CliError(
      'ares-setup-device printed no device list: ' +
        (lastLine(text) || '(nothing)'),
    );
  return list.map((/** @type {Record<string, unknown>} */ entry) => ({
    name: String(entry.name),
    isDefault: entry.default === true,
    emulator: entry.name === 'emulator',
    profile: String(entry.profile ?? ''),
  }));
}

/**
 * The device to use: the one `--device` names, else the only TV set up, else
 * the TV marked default among several. The emulator is used only by name.
 * @param {WebosDevice[]} devices
 * @param {string | undefined} requested
 */
export function selectWebosDevice(devices, requested) {
  if (requested) {
    const chosen = devices.find((d) => d.name === requested);
    if (!chosen)
      throw new CliError(
        `No webOS device is named ${requested}. Run \`solid-platform devices webos\`.`,
      );
    return chosen;
  }
  const tvs = devices.filter((d) => !d.emulator);
  if (tvs.length === 1) return /** @type {WebosDevice} */ (tvs[0]);
  const preferred = tvs.find((d) => d.isDefault);
  if (preferred) return preferred;
  if (!tvs.length)
    throw new CliError(
      'No webOS TV is set up. Add one with LG\'s `ares-setup-device` (see "Run on a TV" in docs/targets/browser-tv.md), or use the webOS TV emulator with --device emulator.',
    );
  throw new CliError(
    `${tvs.length} webOS TVs are set up (${tvs.map((d) => d.name).join(', ')}). Choose one with --device <name>, or make one the default with \`ares-setup-device --default <name>\`.`,
  );
}

/** @param {TargetContext} ctx */
export function webosDevices(ctx) {
  return parseAresDevices(ares(ctx, 'ares-setup-device', ['--listfull']));
}

/**
 * The inspector's address in a line `ares-inspect` prints
 * (`Application Debugging - http://localhost:41234/devtools/...`).
 * @param {string} line
 * @returns {string | undefined} `http://host:port`
 */
export function parseInspectorOrigin(line) {
  const url = /\bhttps?:\/\/[^\s/]+:\d+/.exec(line)?.[0];
  return url && new URL(url).origin;
}
