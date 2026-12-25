// The Linux desktop target: the solid-desktop runtime (Hermes, SDL3, GL) on
// a private Xvfb display with openbox, one display per agent. Nothing here
// touches the owner's session: every X program gets DISPLAY=:<lab display>
// and none of the session's buses (../lib/desktop.mjs displayEnvironment).
// GL is Mesa's software rasterizer, so frame times compare only with other
// runs here.
//
// State lives in ctx.scratch: session.json (display, window manager, the
// running app), installed.json (what launch runs), app.log (the app's
// stdout and stderr, with the runtime's SOLID_STATS lines).
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {
  EXIT,
  exec,
  fail,
  integer,
  integers,
  must,
  number,
  options,
  sleep,
  tail,
} from '../lib/cli.mjs';
import * as lib from '../lib/desktop.mjs';
import { toolEnv } from '../lib/env.mjs';
import { pngSize } from '../lib/png.mjs';

// Hermes (static_h at the CI commit), built: HERMES_SRC and HERMES_BUILD win.
const HERMES = '/mnt/ALPH/code/solid-multiplatform/sources';
const hermes = (env, name, fallback) =>
  env[name] ?? path.join(HERMES, fallback);
// What every program here starts from: the tools, none of the device file.
const BASE = toolEnv(process.env);
const usage = (message) => fail(message, EXIT.usage);
/** Seconds from an option: a positive number (default `fallback`). */
const seconds = (value, name, fallback) =>
  number(value ?? fallback, `--${name}`, 0.001);

const paths = (ctx) => ({
  session: path.join(ctx.scratch, 'session.json'),
  installed: path.join(ctx.scratch, 'installed.json'),
  appLog: path.join(ctx.scratch, 'app.log'),
  xLog: path.join(ctx.scratch, 'xvfb.log'),
  wmLog: path.join(ctx.scratch, 'openbox.log'),
  rc: path.join(ctx.scratch, 'openbox-rc.xml'),
  home: path.join(ctx.scratch, 'home'),
});

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

/** The environment X tools run in: the lab display only. */
const xenv = (session) => lib.displayEnvironment(BASE, session.display);

/** The live session, or an error that says how to get one. */
function requireSession(ctx) {
  const session = readJson(paths(ctx).session);
  if (!session || !lib.alive(session.xvfb, 'Xvfb')) {
    throw fail(
      `no lab display for agent "${ctx.agent}": run "lab desktop up" first, with the same LAB_AGENT for every verb`,
    );
  }
  return session;
}

/** The session with a running app and its window. */
function requireApp(ctx) {
  const session = requireSession(ctx);
  if (!session.app || !lib.alive(session.app.pid, 'solid-desktop')) {
    throw fail('no app is running: run "lab desktop launch" first');
  }
  return session;
}

function saveSession(ctx, session) {
  writeFileSync(paths(ctx).session, JSON.stringify(session, null, 2));
}

async function geometry(session, window) {
  const text = await must('xdotool', ['getwindowgeometry', '--shell', window], {
    env: xenv(session),
  });
  const fields = Object.fromEntries(
    text
      .split('\n')
      .filter((line) => line.includes('='))
      .map((line) => line.split('=')),
  );
  return {
    x: Number(fields.X),
    y: Number(fields.Y),
    width: Number(fields.WIDTH),
    height: Number(fields.HEIGHT),
  };
}

/** Text appended to a file since byte `from`. */
function readFrom(file, from) {
  const size = statSync(file).size;
  if (size <= from) return '';
  const buffer = Buffer.alloc(size - from);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, buffer, 0, buffer.length, from);
  } finally {
    closeSync(fd);
  }
  return buffer.toString('utf8');
}

/**
 * Asks the runtime for its counters (SIGUSR1) and returns the SOLID_STATS
 * line it prints: what happened since the previous line, which this one
 * starts again. The signal goes to the runtime's stats thread; the loop is
 * not woken.
 */
async function stats(ctx, session) {
  const { app } = session;
  if (!app.stats) {
    throw fail(
      'this runtime has no SOLID_DESKTOP_STATS support (it would end on SIGUSR1): run "lab desktop build" to build one from this checkout',
    );
  }
  const log = paths(ctx).appLog;
  const from = statSync(log).size;
  process.kill(app.pid, 'SIGUSR1');
  for (let waited = 0; waited < 3000; waited += 20) {
    await sleep(20);
    const found = lib.lastStats(readFrom(log, from));
    if (found) return found;
  }
  throw fail('the runtime printed no SOLID_STATS line within 3 s of SIGUSR1');
}

/**
 * Waits until the scene draws nothing for `quietMs` (and, with `firstDraw`,
 * has drawn at least once since the app started; with `wakeups`, the loop
 * did not wake either). Returns whether it did within `timeoutMs`.
 */
async function settle(
  ctx,
  session,
  { firstDraw = false, wakeups = false, timeoutMs = 8000 } = {},
) {
  const quietMs = 300;
  const started = Date.now();
  let drawn = (await stats(ctx, session)).presents;
  while (Date.now() - started < timeoutMs) {
    await sleep(quietMs);
    const window = await stats(ctx, session);
    const quiet = window.presents === 0 && (!wakeups || window.wakeups === 0);
    if ((drawn > 0 || !firstDraw) && quiet) {
      return { settled: true, waitedMs: Date.now() - started };
    }
    drawn += window.presents;
  }
  return { settled: false, waitedMs: Date.now() - started };
}

async function focus(session) {
  await exec('xdotool', ['windowfocus', '--sync', session.app.window], {
    env: xenv(session),
    timeout: 3000,
  });
}

const OPENBOX_RC = `<?xml version="1.0" encoding="UTF-8"?>
<!-- The lab's window manager: no key or mouse bindings of its own (every key
     reaches the app), no decorations, every window at the top left. -->
<openbox_config xmlns="http://openbox.org/3.4/rc">
  <focus><focusNew>yes</focusNew><followMouse>no</followMouse></focus>
  <placement><policy>Smart</policy></placement>
  <theme><keepBorder>no</keepBorder></theme>
  <desktops><number>1</number></desktops>
  <applications>
    <application class="*">
      <decor>no</decor>
      <position force="yes"><x>0</x><y>0</y></position>
      <focus>yes</focus>
    </application>
  </applications>
</openbox_config>
`;

/**
 * Starts Xvfb on the first free display from :90; `{ display, pid }`. Two
 * agents can pick the same free number at once: the display is ours only
 * when its lock file holds our server's pid (the other server exits).
 */
async function startDisplay(ctx, size) {
  // Newer Xvfb gives its RandR output a size of its own (1280 x 1024) unless
  // told, and SDL takes a display's bounds from RandR: the runtime would fit
  // its window to that instead of the screen.
  const crtcs = spawnSync('Xvfb', ['-help'], {
    encoding: 'utf8',
  }).stderr?.includes('-crtcs')
    ? ['-crtcs', `1@${size.width}x${size.height}`]
    : [];
  let from = 90;
  for (let attempt = 0; attempt < 10; attempt++) {
    const display = lib.freeDisplay(from);
    from = display + 1;
    const out = openSync(paths(ctx).xLog, 'a');
    const child = spawn(
      'Xvfb',
      [
        `:${display}`,
        '-screen',
        '0',
        `${size.width}x${size.height}x24`,
        '-nolisten',
        'tcp',
        '-noreset',
        ...crtcs,
      ],
      { detached: true, stdio: ['ignore', out, out] },
    );
    closeSync(out);
    let exited = false;
    child.once('exit', () => (exited = true));
    child.once('error', () => (exited = true));
    child.unref();
    for (let waited = 0; waited < 5000 && !exited; waited += 50) {
      const owner = lib.lockOwner(display);
      if (owner === child.pid && existsSync(`/tmp/.X11-unix/X${display}`)) {
        return { display, pid: child.pid };
      }
      // Another agent's server holds it: ours is exiting.
      if (owner !== undefined && owner !== child.pid) break;
      await sleep(50);
    }
    // Another agent took this display first: try the next one.
    if (!exited) child.kill();
  }
  throw fail(
    `Xvfb did not start: ${tail(readFileSync(paths(ctx).xLog, 'utf8'))}`,
  );
}

async function startWindowManager(ctx, display) {
  const files = paths(ctx);
  writeFileSync(files.rc, OPENBOX_RC);
  mkdirSync(path.join(files.home, 'config'), { recursive: true });
  const env = lib.displayEnvironment(BASE, display, {
    HOME: files.home,
    XDG_CONFIG_HOME: path.join(files.home, 'config'),
  });
  const out = openSync(files.wmLog, 'a');
  const child = spawn('openbox', ['--sm-disable', '--config-file', files.rc], {
    detached: true,
    stdio: ['ignore', out, out],
    env,
  });
  closeSync(out);
  let exited = false;
  child.once('exit', () => (exited = true));
  child.unref();
  for (let waited = 0; waited < 5000 && !exited; waited += 100) {
    const check = await exec('xprop', ['-root', '_NET_SUPPORTING_WM_CHECK'], {
      env,
    });
    if (check.stdout.includes('window id') && !exited) return child.pid;
    await sleep(100);
  }
  throw fail(
    `openbox did not start: ${tail(readFileSync(files.wmLog, 'utf8'))}`,
  );
}

/** SIGTERM, then SIGKILL after `ms`: how it ended, or undefined if it was not running. */
async function stopProcess(pid, name, ms = 5000) {
  if (!lib.alive(pid, name)) return undefined;
  process.kill(pid, 'SIGTERM');
  for (let waited = 0; waited < ms; waited += 50) {
    if (!lib.alive(pid, name)) return 'SIGTERM';
    await sleep(50);
  }
  process.kill(pid, 'SIGKILL');
  return 'SIGKILL';
}

const LAUNCHER = [
  '/usr/libexec/at-spi-bus-launcher',
  '/usr/lib/at-spi-bus-launcher',
  '/usr/lib/at-spi2-core/at-spi-bus-launcher',
].find((file) => existsSync(file));
const REGISTRY = [
  '/usr/libexec/at-spi2-registryd',
  '/usr/lib/at-spi2-registryd',
  '/usr/lib/at-spi2-core/at-spi2-registryd',
].find((file) => existsSync(file));

/** busctl on one bus, JSON out. */
async function busctl(address, ...args) {
  const out = await must(
    'busctl',
    [`--address=${address}`, '--json=short', ...args],
    { env: BASE, timeout: 20_000 },
  );
  return out ? JSON.parse(out) : null;
}

/**
 * A session bus of the lab's own, with the accessibility bus and its
 * registry, accessibility switched on: the app's AT-SPI tree is what "tree"
 * reads. Nothing of the owner's buses. Leaves `session.bus` unset where
 * AT-SPI is missing; records each process in it as it starts, so that
 * "down" ends them when a later step fails.
 */
async function startBuses(ctx, session) {
  const display = session.display;
  if (!LAUNCHER || !REGISTRY) return;
  for (const tool of ['dbus-daemon', 'busctl']) {
    if ((await exec('sh', ['-c', `command -v ${tool}`], { env: BASE })).code)
      return;
  }
  const dir = path.join(ctx.scratch, 'bus');
  const services = path.join(dir, 'services');
  const runtimeDir = path.join(ctx.scratch, 'run');
  mkdirSync(services, { recursive: true });
  mkdirSync(runtimeDir, { recursive: true });
  chmodSync(runtimeDir, 0o700);
  const address = `unix:path=${dir}/session`;
  // A socket left by a bus that is gone would pass for the new one.
  rmSync(`${dir}/session`, { force: true });
  writeFileSync(
    path.join(services, 'org.a11y.Bus.service'),
    `[D-BUS Service]\nName=org.a11y.Bus\nExec=${LAUNCHER}\n`,
  );
  writeFileSync(
    path.join(dir, 'session.conf'),
    `<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN"
 "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig>
  <type>session</type>
  <listen>${address}</listen>
  <servicedir>${services}</servicedir>
  <policy context="default">
    <allow send_destination="*" eavesdrop="true"/>
    <allow eavesdrop="true"/>
    <allow own="*"/>
  </policy>
</busconfig>
`,
  );
  const env = lib.displayEnvironment(BASE, display, {
    HOME: paths(ctx).home,
    XDG_RUNTIME_DIR: runtimeDir,
    DBUS_SESSION_BUS_ADDRESS: address,
    GSETTINGS_BACKEND: 'memory',
  });
  const log = openSync(path.join(dir, 'bus.log'), 'a');
  // Its own process group: the launcher it activates, and the bus that
  // starts, end with it (down kills the group).
  const daemon = spawn(
    'dbus-daemon',
    [`--config-file=${path.join(dir, 'session.conf')}`, '--nofork'],
    { detached: true, stdio: ['ignore', log, log], env },
  );
  daemon.unref();
  const bus = (session.bus = { address, daemon: daemon.pid });
  saveSession(ctx, session);
  for (let waited = 0; waited < 5000; waited += 50) {
    if (existsSync(`${dir}/session`)) break;
    if (!lib.alive(daemon.pid, 'dbus-daemon')) {
      throw fail(
        `dbus-daemon did not start: ${tail(readFileSync(path.join(dir, 'bus.log'), 'utf8'))}`,
      );
    }
    await sleep(50);
  }
  bus.a11y = (
    await busctl(
      address,
      'call',
      'org.a11y.Bus',
      '/org/a11y/bus',
      'org.a11y.Bus',
      'GetAddress',
    )
  ).data[0];
  const registry = spawn(REGISTRY, [], {
    detached: true,
    stdio: ['ignore', log, log],
    env: { ...env, AT_SPI_BUS_ADDRESS: bus.a11y },
  });
  registry.unref();
  closeSync(log);
  bus.registry = registry.pid;
  saveSession(ctx, session);
  let registered = false;
  for (let waited = 0; waited < 5000 && !registered; waited += 100) {
    const owner = await busctl(
      bus.a11y,
      'call',
      'org.freedesktop.DBus',
      '/org/freedesktop/DBus',
      'org.freedesktop.DBus',
      'NameHasOwner',
      's',
      'org.a11y.atspi.Registry',
    );
    registered = owner.data[0] === true;
    if (!registered) await sleep(100);
  }
  if (!registered) {
    throw fail(
      `at-spi2-registryd did not register within 5 s (see ${path.join(dir, 'bus.log')}); "up --no-a11y" goes without "tree"`,
    );
  }
  // Assistive technology is "running": the app builds its tree.
  await busctl(
    address,
    'set-property',
    'org.a11y.Bus',
    '/org/a11y/bus',
    'org.a11y.Status',
    'IsEnabled',
    'b',
    'true',
  );
}

function stopGroup(pid) {
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    // Already gone.
  }
}

async function stopApp(ctx, session) {
  const { app } = session;
  if (!app) return { stopped: false };
  const log = paths(ctx).appLog;
  const from = existsSync(log) ? statSync(log).size : 0;
  // SDL turns SIGTERM into a close request, as the window's close button.
  const how = await stopProcess(app.pid, 'solid-desktop');
  // The runtime prints its last stats line as it exits.
  const final = how && existsSync(log) && lib.lastStats(readFrom(log, from));
  delete session.app;
  saveSession(ctx, session);
  return {
    stopped: how !== undefined,
    pid: app.pid,
    ...(how ? { signal: how } : {}),
    ...(final ? { finalStats: final } : {}),
  };
}

async function down(ctx) {
  const session = readJson(paths(ctx).session);
  if (!session) return { down: true, wasUp: false };
  const app = session.app ? await stopApp(ctx, session) : undefined;
  if (session.bus) {
    stopGroup(session.bus.registry);
    stopGroup(session.bus.daemon);
  }
  await stopProcess(session.wm, 'openbox');
  await stopProcess(session.xvfb, 'Xvfb');
  rmSync(paths(ctx).session, { force: true });
  return { down: true, wasUp: true, display: `:${session.display}`, app };
}

async function status(ctx) {
  const session = readJson(paths(ctx).session);
  const installed = readJson(paths(ctx).installed);
  if (!session || !lib.alive(session.xvfb, 'Xvfb')) {
    return { up: false, agent: ctx.agent, installed };
  }
  const result = {
    up: true,
    agent: ctx.agent,
    display: `:${session.display}`,
    width: session.width,
    height: session.height,
    scale: session.scale,
    windowManager: lib.alive(session.wm, 'openbox'),
    accessibility: session.bus ? 'lab session bus with AT-SPI' : 'none',
    installed,
  };
  if (session.app) {
    const running = lib.alive(session.app.pid, 'solid-desktop');
    result.app = { pid: session.app.pid, running, script: session.app.script };
    if (running) {
      result.app.geometry = await geometry(session, session.app.window);
    }
  }
  return result;
}

async function up(ctx, argv) {
  const { opts: o, rest } = options(argv, {
    size: 'string',
    scale: 'string',
    'no-a11y': 'boolean',
  });
  if (rest.length) throw usage('up [--size WxH] [--scale N] [--no-a11y]');
  const size = lib.parseSize(o.size ?? '1280x720');
  const scale = number(o.scale ?? 1, '--scale', 1, 4);
  for (const tool of ['Xvfb', 'openbox', 'xdotool', 'xprop', 'import']) {
    if ((await exec('sh', ['-c', `command -v ${tool}`], { env: BASE })).code) {
      throw fail(`${tool} is not installed`);
    }
  }
  const existing = readJson(paths(ctx).session);
  if (
    existing &&
    lib.alive(existing.xvfb, 'Xvfb') &&
    existing.width === size.width &&
    existing.height === size.height &&
    existing.scale === scale &&
    Boolean(existing.bus) === !o['no-a11y']
  ) {
    return { ...(await status(ctx)), reused: true };
  }
  // Another size, or a session whose display died: what is left of it
  // (window manager, buses) ends first.
  if (existing) await down(ctx);
  const x = await startDisplay(ctx, size);
  const session = {
    agent: ctx.agent,
    display: x.display,
    width: size.width,
    height: size.height,
    scale,
    xvfb: x.pid,
    startedAt: new Date().toISOString(),
  };
  saveSession(ctx, session);
  try {
    session.wm = await startWindowManager(ctx, x.display);
    saveSession(ctx, session);
    if (!o['no-a11y']) await startBuses(ctx, session);
  } catch (error) {
    await down(ctx);
    throw error;
  }
  return status(ctx);
}

/** The runtime this checkout builds. */
const builtRuntime = (ctx) =>
  path.join(
    ctx.repoRoot,
    'packages/host-desktop/native/target/release/solid-desktop',
  );

async function build(ctx, argv) {
  const { opts: o, rest } = options(argv, {
    entry: 'string',
    assets: 'list',
    bytecode: 'boolean',
    'no-runtime': 'boolean',
  });
  const appDir = path.resolve(rest[0] ?? '');
  if (!rest[0] || !existsSync(path.join(appDir, 'package.json'))) {
    throw usage('build <appDir>: a directory with a package.json');
  }
  const result = { appDir };
  if (!o['no-runtime']) {
    const started = Date.now();
    ctx.log('building the runtime (cargo build --release --locked)');
    const cargo = await exec('cargo', ['build', '--release', '--locked'], {
      cwd: path.join(ctx.repoRoot, 'packages/host-desktop/native'),
      env: {
        ...BASE,
        HERMES_SRC: hermes(ctx.env, 'HERMES_SRC', 'hermes'),
        HERMES_BUILD: hermes(ctx.env, 'HERMES_BUILD', 'hermes-build'),
      },
      timeout: 30 * 60_000,
    });
    writeFileSync(
      path.join(ctx.scratch, 'cargo.log'),
      cargo.stdout + cargo.stderr,
    );
    if (cargo.code !== 0) {
      throw fail(`cargo build failed: ${tail(cargo.stderr)}`);
    }
    result.runtimeSeconds = Number(((Date.now() - started) / 1000).toFixed(1));
  }
  const runtime = builtRuntime(ctx);
  if (!existsSync(runtime)) {
    throw fail(`no runtime at ${runtime}: build without --no-runtime`);
  }
  const started = Date.now();
  const {
    script: built,
    entry,
    assets,
  } = await lib.bundleApp({
    repoRoot: ctx.repoRoot,
    appDir,
    out: path.join(ctx.scratch, 'app'),
    entry: o.entry,
    assets: o.assets,
    bytecode: o.bytecode === true,
    runtime,
    env: BASE,
  });
  result.bundleSeconds = Number(((Date.now() - started) / 1000).toFixed(1));
  writeFileSync(
    paths(ctx).installed,
    JSON.stringify({ runtime, script: built, appDir, entry, assets }, null, 2),
  );
  return { ...result, runtime, script: built, entry, assets };
}

async function install(ctx, argv) {
  const { opts: o, rest } = options(argv, { runtime: 'string' });
  const artifact = rest[0] && path.resolve(rest[0]);
  if (!artifact || !existsSync(artifact)) {
    throw usage('install <app.js | app.hbc | bundle directory>');
  }
  const script = statSync(artifact).isDirectory()
    ? ['app.hbc', 'app.js']
        .map((name) => path.join(artifact, name))
        .find((file) => existsSync(file))
    : artifact;
  if (!script) throw fail(`${artifact} has no app.hbc or app.js`);
  const runtime = path.resolve(o.runtime ?? builtRuntime(ctx));
  if (!existsSync(runtime)) throw fail(`no runtime at ${runtime}`);
  writeFileSync(
    paths(ctx).installed,
    JSON.stringify({ runtime, script }, null, 2),
  );
  return { runtime, script };
}

async function launch(ctx, argv) {
  const { opts: o, rest } = options(argv, {
    'title-bar': 'string',
    arg: 'list',
    'no-fit': 'boolean',
  });
  if (rest.length)
    throw usage('launch [--arg value]... [--title-bar=...] [--no-fit]');
  o.arg ??= [];
  const session = requireSession(ctx);
  if (session.app) await stopApp(ctx, session);
  const installed = readJson(paths(ctx).installed);
  if (!installed) {
    throw fail('nothing to launch: run "build <appDir>" or "install" first');
  }
  const files = paths(ctx);
  const home = files.home;
  const runtimeDir = path.join(ctx.scratch, 'run');
  for (const dir of ['data', 'config', 'cache'].map((d) =>
    path.join(home, d),
  )) {
    mkdirSync(dir, { recursive: true });
  }
  mkdirSync(runtimeDir, { recursive: true });
  chmodSync(runtimeDir, 0o700);
  const env = lib.displayEnvironment(BASE, session.display, {
    HOME: home,
    XDG_DATA_HOME: path.join(home, 'data'),
    XDG_CONFIG_HOME: path.join(home, 'config'),
    XDG_CACHE_HOME: path.join(home, 'cache'),
    XDG_RUNTIME_DIR: runtimeDir,
    SOLID_DESKTOP_STATS: '1',
    ...(session.bus ? { DBUS_SESSION_BUS_ADDRESS: session.bus.address } : {}),
    ...(session.scale === 1
      ? {}
      : { SDL_VIDEO_X11_SCALING_FACTOR: String(session.scale) }),
  });
  // Only a runtime with the stats thread survives SIGUSR1.
  const supportsStats = readFileSync(installed.runtime).includes('SOLID_STATS');
  const out = openSync(files.appLog, 'w');
  const child = spawn(
    installed.runtime,
    [
      ...(o['title-bar'] ? [`--title-bar=${o['title-bar']}`] : []),
      '--script',
      installed.script,
      '--',
      ...o.arg,
    ],
    {
      detached: true,
      stdio: ['ignore', out, out],
      env,
      cwd: path.dirname(installed.script),
    },
  );
  closeSync(out);
  child.unref();
  const pid = child.pid;
  let window;
  for (let waited = 0; waited < 20000 && !window; waited += 100) {
    if (!lib.alive(pid, 'solid-desktop')) {
      throw fail(
        `the app ended as it started: ${tail(readFileSync(files.appLog, 'utf8'))}`,
      );
    }
    const found = await exec(
      'xdotool',
      ['search', '--onlyvisible', '--pid', String(pid)],
      { env: xenv(session) },
    );
    window = found.stdout.trim().split('\n')[0] || undefined;
    if (!window) await sleep(100);
  }
  if (!window) {
    process.kill(pid, 'SIGKILL');
    throw fail('no window appeared within 20 s');
  }
  session.app = {
    pid,
    window,
    script: installed.script,
    stats: supportsStats,
    startedAt: new Date().toISOString(),
  };
  // A new log: "logs --since last" starts from its beginning.
  session.logCursor = 0;
  saveSession(ctx, session);
  await exec('xdotool', ['windowactivate', '--sync', window], {
    env: xenv(session),
    timeout: 3000,
  });
  // The first frame before the fit: a resize that arrives while the app
  // starts is not followed by its scene (README-desktop.md).
  let settled = supportsStats
    ? await settle(ctx, session, { firstDraw: true })
    : undefined;
  if (!supportsStats) await sleep(1500);
  if (!o['no-fit']) {
    // The window fills the display: the display is the device's screen.
    await must('xdotool', ['windowmove', window, '0', '0'], {
      env: xenv(session),
    });
    const fit = await resizeWindow(ctx, session, session.width, session.height);
    if (fit.waitedMs > 0) settled = fit;
  }
  return {
    pid,
    window,
    geometry: await geometry(session, window),
    script: installed.script,
    log: files.appLog,
    ...(supportsStats ? settled : { stats: 'unavailable: no stats here' }),
  };
}

/** Resizes the app window and waits for the size and a settled scene. */
async function resizeWindow(ctx, session, width, height) {
  const window = session.app.window;
  let now = await geometry(session, window);
  if (now.width === width && now.height === height) {
    return { ...now, settled: true, waitedMs: 0 };
  }
  await must('xdotool', ['windowsize', window, `${width}`, `${height}`], {
    env: xenv(session),
  });
  for (let waited = 0; waited < 3000; waited += 50) {
    now = await geometry(session, window);
    if (now.width === width && now.height === height) break;
    await sleep(50);
  }
  const settled = session.app.stats ? await settle(ctx, session) : {};
  return { ...now, ...settled };
}

async function stop(ctx) {
  const session = requireSession(ctx);
  return stopApp(ctx, session);
}

async function key(ctx, argv) {
  const { opts: o, rest } = options(argv, { gap: 'string' });
  if (rest.length === 0) throw usage('key <name...> [--gap ms]');
  const gap = integer(o.gap ?? '120', '--gap');
  const session = requireApp(ctx);
  const keys = rest.map(lib.xkey);
  await focus(session);
  await must(
    'xdotool',
    ['key', '--clearmodifiers', '--delay', String(gap), ...keys],
    { env: xenv(session) },
  );
  return { keys };
}

async function text(ctx, argv) {
  const string = options(argv, {}).rest.join(' ');
  if (!string) throw usage('text <string> (text -- --dashes types dashes)');
  const session = requireApp(ctx);
  await focus(session);
  await must(
    'xdotool',
    ['type', '--clearmodifiers', '--delay', '20', '--', string],
    { env: xenv(session) },
  );
  return { typed: string.length };
}

async function tap(ctx, argv) {
  const [x, y] = integers(options(argv, {}).rest, ['x', 'y']);
  const session = requireApp(ctx);
  // Held 60 ms, as a hand does: a press and release in the same turn of
  // the runtime's loop arrive twice (see README-desktop.md).
  await must(
    'xdotool',
    [
      'mousemove',
      '--window',
      session.app.window,
      `${x}`,
      `${y}`,
      'mousedown',
      '1',
      'sleep',
      '0.06',
      'mouseup',
      '1',
    ],
    { env: xenv(session) },
  );
  return { x, y };
}

async function swipe(ctx, argv) {
  const [x1, y1, x2, y2, ms] = integers(
    options(argv, {}).rest,
    ['x1', 'y1', 'x2', 'y2', 'ms'],
    { ms: '300' },
  );
  const session = requireApp(ctx);
  await must('xdotool', lib.dragArgs(session.app.window, x1, y1, x2, y2, ms), {
    env: xenv(session),
  });
  return { from: [x1, y1], to: [x2, y2], ms };
}

async function wheel(ctx, argv) {
  const [x, y, dy, dx] = integers(
    options(argv, {}).rest,
    ['x', 'y', 'dy', 'dx'],
    { dx: '0' },
  );
  const session = requireApp(ctx);
  await must('xdotool', lib.wheelArgs(session.app.window, x, y, dy, dx), {
    env: xenv(session),
  });
  return { x, y, dy, dx };
}

async function shot(ctx, argv) {
  const { opts: o, rest } = options(argv, {
    root: 'boolean',
    settle: 'boolean',
  });
  const out = path.resolve(
    rest[0] ?? path.join(ctx.scratch, `shot-${Date.now()}.png`),
  );
  const session = requireSession(ctx);
  const app = session.app && lib.alive(session.app.pid, 'solid-desktop');
  if (o.settle && app && session.app.stats) await settle(ctx, session);
  const target = o.root || !app ? 'root' : session.app.window;
  mkdirSync(path.dirname(out), { recursive: true });
  await must('import', ['-silent', '-window', target, `png:${out}`], {
    env: xenv(session),
  });
  const size = pngSize(readFileSync(out));
  return { path: out, ...size, window: target === 'root' ? 'root' : 'app' };
}

async function resize(ctx, argv) {
  const [width, height] = integers(options(argv, {}).rest, ['width', 'height']);
  if (width < 64 || height < 64) throw usage('resize: at least 64x64');
  const session = requireApp(ctx);
  if (width > session.width || height > session.height) {
    throw usage(
      `${width}x${height} is larger than the display (${session.width}x${session.height}): "up --size" a larger one`,
    );
  }
  return resizeWindow(ctx, session, width, height);
}

async function perf(ctx, argv) {
  const { opts: o } = options(argv, {
    seconds: 'string',
    out: 'string',
    keys: 'string',
    gap: 'string',
  });
  const window = seconds(o.seconds, 'seconds', 5);
  const keys = o.keys ? o.keys.split(',').map(lib.xkey) : [];
  const gap = integer(o.gap ?? '250', '--gap');
  const session = requireApp(ctx);
  await stats(ctx, session);
  const until = Date.now() + window * 1000;
  if (keys.length) await focus(session);
  for (let i = 0; keys.length && Date.now() + gap < until; i++) {
    await exec('xdotool', ['key', keys[i % keys.length]], {
      env: xenv(session),
    });
    await sleep(gap);
  }
  await sleep(Math.max(0, until - Date.now()));
  const raw = await stats(ctx, session);
  const file = path.resolve(
    o.out ?? path.join(ctx.scratch, `perf-${Date.now()}.json`),
  );
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(raw, null, 2));
  return {
    ...lib.perfResult(raw),
    ...(keys.length ? { keys, gapMs: gap } : {}),
    source:
      'SOLID_DESKTOP_STATS (runtime counters; Mesa software GL on Xvfb: compare only with runs on this machine)',
    raw: file,
  };
}

async function idle(ctx, argv) {
  const { opts: o } = options(argv, { seconds: 'string', settle: 'string' });
  const window = seconds(o.seconds, 'seconds', 5);
  const settleSeconds = seconds(o.settle, 'settle', 5);
  const session = requireApp(ctx);
  // Until neither a frame nor a wake of the loop for 300 ms, at most
  // --settle seconds; then the window is measured either way.
  const settled = await settle(ctx, session, {
    wakeups: true,
    timeoutMs: settleSeconds * 1000,
  });
  await stats(ctx, session);
  const before = lib.threadSwitches(session.app.pid);
  await sleep(window * 1000);
  const after = lib.threadSwitches(session.app.pid);
  const measured = await stats(ctx, session);
  const woken = lib.wokenThreads(before, after);
  const result = {
    seconds: Number((measured.ms / 1000).toFixed(2)),
    framesDrawn: measured.presents,
    framesRun: measured.frames,
    wakeups: measured.wakeups,
    threadWakeups: Object.fromEntries(
      woken.map(([thread, count]) => [thread.replace(/ \d+$/, ''), count]),
    ),
    settled: settled.settled,
    settleMs: settled.waitedMs,
    ...lib.idleVerdict(measured),
  };
  if (!result.pass) {
    throw fail(
      `not idle: ${measured.frames} frames run, ${measured.presents} drawn, ${measured.wakeups} loop wakeups in ${result.seconds} s`,
      EXIT.failed,
      result,
    );
  }
  return result;
}

async function mem(ctx) {
  const session = requireApp(ctx);
  const pid = session.app.pid;
  const status = readFileSync(`/proc/${pid}/status`, 'utf8');
  const raw = lib.memoryOf(status);
  try {
    const rollup = readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8');
    const pss = /^Pss:\s*(\d+) kB/m.exec(rollup);
    if (pss) raw.Pss = Number(pss[1]) * 1024;
  } catch {
    // smaps_rollup needs a newer kernel; VmRSS is enough.
  }
  return { totalBytes: raw.VmRSS, raw };
}

async function logs(ctx, argv) {
  const { opts: o } = options(argv, {
    since: 'string',
    tail: 'string',
    follow: 'boolean',
    stats: 'boolean',
  });
  if (o.since !== undefined && !['last', 'launch'].includes(o.since))
    throw usage('logs --since last|launch');
  const count = integer(o.tail ?? '200', '--tail');
  const session = requireSession(ctx);
  const file = paths(ctx).appLog;
  if (!existsSync(file)) throw fail('no app has been launched');
  const cursor = session.logCursor ?? 0;
  const from = o.since === 'last' && cursor <= statSync(file).size ? cursor : 0;
  if (o.follow) {
    let at = from;
    while (session.app && lib.alive(session.app.pid, 'solid-desktop')) {
      const chunk = readFrom(file, at);
      at += Buffer.byteLength(chunk);
      if (chunk) process.stdout.write(ctx.redact(chunk));
      await sleep(250);
    }
    return { path: file, followed: true, ended: true };
  }
  const text = readFrom(file, from);
  session.logCursor = from + Buffer.byteLength(text);
  saveSession(ctx, session);
  // The lab's own SIGUSR1 answers (launch, perf, idle) unless --stats.
  const lines = ctx
    .redact(text)
    .split('\n')
    .filter((line) => line && (o.stats || !line.startsWith('SOLID_STATS ')));
  return { path: file, lines: lines.slice(-count), total: lines.length };
}

const ACCESSIBLE = 'org.a11y.atspi.Accessible';
const COMPONENT = 'org.a11y.atspi.Component';
const STATE_SHOWING = 25;
const STATE_VISIBLE = 30;
const hasState = (states, bit) => ((states[bit >> 5] >>> (bit & 31)) & 1) === 1;
// AT-SPI role numbers (atspi-constants.h) the platform's semantics produce;
// AccessKit's adapter has no GetRoleName.
const ROLES = {
  7: 'check box',
  23: 'frame',
  27: 'image',
  29: 'label',
  32: 'list item',
  31: 'list',
  39: 'panel',
  42: 'progress bar',
  43: 'button',
  44: 'radio button',
  51: 'slider',
  61: 'text',
  62: 'toggle button',
  75: 'application',
  79: 'entry',
  83: 'heading',
  88: 'link',
};

/**
 * The app's accessibility tree (AT-SPI, as a screen reader reads it): the
 * nodes the app gave semantics (a role, a label), with their boxes in window
 * pixels. Nodes without semantics are not in it.
 */
async function tree(ctx, argv) {
  const { opts: o } = options(argv, { overflow: 'boolean' });
  const session = requireApp(ctx);
  if (!session.bus) {
    throw fail(
      'this display has no accessibility bus: "up" without --no-a11y starts one where AT-SPI is installed',
      3,
    );
  }
  const bus = session.bus.a11y;
  const call = async (object, iface, method, ...args) =>
    (await busctl(bus, 'call', object[0], object[1], iface, method, ...args))
      .data;
  const property = async (object, iface, name) =>
    (await busctl(bus, 'get-property', object[0], object[1], iface, name)).data;
  const registry = [
    'org.a11y.atspi.Registry',
    '/org/a11y/atspi/accessible/root',
  ];
  let app;
  for (let waited = 0; waited < 5000 && !app; waited += 250) {
    for (const child of (await call(registry, ACCESSIBLE, 'GetChildren'))[0]) {
      const [pid] = await call(
        ['org.freedesktop.DBus', '/org/freedesktop/DBus'],
        'org.freedesktop.DBus',
        'GetConnectionUnixProcessID',
        's',
        child[0],
      );
      if (pid === session.app.pid) app = child;
    }
    if (!app) await sleep(250);
  }
  if (!app) {
    throw fail(
      'the app is not on the accessibility bus: no node of it has a role or a label',
    );
  }
  const window = await geometry(session, session.app.window);
  const nodes = [];
  const walk = async (object, parent) => {
    const id = object[1].split('/').at(-1);
    const [role] = await call(object, ACCESSIBLE, 'GetRole');
    const type = ROLES[role] ?? `role ${role}`;
    const text = await property(object, ACCESSIBLE, 'Name');
    const [states] = await call(object, ACCESSIBLE, 'GetState');
    const [interfaces] = await call(object, ACCESSIBLE, 'GetInterfaces');
    const node = { id, type, ...(text ? { text } : {}) };
    if (interfaces.includes(COMPONENT)) {
      const [[x, y, width, height]] = await call(
        object,
        COMPONENT,
        'GetExtents',
        'u',
        '1',
      );
      Object.assign(node, { x, y, width, height });
    }
    node.visible =
      hasState(states, STATE_VISIBLE) && hasState(states, STATE_SHOWING);
    // AT-SPI says nothing of clipping; "overflow" checks the window.
    node.clipped = false;
    if (parent !== undefined) node.parent = parent;
    nodes.push(node);
    if (nodes.length > 5000) throw fail('more than 5000 accessible nodes');
    for (const child of (await call(object, ACCESSIBLE, 'GetChildren'))[0]) {
      await walk(child, id);
    }
  };
  await walk(app);
  const result = {
    viewport: { width: window.width, height: window.height },
    safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
    source: 'AT-SPI (nodes with semantics only)',
    nodes,
  };
  if (!o.overflow) return result;
  result.overflow = lib.overflow(nodes, result.viewport);
  result.exitCode = result.overflow.length ? EXIT.failed : 0;
  return result;
}

async function record(ctx, argv) {
  const { opts: o, rest } = options(argv, { seconds: 'string' });
  const out = path.resolve(
    rest[0] ?? path.join(ctx.scratch, `record-${Date.now()}.mp4`),
  );
  const length = seconds(o.seconds, 'seconds', 5);
  const session = requireSession(ctx);
  await must(
    'ffmpeg',
    [
      '-loglevel',
      'error',
      '-y',
      '-f',
      'x11grab',
      '-framerate',
      '30',
      '-video_size',
      `${session.width}x${session.height}`,
      '-i',
      `:${session.display}`,
      '-t',
      `${length}`,
      '-pix_fmt',
      'yuv420p',
      out,
    ],
    { env: xenv(session), timeout: (length + 20) * 1000 },
  );
  return {
    path: out,
    seconds: length,
    width: session.width,
    height: session.height,
    bytes: statSync(out).size,
  };
}

const verb = (summary, usage, run) => ({ summary, usage, run });

/** What `lab doctor` checks: the display tools, AT-SPI, cargo and Hermes. */
function doctor(probe) {
  const src = hermes(probe.env, 'HERMES_SRC', 'hermes');
  const built = hermes(probe.env, 'HERMES_BUILD', 'hermes-build');
  return [
    ...['Xvfb', 'openbox', 'xdotool', 'xprop'].map((tool) =>
      probe.tool(tool, 'up'),
    ),
    probe.tool('import', 'up and shot: ImageMagick'),
    probe.tool('cargo', 'build compiles the runtime'),
    probe.file('hermes source', src, 'build: set HERMES_SRC'),
    probe.file('hermes build', built, 'build: set HERMES_BUILD'),
    probe.tool('ffmpeg', 'record', 'warn'),
    probe.tool('dbus-daemon', 'tree', 'warn'),
    probe.tool('busctl', 'tree', 'warn'),
    {
      name: 'at-spi',
      status: LAUNCHER && REGISTRY ? 'ok' : 'warn',
      detail:
        LAUNCHER && REGISTRY
          ? `${LAUNCHER}, ${REGISTRY}`
          : 'at-spi-bus-launcher or at-spi2-registryd missing (tree)',
    },
  ];
}

export default {
  name: 'desktop',
  // One private display per agent: agents never wait for each other here.
  device: (env, agent) => `desktop-${agent}`,
  doctor,
  summary:
    'Linux desktop runtime (solid-desktop) on a private Xvfb display with openbox; Mesa software GL',
  verbs: {
    up: verb(
      'start a private Xvfb display, openbox and a session bus with AT-SPI',
      'up [--size WxH] [--scale N] [--no-a11y]',
      up,
    ),
    down: verb('stop the app, openbox and the display', 'down', down),
    status: verb('display, app and window', 'status', status),
    build: verb(
      'build the runtime from this checkout (cargo) and bundle the app',
      'build <appDir> [--no-runtime] [--entry file] [--assets path]... [--bytecode]',
      build,
    ),
    install: verb(
      'choose the bundle (and runtime) launch runs',
      'install <app.js | app.hbc | dir> [--runtime path]',
      install,
    ),
    launch: verb(
      'start the app on the display, filling it, and wait until it settles',
      'launch [--arg value]... [--title-bar=native|custom|hidden] [--no-fit]',
      launch,
    ),
    stop: verb('end the app (SIGTERM, as closing it)', 'stop', stop),
    key: verb(
      'press keys (up down left right select back tab space home ... or X keysyms)',
      'key <name...> [--gap ms]',
      key,
    ),
    tap: verb('click at window pixels', 'tap <x> <y>', tap),
    swipe: verb(
      'drag with the mouse over ms',
      'swipe <x1> <y1> <x2> <y2> [ms]',
      swipe,
    ),
    wheel: verb(
      'turn the mouse wheel: dy clicks down (negative up), dx right',
      'wheel <x> <y> <dy> [dx]',
      wheel,
    ),
    text: verb('type a string', 'text <string>', text),
    shot: verb(
      'PNG of the app window (or the display)',
      'shot [out.png] [--root] [--settle]',
      shot,
    ),
    resize: verb(
      'resize the app window, then wait until it settles',
      'resize <width> <height>',
      resize,
    ),
    perf: verb(
      'frame intervals and costs from the runtime over N seconds, optionally pressing keys',
      'perf --seconds N [--keys right,right,left] [--gap ms] [--out file]',
      perf,
    ),
    idle: verb(
      'prove the settled app draws and schedules nothing over N seconds',
      'idle --seconds N [--settle S]',
      idle,
    ),
    mem: verb('resident memory of the app', 'mem', mem),
    logs: verb(
      "the app's output",
      'logs [--tail N] [--since last|launch] [--follow] [--stats]',
      logs,
    ),
    tree: verb(
      "the app's accessibility tree with boxes; --overflow fails on nodes outside the window",
      'tree [--overflow]',
      tree,
    ),
    record: verb('MP4 of the display', 'record <out.mp4> --seconds N', record),
  },
};
