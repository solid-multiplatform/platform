// Helpers of the desktop and Windows targets: option parsing, key names,
// input sequences, the runtime's SOLID_STATS line, PNG sizes, /proc
// readings, the environment an app runs in, running a program and bundling
// an app. The targets (../targets/desktop.mjs, ../targets/windows.mjs) hold
// the sessions.
import path from 'node:path';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';

/**
 * `--name value`, `--name=value`, repeatable values and bare flags.
 * `spec.values` and `spec.lists` name options that take a value; anything
 * else that starts with `--` is a flag. Returns `{ _: positionals, ... }`.
 */
export function options(argv, spec = {}) {
  const values = new Set(spec.values ?? []);
  const lists = new Set(spec.lists ?? []);
  const out = { _: [] };
  for (const name of lists) out[name] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      out._.push(...argv.slice(i + 1));
      break;
    }
    if (!arg.startsWith('--')) {
      out._.push(arg);
      continue;
    }
    const eq = arg.indexOf('=');
    const name = arg.slice(2, eq === -1 ? undefined : eq);
    if (values.has(name) || lists.has(name)) {
      const value = eq === -1 ? argv[++i] : arg.slice(eq + 1);
      if (value === undefined) throw usageError(`--${name} needs a value`);
      if (lists.has(name)) out[name].push(value);
      else out[name] = value;
    } else {
      out[name] = eq === -1 ? true : arg.slice(eq + 1);
    }
  }
  return out;
}

export function usageError(message) {
  return Object.assign(new Error(message), { exitCode: 2 });
}

/** `1280x720` → `{ width: 1280, height: 720 }`. */
export function parseSize(text) {
  const match = /^(\d+)x(\d+)$/.exec(String(text));
  if (!match) throw usageError(`size "${text}" is not WIDTHxHEIGHT`);
  const [width, height] = [Number(match[1]), Number(match[2])];
  if (width < 64 || height < 64 || width > 8192 || height > 8192) {
    throw usageError(`size ${text} is outside 64..8192`);
  }
  return { width, height };
}

/** A whole number from an argument, or a usage error naming it. */
export function integer(value, name) {
  const number = Number(value);
  if (value === undefined || !Number.isInteger(number)) {
    throw usageError(`${name} must be a whole number, not "${value}"`);
  }
  return number;
}

/**
 * Whole-number positionals by name: `integers(['1', '2'], ['x', 'y'])` →
 * `[1, 2]`. A name in `defaults` may be left out; any other missing one is
 * a usage error.
 */
export function integers(argv, names, defaults = {}) {
  return names.map((name, i) => integer(argv[i] ?? defaults[name], name));
}

/** A positive number of seconds from an option, or a usage error. */
export function seconds(value, name, fallback) {
  const number = Number(value ?? fallback);
  if (!(number > 0) || !Number.isFinite(number)) {
    throw usageError(
      `--${name} must be a positive number of seconds, not "${value}"`,
    );
  }
  return number;
}

/**
 * The idle verdict on one SOLID_STATS line covering the window: no frame
 * run, none drawn, and at most one wake of the loop (the repository's own
 * idle checks allow one: packages/host-desktop/tests). A timer that wakes
 * the loop without drawing is scheduling, and fails.
 */
export function idleVerdict(stats) {
  const baseline = { framesDrawn: 0, framesRun: 0, wakeupsAtMost: 1 };
  return {
    baseline,
    pass:
      stats.presents === 0 &&
      stats.frames === 0 &&
      stats.wakeups <= baseline.wakeupsAtMost,
  };
}

/**
 * The Windows idle verdict on one in-guest measurement `{ ms, cpuMs,
 * threads: { tid: context switches } }`. The CI runtime there has no frame
 * counter: a SwiftShader frame costs milliseconds of CPU, so an app that
 * draws cannot stay under 20 ms per second; a timer that only wakes it
 * shows as context switches, of which one is allowed, as on Linux.
 */
export function windowsIdleVerdict({ ms, cpuMs, threads }) {
  const seconds = ms / 1000;
  const wakeups = Object.values(threads ?? {}).reduce((a, b) => a + b, 0);
  const baseline = {
    cpuMsAtMost: Number((20 * seconds).toFixed(1)),
    wakeupsAtMost: 1,
  };
  return {
    cpuMs: Number(cpuMs.toFixed(1)),
    wakeups,
    threadWakeups: threads ?? {},
    baseline,
    pass: cpuMs <= baseline.cpuMsAtMost && wakeups <= baseline.wakeupsAtMost,
  };
}

/** The pid in an X server's lock file (`/tmp/.X<n>-lock`), or undefined. */
export function lockOwner(
  display,
  read = (file) => readFileSync(file, 'utf8'),
) {
  try {
    const pid = Number(read(`/tmp/.X${display}-lock`).trim());
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}

// The lab's key names, then what the platform's focus manager reads them as
// on a desktop keyboard: Escape is Back (Backspace edits text there).
const XKEYS = {
  up: 'Up',
  down: 'Down',
  left: 'Left',
  right: 'Right',
  select: 'Return',
  enter: 'Return',
  ok: 'Return',
  back: 'Escape',
  esc: 'Escape',
  escape: 'Escape',
  space: 'space',
  tab: 'Tab',
  backspace: 'BackSpace',
  delete: 'Delete',
  home: 'Home',
  end: 'End',
  pageup: 'Prior',
  pagedown: 'Next',
  menu: 'Menu',
  play: 'XF86AudioPlay',
  pause: 'XF86AudioPause',
};

/** An X keysym for xdotool: a lab key name, or the name as given (`ctrl+a`, `F5`). */
export function xkey(name) {
  return XKEYS[name.toLowerCase()] ?? name;
}

/** Linux input key names for QEMU (`virsh send-key --codeset linux`). */
const QKEYS = {
  up: 'KEY_UP',
  down: 'KEY_DOWN',
  left: 'KEY_LEFT',
  right: 'KEY_RIGHT',
  select: 'KEY_ENTER',
  enter: 'KEY_ENTER',
  ok: 'KEY_ENTER',
  back: 'KEY_ESC',
  esc: 'KEY_ESC',
  escape: 'KEY_ESC',
  space: 'KEY_SPACE',
  tab: 'KEY_TAB',
  backspace: 'KEY_BACKSPACE',
  delete: 'KEY_DELETE',
  home: 'KEY_HOME',
  end: 'KEY_END',
  pageup: 'KEY_PAGEUP',
  pagedown: 'KEY_PAGEDOWN',
  menu: 'KEY_COMPOSE',
  win: 'KEY_LEFTMETA',
  ctrl: 'KEY_LEFTCTRL',
  alt: 'KEY_LEFTALT',
  shift: 'KEY_LEFTSHIFT',
  f4: 'KEY_F4',
};

/** One key or chord (`ctrl+shift+a`) as the keys QEMU presses together. */
export function qemuChord(name) {
  return name.split('+').map((part) => {
    const known = QKEYS[part.toLowerCase()];
    if (known) return known;
    if (/^[a-z0-9]$/i.test(part)) return `KEY_${part.toUpperCase()}`;
    if (/^KEY_[A-Z0-9_]+$/.test(part)) return part;
    throw usageError(`no QEMU key for "${part}"`);
  });
}

const PLAIN = {
  ' ': 'SPACE',
  '-': 'MINUS',
  '=': 'EQUAL',
  '[': 'LEFTBRACE',
  ']': 'RIGHTBRACE',
  '\\': 'BACKSLASH',
  ';': 'SEMICOLON',
  "'": 'APOSTROPHE',
  '`': 'GRAVE',
  ',': 'COMMA',
  '.': 'DOT',
  '/': 'SLASH',
  '\n': 'ENTER',
  '\t': 'TAB',
};
const SHIFTED = {
  '!': '1',
  '@': '2',
  '#': '3',
  $: '4',
  '%': '5',
  '^': '6',
  '&': '7',
  '*': '8',
  '(': '9',
  ')': '0',
  _: 'MINUS',
  '+': 'EQUAL',
  '{': 'LEFTBRACE',
  '}': 'RIGHTBRACE',
  '|': 'BACKSLASH',
  ':': 'SEMICOLON',
  '"': 'APOSTROPHE',
  '~': 'GRAVE',
  '<': 'COMMA',
  '>': 'DOT',
  '?': 'SLASH',
};

/** The keys that type one character on a US layout, for `virsh send-key`. */
export function qemuKeysFor(char) {
  if (/^[a-z0-9]$/.test(char)) return [`KEY_${char.toUpperCase()}`];
  if (/^[A-Z]$/.test(char)) return ['KEY_LEFTSHIFT', `KEY_${char}`];
  if (PLAIN[char]) return [`KEY_${PLAIN[char]}`];
  if (SHIFTED[char]) return ['KEY_LEFTSHIFT', `KEY_${SHIFTED[char]}`];
  throw usageError(`cannot type ${JSON.stringify(char)} with a US layout`);
}

/**
 * xdotool commands for a drag from (x1, y1) to (x2, y2) over `ms`, one move
 * per 16 ms, relative to `window`: press, moves with sleeps, release.
 */
export function dragArgs(window, x1, y1, x2, y2, ms) {
  const steps = Math.max(2, Math.round(ms / 16));
  const pause = (ms / steps / 1000).toFixed(3);
  const args = ['mousemove', '--window', window, `${x1}`, `${y1}`];
  args.push('mousedown', '1');
  for (let step = 1; step <= steps; step++) {
    const x = Math.round(x1 + ((x2 - x1) * step) / steps);
    const y = Math.round(y1 + ((y2 - y1) * step) / steps);
    args.push('sleep', pause, 'mousemove', '--window', window, `${x}`, `${y}`);
  }
  args.push('mouseup', '1');
  return args;
}

/**
 * xdotool commands that turn the wheel at (x, y): `dy` clicks down (negative
 * up), `dx` clicks right (negative left). X buttons 4/5 and 6/7.
 */
export function wheelArgs(window, x, y, dy, dx = 0) {
  const args = ['mousemove', '--window', window, `${x}`, `${y}`];
  for (const [count, positive, negative] of [
    [dy, '5', '4'],
    [dx, '7', '6'],
  ]) {
    if (count === 0) continue;
    args.push('click', '--repeat', `${Math.abs(count)}`, '--delay', '40');
    args.push(count > 0 ? positive : negative);
  }
  return args;
}

/** The last `SOLID_STATS {json}` line in `text`, parsed; undefined if none. */
export function lastStats(text) {
  const lines = text.split('\n').filter((l) => l.startsWith('SOLID_STATS '));
  const line = lines.at(-1);
  return line === undefined ? undefined : JSON.parse(line.slice(12));
}

/** `perf`'s result from one stats line covering the measured window. */
export function perfResult(stats) {
  const seconds = stats.ms / 1000;
  const interval = stats.intervalMs;
  return {
    seconds: Number(seconds.toFixed(2)),
    frames: stats.presents,
    fps: Number((stats.presents / seconds).toFixed(1)),
    frameTimeMs: interval.count
      ? {
          p50: interval.p50,
          p90: interval.p90,
          p99: interval.p99,
          max: interval.max,
        }
      : null,
    workMs: stats.workMs.count ? stats.workMs : null,
    missedFrames: stats.missed,
    periodMs: stats.periodMs,
    wakeups: stats.wakeups,
  };
}

/** Width and height from a PNG's header, or undefined if it is not one. */
export function pngSize(buffer) {
  const signature = '89504e470d0a1a0a';
  if (buffer.length < 24 || buffer.subarray(0, 8).toString('hex') !== signature)
    return undefined;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

/** Whether `pid` is a live process whose command line contains `name`. */
export function alive(pid, name) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  if (name === undefined) return true;
  try {
    const cmdline = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
    if (readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1][0] === 'Z')
      return false;
    return cmdline.includes(name);
  } catch {
    return false;
  }
}

/** The first X display number from `from` with neither a lock nor a socket. */
export function freeDisplay(from = 90, to = 199, exists = existsSync) {
  for (let n = from; n <= to; n++) {
    if (!exists(`/tmp/.X${n}-lock`) && !exists(`/tmp/.X11-unix/X${n}`))
      return n;
  }
  throw new Error(`no free X display between :${from} and :${to}`);
}

/** `{ "name tid": voluntary context switches }` for every thread of `pid`. */
export function threadSwitches(pid, proc = '/proc') {
  const tasks = `${proc}/${pid}/task`;
  const out = {};
  for (const tid of readdirSync(tasks)) {
    try {
      const status = readFileSync(`${tasks}/${tid}/status`, 'utf8');
      const name = /^Name:\s*(.*)$/m.exec(status)[1];
      out[`${name} ${tid}`] = Number(
        /^voluntary_ctxt_switches:\s*(\d+)/m.exec(status)[1],
      );
    } catch {
      // The thread ended between the listing and the read.
    }
  }
  return out;
}

/** Threads that woke between two `threadSwitches` readings, busiest first. */
export function wokenThreads(before, after, ignore = /^solid-stats /) {
  return Object.entries(after)
    .filter(([thread]) => !ignore.test(thread))
    .map(([thread, count]) => [thread, count - (before[thread] ?? 0)])
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1]);
}

/** `VmRSS` and friends from /proc/<pid>/status, in bytes. */
export function memoryOf(status) {
  const out = {};
  for (const key of ['VmRSS', 'VmHWM', 'RssAnon', 'RssFile', 'VmSwap']) {
    const match = new RegExp(`^${key}:\\s*(\\d+) kB`, 'm').exec(status);
    if (match) out[key] = Number(match[1]) * 1024;
  }
  return out;
}

/**
 * The environment of a program on the lab's display: the owner's display,
 * session bus, Wayland socket and input method are removed, so nothing can
 * reach the real desktop; GL is Mesa's software rasterizer.
 */
export function displayEnvironment(base, display, extra = {}) {
  const env = {};
  for (const [name, value] of Object.entries(base)) {
    if (
      /^(DISPLAY|WAYLAND_DISPLAY|DBUS_SESSION_BUS_ADDRESS|AT_SPI_BUS_ADDRESS|XAUTHORITY|XDG_SESSION_.*|XDG_CURRENT_DESKTOP|DESKTOP_SESSION|SESSION_MANAGER|GTK_MODULES|XMODIFIERS|.*_IM_MODULE)$/.test(
        name,
      )
    )
      continue;
    env[name] = value;
  }
  return {
    ...env,
    DISPLAY: `:${display}`,
    SDL_VIDEODRIVER: 'x11',
    LIBGL_ALWAYS_SOFTWARE: '1',
    // Nothing on the owner's session or system bus.
    DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nonexistent/smp-lab',
    DBUS_SYSTEM_BUS_ADDRESS: 'unix:path=/nonexistent/smp-lab',
    NO_AT_BRIDGE: '1',
    ...extra,
  };
}

/**
 * The entry and assets of an app's `build:desktop` script when it runs the
 * host's bundler (`.../host-desktop/cli/index.mjs build <entry> --out ...
 * --assets <path>...`); undefined otherwise.
 */
export function desktopBuildScript(script) {
  if (typeof script !== 'string') return undefined;
  const words = script.trim().split(/\s+/);
  const at = words.findIndex((w) => /host-desktop\/cli\/index\.mjs$/.test(w));
  if (at === -1 || words[at + 1] !== 'build') return undefined;
  const parsed = options(words.slice(at + 2), {
    values: ['out'],
    lists: ['assets'],
  });
  return {
    entry: parsed._[0],
    assets: parsed.assets,
    bytecode: parsed.bytecode === true,
  };
}

/** The last `lines` lines of a text, for error messages. */
export function tail(text, lines = 15) {
  return text.split('\n').slice(-lines).join('\n');
}

export function fail(message, exitCode = 1) {
  return Object.assign(new Error(message), { exitCode });
}

/**
 * Runs a program to its end: `{ code, stdout, stderr }`, never throws.
 * `options.input` is written to its standard input.
 */
export function exec(command, args, { input, ...options } = {}) {
  return new Promise((resolve) => {
    const child = execFile(
      command,
      args,
      { encoding: 'utf8', maxBuffer: 64 << 20, ...options },
      (error, stdout, stderr) => {
        const code = !error
          ? 0
          : error.code === 'ENOENT'
            ? 127
            : typeof error.code === 'number'
              ? error.code
              : 1;
        resolve({ code, stdout, stderr: stderr || error?.message || '' });
      },
    );
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
  });
}

/** `exec` that throws, with the end of the program's output, unless it succeeded. */
export async function must(command, args, options) {
  const result = await exec(command, args, options);
  if (result.code !== 0) {
    throw fail(
      `${command} ${args.slice(0, 3).join(' ')} failed (${result.code}): ${tail(result.stderr || result.stdout, 8)}`,
    );
  }
  return result.stdout;
}

/**
 * Bundles an app for the desktop runtime with the host's bundler into
 * `out` (emptied first): the entry and assets of the app's `build:desktop`
 * script unless given. `runtime` is needed for `bytecode` only.
 */
export async function bundleApp({
  repoRoot,
  appDir,
  out,
  entry,
  assets = [],
  bytecode,
  runtime,
}) {
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(path.join(appDir, 'package.json'), 'utf8'));
  } catch {
    throw usageError(`${appDir} has no package.json`);
  }
  const script = desktopBuildScript(pkg.scripts?.['build:desktop']);
  entry ??= script?.entry ?? 'src/main.desktop.tsx';
  if (assets.length === 0) assets = script?.assets ?? [];
  rmSync(out, { recursive: true, force: true });
  const built = await exec(
    process.execPath,
    [
      path.join(repoRoot, 'packages/host-desktop/cli/index.mjs'),
      'build',
      entry,
      '--out',
      out,
      ...(bytecode ? ['--bytecode'] : []),
      ...assets.flatMap((asset) => ['--assets', asset]),
    ],
    {
      cwd: appDir,
      env: {
        ...process.env,
        ...(runtime ? { SOLID_DESKTOP_RUNTIME: runtime } : {}),
      },
    },
  );
  if (built.code !== 0) {
    throw fail(`bundling ${entry} failed: ${tail(built.stderr)}`);
  }
  return { script: built.stdout.trim().split('\n').at(-1), entry, assets };
}

/**
 * Visible nodes whose box leaves the viewport, with how far on each side:
 * `[{ id, type, text?, x, y, width, height, outside: { left, top, right, bottom } }]`.
 * Nodes without a box (no position reported) are not judged.
 */
export function overflow(nodes, viewport) {
  const out = [];
  for (const node of nodes) {
    if (!node.visible || node.width === undefined) continue;
    if (node.width <= 0 || node.height <= 0) continue;
    const outside = {
      left: Math.max(0, -node.x),
      top: Math.max(0, -node.y),
      right: Math.max(0, node.x + node.width - viewport.width),
      bottom: Math.max(0, node.y + node.height - viewport.height),
    };
    if (Object.values(outside).some((amount) => amount > 0)) {
      const { id, type, text, x, y, width, height } = node;
      out.push({
        id,
        type,
        ...(text ? { text } : {}),
        x,
        y,
        width,
        height,
        outside,
      });
    }
  }
  return out;
}
