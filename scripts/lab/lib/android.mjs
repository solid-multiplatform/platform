// The lab's one adb module: the two Android emulators (phone and TV), their
// AVDs, and the verbs the `phone` and `tv` targets share.
//
// Only emulator-5600 and emulator-5602 are ever driven, always with `-s`. The
// adb server on 5037 is shared with the owner's physical Android TV: nothing
// here kills the server or touches another serial. The lab's AVDs live in
// their own AVD home; the other project's AVDs are never opened.
import { spawn } from 'node:child_process';
import {
  accessSync,
  closeSync,
  constants,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  findTraceProcessor,
  queryTrace,
} from '../../../packages/platform/tests/performance/analyze-roku-perfetto.mjs';
import { EXIT, exec, fail, integer, number, options, sleep } from './cli.mjs';
import { toolEnv } from './env.mjs';
import { pngSize } from './png.mjs';

/** The serials the lab owns. Anything else is refused. */
export const LAB_SERIALS = new Set(['emulator-5600', 'emulator-5602']);
/** Tags the hosts log with (release builds strip console.*). */
export const LOG_TAGS = ['SolidTV', 'SolidRefresh', 'SolidMultiplatform'];

// ---------------------------------------------------------------------------
// Tools and processes

/** SDK paths, the lab's directories and the environment of every tool. */
export function sdkTools(ctx = {}) {
  const env = ctx.env ?? process.env;
  const home = ctx.home ?? env.LAB_HOME ?? '/var/tmp/smp-lab';
  const sdk =
    env.ANDROID_HOME ??
    env.ANDROID_SDK_ROOT ??
    path.join(os.homedir(), 'Android/Sdk');
  const java = env.JAVA_HOME ?? '/usr/lib/jvm/java-21-openjdk';
  const avdHome =
    env.LAB_AVD_HOME ?? path.join(os.homedir(), '.local/share/smp-lab/avd');
  const tmp = path.join(home, 'android-tmp');
  const buildTools = path.join(sdk, 'build-tools');
  const newest = existsSync(buildTools)
    ? readdirSync(buildTools)
        .filter((name) => existsSync(path.join(buildTools, name, 'aapt2')))
        .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
        .at(-1)
    : undefined;
  // Only the tool variables: the device file's secrets stay in ctx.env.
  const child = {
    ...(ctx.toolEnv ?? toolEnv(process.env)),
    ANDROID_HOME: sdk,
    ANDROID_SDK_ROOT: sdk,
    ANDROID_AVD_HOME: avdHome,
    ANDROID_TMP: tmp,
    JAVA_HOME: java,
  };
  delete child.ANDROID_SERIAL;
  return {
    home,
    sdk,
    avdHome,
    tmp,
    adb: path.join(sdk, 'platform-tools/adb'),
    emulator: path.join(sdk, 'emulator/emulator'),
    avdmanager: path.join(sdk, 'cmdline-tools/latest/bin/avdmanager'),
    aapt2: newest && path.join(buildTools, newest, 'aapt2'),
    env: child,
  };
}

/** Quotes one word for the device's shell. */
export const quote = (word) => `'${String(word).replaceAll("'", `'\\''`)}'`;

/** adb against one lab emulator. */
export function adbDevice(tools, serial) {
  if (!LAB_SERIALS.has(serial))
    throw fail(
      `Refusing ${serial}: the lab drives only its emulators`,
      EXIT.usage,
    );
  const adb = (args, options) =>
    exec(tools.adb, ['-s', serial, ...args], { env: tools.env, ...options });
  /** A shell command's stdout; throws when it fails. */
  const shell = async (command, options) => {
    const result = await adb(['shell', command], options);
    if (result.code !== 0)
      throw fail(
        `adb shell "${command.slice(0, 80)}" failed (${result.code}): ${(result.stderr || result.stdout).trim().slice(0, 400)}`,
      );
    return result.stdout;
  };
  /** A shell command's stdout, or '' when it fails. */
  const tryShell = async (command, options) => {
    const result = await adb(['shell', command], options);
    return result.code === 0 ? result.stdout : '';
  };
  return { serial, adb, shell, tryShell };
}

// ---------------------------------------------------------------------------
// Emulator lifecycle

/** The two lab emulators. */
export const PROFILES = {
  phone: {
    form: 'phone',
    target: 'android',
    avd: 'smp-phone-36',
    port: 5600,
    hardware: 'pixel_7',
    image: 'system-images;android-36;google_apis;x86_64',
    // The system image's own theme, which `up` restores (`cmd uimode night`).
    night: 'no',
    config: {
      'hw.keyboard': 'no',
      'hw.ramSize': '3072',
      'hw.cpu.ncore': '4',
      'hw.gpu.enabled': 'yes',
      'disk.dataPartition.size': '6G',
      showDeviceFrame: 'no',
      'fastboot.forceColdBoot': 'yes',
    },
  },
  tv: {
    form: 'tv',
    target: 'android-tv',
    avd: 'smp-tv-36',
    port: 5602,
    hardware: 'tv_1080p',
    image: 'system-images;android-36;android-tv;x86_64',
    night: 'yes',
    config: {
      'hw.keyboard': 'no',
      'hw.dPad': 'yes',
      'hw.ramSize': '2048',
      'hw.cpu.ncore': '4',
      'hw.gpu.enabled': 'yes',
      'disk.dataPartition.size': '6G',
      showDeviceFrame: 'no',
      'fastboot.forceColdBoot': 'yes',
    },
  },
};

export const serialOf = (profile) => `emulator-${profile.port}`;

/** Replaces or appends `key=value` lines of an AVD config.ini. */
export function patchIni(text, values) {
  const lines = text.split('\n').filter((line) => line !== '');
  for (const [key, value] of Object.entries(values)) {
    const at = lines.findIndex((line) => line.split('=')[0].trim() === key);
    if (at >= 0) lines[at] = `${key}=${value}`;
    else lines.push(`${key}=${value}`);
  }
  return lines.join('\n') + '\n';
}

/** Creates the profile's AVD in the lab's own AVD home when missing. */
export async function ensureAvd(tools, profile, log = () => {}) {
  const dir = path.join(tools.avdHome, `${profile.avd}.avd`);
  const config = path.join(dir, 'config.ini');
  if (
    existsSync(config) &&
    existsSync(path.join(tools.avdHome, `${profile.avd}.ini`))
  )
    return { created: false };
  if (!existsSync(path.join(tools.sdk, ...profile.image.split(';'))))
    throw fail(
      `System image ${profile.image} is not installed: sdkmanager "${profile.image}"`,
    );
  mkdirSync(tools.avdHome, { recursive: true });
  log(`creating AVD ${profile.avd} (${profile.hardware}, ${profile.image})`);
  const created = await exec(
    tools.avdmanager,
    [
      'create',
      'avd',
      '--force',
      '-n',
      profile.avd,
      '-k',
      profile.image,
      '-d',
      profile.hardware,
      '-p',
      dir,
    ],
    { env: tools.env, input: 'no\n' },
  );
  if (created.code !== 0 || !existsSync(config))
    throw fail(
      `avdmanager could not create ${profile.avd}: ${created.stderr
        .split('\n')
        .filter((line) => !line.includes('devices.xml'))
        .join(' ')
        .slice(0, 400)}`,
    );
  writeFileSync(config, patchIni(readFileSync(config, 'utf8'), profile.config));
  return { created: true };
}

/** Pids of this profile's emulator processes, from /proc. */
export function emulatorPids(profile) {
  const pids = [];
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    let args;
    try {
      args = readFileSync(`/proc/${name}/cmdline`, 'utf8').split('\0');
    } catch {
      continue;
    }
    if (!/emulator|qemu-system/.test(path.basename(args[0] ?? ''))) continue;
    const avd = args[args.indexOf('-avd') + 1];
    const port = args[args.indexOf('-port') + 1];
    if (avd === profile.avd && port === String(profile.port))
      pids.push(Number(name));
  }
  return pids;
}

const stateFile = (tools, profile) =>
  path.join(tools.home, 'android', `${profile.avd}.json`);

/** What `up` recorded about the running emulator (GPU mode, boot time). */
export function readState(tools, profile) {
  try {
    return JSON.parse(readFileSync(stateFile(tools, profile), 'utf8'));
  } catch {
    return undefined;
  }
}

/** Whether the emulator answers adb and has finished booting. */
export async function bootState(dev) {
  const state = await dev.adb(['get-state'], { timeout: 10_000 });
  if (state.code !== 0 || state.stdout.trim() !== 'device')
    return { online: false, booted: false };
  const booted = await dev.adb(['shell', 'getprop sys.boot_completed'], {
    timeout: 10_000,
  });
  return { online: true, booted: booted.stdout.trim() === '1' };
}

/** Renderers that draw on the CPU: their frame times are not a GPU's. */
const SOFTWARE = /swiftshader|llvmpipe|softpipe/i;

/** The GL renderer SurfaceFlinger composes with. */
export async function glRenderer(dev) {
  const dump = await dev.tryShell('dumpsys SurfaceFlinger', {
    timeout: 20_000,
  });
  return /^GLES: (.+)$/m.exec(dump)?.[1]?.trim();
}

/**
 * Starts the emulator detached (its own session, so it outlives the lab
 * command) and waits for sys.boot_completed.
 */
async function boot(tools, profile, gpu, { timeoutMs, wipe, log }) {
  const dev = adbDevice(tools, serialOf(profile));
  mkdirSync(tools.tmp, { recursive: true });
  const logFile = path.join(tools.home, 'android', `${profile.avd}.log`);
  mkdirSync(path.dirname(logFile), { recursive: true });
  const fd = openSync(logFile, 'w');
  const args = [
    '-avd',
    profile.avd,
    '-port',
    String(profile.port),
    '-no-window',
    '-no-audio',
    '-no-boot-anim',
    '-no-snapshot-save',
    '-no-metrics',
    '-gpu',
    gpu,
    ...(wipe ? ['-wipe-data'] : []),
  ];
  const started = Date.now();
  const child = spawn(tools.emulator, args, {
    env: tools.env,
    detached: true,
    stdio: ['ignore', fd, fd],
  });
  closeSync(fd);
  let exited;
  child.on('exit', (code, signal) => (exited = signal ?? code));
  child.unref();
  log(`starting ${profile.avd} with -gpu ${gpu} (log ${logFile})`);
  for (;;) {
    await sleep(2000);
    if (exited !== undefined) {
      const tail = readFileSync(logFile, 'utf8')
        .split('\n')
        .filter((line) => /ERROR|FATAL/i.test(line))
        .slice(-3)
        .join(' | ');
      throw fail(`the emulator exited (${exited}): ${tail}`);
    }
    if ((await bootState(dev)).booted) break;
    if (Date.now() - started > timeoutMs)
      throw fail(`no boot in ${timeoutMs / 1000} s`);
  }
  return { dev, bootMs: Date.now() - started };
}

/** Stops the emulator: console kill, then signals to its own processes. */
export async function stopEmulator(tools, profile) {
  const dev = adbDevice(tools, serialOf(profile));
  if (!emulatorPids(profile).length) return { stopped: false };
  await dev.adb(['emu', 'kill'], { timeout: 15_000 });
  for (let i = 0; i < 30 && emulatorPids(profile).length; i++)
    await sleep(1000);
  for (const signal of ['SIGTERM', 'SIGKILL']) {
    for (const pid of emulatorPids(profile)) {
      try {
        process.kill(pid, signal);
      } catch {
        // Gone already.
      }
    }
    for (let i = 0; i < 10 && emulatorPids(profile).length; i++)
      await sleep(1000);
  }
  if (emulatorPids(profile).length)
    throw fail(`${profile.avd} is still running`);
  return { stopped: true };
}

/**
 * Brings the emulator up: creates the AVD on first use, boots it with the
 * host GPU and falls back to SwiftShader. The GPU used is recorded because it
 * decides whether frame times mean anything.
 */
export async function up(ctx, profile, { gpu, wipe = false } = {}) {
  const tools = sdkTools(ctx);
  const log = ctx.log ?? (() => {});
  const dev = adbDevice(tools, serialOf(profile));
  if (emulatorPids(profile).length) {
    if ((await bootState(dev)).booted && !wipe && !gpu)
      return { ...(await describe(tools, dev, profile)), alreadyUp: true };
    log(`restarting ${profile.avd}`);
    await stopEmulator(tools, profile);
  } else if ((await bootState(dev)).online) {
    throw fail(`${dev.serial} is an emulator that is not ${profile.avd}`, 2);
  }
  const avd = await ensureAvd(tools, profile, log);
  const attempts = [];
  for (const mode of (gpu ?? 'host,swiftshader_indirect').split(',')) {
    try {
      const started = await boot(tools, profile, mode, {
        timeoutMs: mode === 'host' ? 240_000 : 480_000,
        wipe,
        log,
      });
      // A host GPU the guest cannot use leaves SurfaceFlinger without GLES.
      const renderer = await glRenderer(started.dev);
      if (!renderer) throw fail('SurfaceFlinger reports no GLES renderer');
      const warnings = await settle(started.dev, profile);
      const state = {
        avd: profile.avd,
        gpu: mode,
        // Host mode without a usable GPU driver renders with Mesa's llvmpipe.
        accelerated: !SOFTWARE.test(renderer),
        renderer,
        bootMs: started.bootMs,
        startedAt: new Date().toISOString(),
        createdAvd: avd.created,
        attempts,
      };
      mkdirSync(path.dirname(stateFile(tools, profile)), { recursive: true });
      writeFileSync(
        stateFile(tools, profile),
        JSON.stringify(state, null, 2) + '\n',
      );
      return {
        ...(await describe(tools, started.dev, profile)),
        bootMs: started.bootMs,
        createdAvd: avd.created,
        ...(attempts.length ? { attempts } : {}),
        ...(warnings.length ? { warnings } : {}),
      };
    } catch (error) {
      attempts.push({ gpu: mode, error: error.message });
      log(`-gpu ${mode} failed: ${error.message}`);
      await stopEmulator(tools, profile).catch(() => {});
    }
  }
  throw fail(
    `${profile.avd} did not come up: ${attempts.map((a) => `${a.gpu}: ${a.error}`).join('; ')}`,
  );
}

/**
 * Screen kept on, keyguard gone, and the profile's display. What the settings
 * verbs change persists in the AVD's data partition, so a fresh boot puts it
 * back (font scale 1, the form's own theme; on the phone portrait, the
 * Pixel's own cutout and gesture navigation): no agent inherits another's.
 */
async function settle(dev, profile) {
  await dev.tryShell('svc power stayon true');
  await dev.tryShell('input keyevent KEYCODE_WAKEUP');
  await dev.tryShell('wm dismiss-keyguard');
  await dev.tryShell('settings put secure show_ime_with_hard_keyboard 1');
  await dev.tryShell('settings put system font_scale 1.0');
  await dev.tryShell(`cmd uimode night ${profile.night}`);
  if (profile.form !== 'phone') return [];
  const before = await insetsOf(dev);
  const overlays = await dev.tryShell('cmd overlay list');
  await dev.tryShell('settings put system accelerometer_rotation 0');
  await dev.tryShell('settings put system user_rotation 0');
  const nav = !enabled(overlays, NAVIGATION.gesture);
  if (nav) await setNavigation(dev, 'gesture');
  const cutout = cutoutOf(overlays, profile) !== 'device';
  if (cutout) await setCutout(dev, profile, 'device');
  // The overlays land seconds after the command: wait, so the first verb
  // after `up` sees the profile's display.
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  try {
    await waitFor(
      () => insetsOf(dev),
      (window) =>
        window.rotation === 0 &&
        (!cutout || window.cutoutSpec !== before.cutoutSpec) &&
        (!nav ||
          !same(window.insets.navigationBars, before.insets.navigationBars)),
      20_000,
      'the display reset (portrait, device cutout, gesture navigation)',
    );
    return [];
  } catch (error) {
    return [error.message];
  }
}

/** Facts about the running emulator for `up` and `status`. */
export async function describe(tools, dev, profile) {
  const get = (command) => dev.tryShell(command).then((text) => text.trim());
  const size = await get('wm size');
  const density = await get('wm density');
  const state = readState(tools, profile);
  return {
    target: profile.form,
    avd: profile.avd,
    serial: dev.serial,
    sdk: Number(await get('getprop ro.build.version.sdk')),
    release: await get('getprop ro.build.version.release'),
    size:
      /Override size: (\S+)/.exec(size)?.[1] ?? /size: (\S+)/.exec(size)?.[1],
    density: Number(
      /Override density: (\d+)/.exec(density)?.[1] ??
        /density: (\d+)/.exec(density)?.[1],
    ),
    gpu: state?.gpu,
    accelerated:
      state?.accelerated ??
      (state?.renderer ? !SOFTWARE.test(state.renderer) : undefined),
    renderer: state?.renderer,
  };
}

// ---------------------------------------------------------------------------
// System UI overlays (phone)

export const NAVIGATION = {
  gesture: 'com.android.internal.systemui.navbar.gestural',
  '3button': 'com.android.internal.systemui.navbar.threebutton',
};

const CUTOUT = 'com.android.internal.display.cutout.emulation.';
export const CUTOUTS = ['corner', 'double', 'tall', 'hole', 'waterfall'];
/**
 * The device profile's own overlay (cutout, rounded corners). While it is on,
 * the emulation overlays other than waterfall change nothing.
 */
const deviceOverlay = (profile) =>
  `com.android.internal.emulation.${profile.hardware}`;

const enabled = (list, id) =>
  list.split('\n').some((line) => line.trim() === `[x] ${id}`);

/** The cutout in force: an emulation shape, the device's own, or none. */
export function cutoutOf(list, profile) {
  const shape = CUTOUTS.find((name) => enabled(list, CUTOUT + name));
  if (enabled(list, deviceOverlay(profile)))
    return shape ? `device+${shape}` : 'device';
  return shape ?? 'none';
}

export async function setNavigation(dev, name) {
  if (!NAVIGATION[name])
    throw fail(`nav <${Object.keys(NAVIGATION).join('|')}>`, 2);
  await dev.shell(
    `cmd overlay enable-exclusive --category ${NAVIGATION[name]}`,
  );
}

/**
 * `device` is the profile's own cutout; a shape replaces it; none clears.
 * Each change is one step (the new shape before the old overlay goes), so the
 * display never passes through a state the caller did not ask for.
 */
export async function setCutout(dev, profile, name) {
  if (name !== 'device' && name !== 'none' && !CUTOUTS.includes(name))
    throw fail(`cutout <none|device|${CUTOUTS.join('|')}>`, 2);
  const device = deviceOverlay(profile);
  if (name === 'device') await dev.shell(`cmd overlay enable ${device}`);
  else if (name !== 'none')
    await dev.shell(`cmd overlay enable-exclusive --category ${CUTOUT + name}`);
  for (const shape of CUTOUTS)
    if (shape !== name)
      await dev.tryShell(`cmd overlay disable ${CUTOUT + shape}`);
  if (name !== 'device') await dev.tryShell(`cmd overlay disable ${device}`);
}

// ---------------------------------------------------------------------------
// Build, install and this agent's app

const appStateFile = (ctx) => path.join(ctx.scratch, 'app.json');

/** The app this agent's last `build` or `install` produced. */
export function appState(ctx) {
  try {
    return JSON.parse(readFileSync(appStateFile(ctx), 'utf8'));
  } catch {
    return {};
  }
}

function saveAppState(ctx, values) {
  mkdirSync(ctx.scratch, { recursive: true });
  writeFileSync(
    appStateFile(ctx),
    JSON.stringify({ ...appState(ctx), ...values }, null, 2) + '\n',
  );
}

/** Package and launchable activity from `aapt2 dump badging`. */
export function parseBadging(text) {
  return {
    package: /^package: name='([^']+)'/m.exec(text)?.[1],
    versionName: /versionName='([^']*)'/.exec(text)?.[1],
    activity: /^(?:leanback-)?launchable-activity: name='([^']+)'/m.exec(
      text,
    )?.[1],
  };
}

export async function apkInfo(tools, apk) {
  if (!tools.aapt2) throw fail('aapt2 not found in the SDK build-tools');
  const result = await exec(tools.aapt2, ['dump', 'badging', apk], {
    env: tools.env,
  });
  const info = parseBadging(result.stdout);
  if (result.code !== 0 || !info.package)
    throw fail(`Not an APK: ${apk}: ${result.stderr.trim().slice(0, 200)}`, 2);
  return info;
}

/** Runs a build step with its output appended to a log; fails with its tail. */
async function logged(command, args, { cwd, env, logFile, what }) {
  const result = await exec(command, args, {
    cwd,
    env,
    logFile,
    timeout: 30 * 60_000,
  });
  if (result.code !== 0)
    throw fail(
      `${what} failed (${result.code}); log ${logFile}\n` +
        (result.stdout + result.stderr)
          .trim()
          .split('\n')
          .slice(-15)
          .join('\n'),
    );
  return result.stdout;
}

/** A NativeScript config with its application id replaced. */
export function withPackageId(source, id) {
  if (!/\bid:\s*['"][^'"]+['"]/.test(source))
    throw fail('nativescript.config.ts names no id');
  return source.replace(/\bid:\s*['"][^'"]+['"]/, `id: '${id}'`);
}

/**
 * Whether an app's build.mjs follows apps/gallery's conventions: its scratch
 * project in GALLERY_SCRATCH, its output (APK, signing key) in GALLERY_OUT
 * and, for the TV, `--tv`. A script that does not (archive/mobile-demo
 * writes to a fixed shared directory and has no `--tv`) would build outside
 * the agent's scratch, write into the checkout, or build the wrong form.
 */
export function ownBuildScript(source, form) {
  return (
    source.includes('GALLERY_SCRATCH') &&
    source.includes('GALLERY_OUT') &&
    (form !== 'tv' || source.includes("'--tv'"))
  );
}

/**
 * Builds an app directory for the profile's target under ctx.scratch.
 *
 * An app whose `build.mjs` follows the gallery's conventions (ownBuildScript)
 * is built by it: the scratch project goes in GALLERY_SCRATCH, its APK and
 * signing key in GALLERY_OUT (both in this agent's scratch, never the
 * checkout), `--tv` selects Android TV, and the APK is the path on its `APK:`
 * line. Any other directory
 * with a solid-platform.config.json is scaffolded as that script does: a
 * project from `solid-platform init` in scratch, the app's `src/`, `assets/`
 * and config over it, then `solid-platform build` (a debug APK).
 */
export async function buildApp(ctx, profile, appDir) {
  if (!appDir) throw fail('build <appDir>', 2);
  const tools = sdkTools(ctx);
  const source = path.resolve(appDir);
  if (!existsSync(path.join(source, 'solid-platform.config.json')))
    throw fail(`${appDir} has no solid-platform.config.json`, 2);
  const name = path.basename(source);
  const work = path.join(ctx.scratch, 'build', `${name}-${profile.form}`);
  const logFile = `${work}.log`;
  mkdirSync(path.dirname(work), { recursive: true });
  writeFileSync(logFile, '');
  // No Gradle daemon: one would idle on for hours after the build (a 16 GiB
  // heap with NativeScript's gradle.properties) on a machine agents share.
  const env = {
    ...tools.env,
    ORG_GRADLE_PROJECT_abis: 'x86_64',
    GRADLE_OPTS: [tools.env.GRADLE_OPTS, '-Dorg.gradle.daemon=false']
      .filter(Boolean)
      .join(' '),
  };
  const cli = path.join(ctx.repoRoot, 'packages/platform/cli/main.mjs');
  const started = Date.now();
  const step = (args, cwd, what) =>
    logged(args[0], args.slice(1), { cwd, env, logFile, what });
  let built;
  const script = path.join(source, 'build.mjs');
  if (
    existsSync(script) &&
    ownBuildScript(readFileSync(script, 'utf8'), profile.form)
  ) {
    ctx.log?.(`building ${name} with its build.mjs (log ${logFile})`);
    // Node 24 from the tools' PATH, whatever node runs the lab.
    const out = await logged(
      'node',
      [script, ...(profile.form === 'tv' ? ['--tv'] : [])],
      {
        cwd: ctx.repoRoot,
        env: {
          ...env,
          GALLERY_SCRATCH: work,
          GALLERY_OUT: path.join(ctx.scratch, 'build', 'out'),
        },
        logFile,
        what: `${name}/build.mjs`,
      },
    );
    built = /^APK: (.+)$/m.exec(out)?.[1]?.trim();
    if (!built) throw fail(`${name}/build.mjs printed no "APK:" line`);
  } else {
    ctx.log?.(`scaffolding ${name} for ${profile.target} (log ${logFile})`);
    rmSync(work, { recursive: true, force: true });
    await step(
      ['node', cli, 'init', work, '--targets', profile.target],
      ctx.repoRoot,
      'solid-platform init',
    );
    rmSync(path.join(work, 'src'), { recursive: true, force: true });
    cpSync(path.join(source, 'src'), path.join(work, 'src'), {
      recursive: true,
    });
    if (existsSync(path.join(source, 'assets')))
      cpSync(path.join(source, 'assets'), path.join(work, 'assets'), {
        recursive: true,
      });
    const config = JSON.parse(
      readFileSync(path.join(source, 'solid-platform.config.json'), 'utf8'),
    );
    config.targets = [profile.target];
    writeFileSync(
      path.join(work, 'solid-platform.config.json'),
      JSON.stringify(config, null, 2) + '\n',
    );
    // init names the package after the scratch directory; the app's own id
    // is what it is installed as (the CLI's applicationId wants them equal).
    if (config.id !== undefined) {
      const nsConfig = path.join(
        work,
        'targets',
        profile.target,
        'nativescript.config.ts',
      );
      writeFileSync(
        nsConfig,
        withPackageId(readFileSync(nsConfig, 'utf8'), checkPackage(config.id)),
      );
    }
    const install = ['corepack', 'pnpm', 'install', '--no-frozen-lockfile'];
    await step(install, work, 'pnpm install');
    await step(
      install,
      path.join(work, 'targets', profile.target),
      'pnpm install',
    );
    await step(
      ['node', cli, 'build', profile.target],
      work,
      'solid-platform build',
    );
    built = path.join(
      work,
      'targets',
      profile.target,
      'platforms/android/app/build/outputs/apk/debug/app-debug.apk',
    );
  }
  const apk = path.join(ctx.scratch, `${name}-${profile.form}.apk`);
  copyFileSync(built, apk);
  const info = await apkInfo(tools, apk);
  saveAppState(ctx, { apk, ...info });
  return {
    apk,
    package: info.package,
    activity: info.activity,
    bytes: statSync(apk).size,
    seconds: Math.round((Date.now() - started) / 1000),
    log: logFile,
  };
}

/** Installs an APK (the last build's by default), replacing the old one. */
export async function install(ctx, dev, artifact) {
  const tools = sdkTools(ctx);
  const apk = path.resolve(artifact ?? appState(ctx).apk ?? '');
  if (!existsSync(apk) || !statSync(apk).isFile())
    throw fail('install <artifact.apk> (or run build first)', 2);
  const info = await apkInfo(tools, apk);
  const started = Date.now();
  let result = await dev.adb(['install', '-r', apk], { timeout: 300_000 });
  let replaced = false;
  // A release build over a debug one (another key): remove the old first.
  if (
    /INSTALL_FAILED_UPDATE_INCOMPATIBLE/.test(result.stdout + result.stderr)
  ) {
    await dev.adb(['uninstall', info.package]);
    result = await dev.adb(['install', '-r', apk], { timeout: 300_000 });
    replaced = true;
  }
  if (result.code !== 0 || !/Success/.test(result.stdout))
    throw fail(
      `adb install failed: ${(result.stdout + result.stderr).trim().slice(-300)}`,
    );
  saveAppState(ctx, { apk, ...info });
  return {
    package: info.package,
    activity: info.activity,
    apk,
    seconds: Math.round((Date.now() - started) / 100) / 10,
    ...(replaced ? { uninstalledOldSignature: true } : {}),
  };
}

/** `am start -W` output as numbers. */
export function parseAmStart(text) {
  const value = (name) => new RegExp(`^${name}: (.+)$`, 'm').exec(text)?.[1];
  return {
    status: value('Status'),
    launchState: value('LaunchState'),
    activity: value('Activity'),
    totalTimeMs: Number(value('TotalTime')) || undefined,
    waitTimeMs: Number(value('WaitTime')) || undefined,
    error: /^Error.*$/m.exec(text)?.[0],
  };
}

// ---------------------------------------------------------------------------
// Input

/** Friendly key names (case-insensitive) and their Android key codes. */
export const KEYS = {
  up: 'KEYCODE_DPAD_UP',
  down: 'KEYCODE_DPAD_DOWN',
  left: 'KEYCODE_DPAD_LEFT',
  right: 'KEYCODE_DPAD_RIGHT',
  select: 'KEYCODE_DPAD_CENTER',
  center: 'KEYCODE_DPAD_CENTER',
  ok: 'KEYCODE_DPAD_CENTER',
  enter: 'KEYCODE_ENTER',
  back: 'KEYCODE_BACK',
  home: 'KEYCODE_HOME',
  menu: 'KEYCODE_MENU',
  play: 'KEYCODE_MEDIA_PLAY',
  pause: 'KEYCODE_MEDIA_PAUSE',
  playpause: 'KEYCODE_MEDIA_PLAY_PAUSE',
  rewind: 'KEYCODE_MEDIA_REWIND',
  fastforward: 'KEYCODE_MEDIA_FAST_FORWARD',
  tab: 'KEYCODE_TAB',
  escape: 'KEYCODE_ESCAPE',
  esc: 'KEYCODE_ESCAPE',
  space: 'KEYCODE_SPACE',
  backspace: 'KEYCODE_DEL',
  search: 'KEYCODE_SEARCH',
  wakeup: 'KEYCODE_WAKEUP',
};

/** A key name, KEYCODE_* name or number as an `input keyevent` argument. */
export function keycode(name) {
  const text = String(name);
  if (/^KEYCODE_[A-Z0-9_]+$/.test(text) || /^\d+$/.test(text)) return text;
  const code = KEYS[text.toLowerCase()];
  if (!code)
    throw fail(
      `Unknown key "${text}". Use KEYCODE_* or one of: ${Object.keys(KEYS).join(' ')}`,
      2,
    );
  return code;
}

/** `input text` wants %s for a space; the device shell needs the quoting. */
export const inputText = (text) => quote(String(text).replaceAll(' ', '%s'));

/**
 * One input command (`key`, `tap`, `swipe`, `text`, `sleep`) as words, checked
 * before anything runs: `{ shell }` for the device, or `{ sleep }` in ms.
 */
export function inputStep(words) {
  const [verb, ...args] = words;
  if (verb === 'key') {
    if (!args.length) throw fail('key <name...>', 2);
    return { shell: `input keyevent ${args.map(keycode).join(' ')}` };
  }
  if (verb === 'tap') {
    if (args.length !== 2) throw fail('tap <x> <y>', 2);
    return {
      shell: `input tap ${args.map((v) => integer(v, 'tap')).join(' ')}`,
    };
  }
  if (verb === 'swipe') {
    if (args.length < 4 || args.length > 5)
      throw fail('swipe <x1> <y1> <x2> <y2> [ms]', 2);
    return {
      shell: `input swipe ${args.map((v) => integer(v, 'swipe')).join(' ')}`,
    };
  }
  if (verb === 'text') {
    if (!args.length) throw fail('text <string>', 2);
    return { shell: `input text ${inputText(args.join(' '))}` };
  }
  if (verb === 'sleep') return { sleep: integer(args[0], 'sleep') };
  throw fail(`Unknown input "${verb}" (key tap swipe text sleep)`, 2);
}

export const runStep = (dev, step) =>
  step.sleep === undefined ? dev.shell(step.shell) : sleep(step.sleep);

export const runInput = (dev, words) => runStep(dev, inputStep(words));

/** An input script: commands split by `;` or lines; `@file` reads a file. */
export function parseScript(text) {
  let source = text;
  if (text.startsWith('@'))
    try {
      source = readFileSync(text.slice(1), 'utf8');
    } catch (error) {
      throw fail(`--input ${text}: ${error.message}`, 2);
    }
  return source
    .split(/[;\n]/)
    .map((line) => line.replace(/#.*/, '').trim())
    .filter(Boolean)
    .map((line) => line.split(/\s+/));
}

// ---------------------------------------------------------------------------
// Screen

/** A raw `screencap` (a header, then RGBA rows): size and pixel offset. */
export function rawFrame(buffer) {
  const width = buffer.readUInt32LE(0);
  const height = buffer.readUInt32LE(4);
  const offset = buffer.length - width * height * 4;
  if (!width || !height || offset < 12 || offset > 16)
    throw fail('Unexpected screencap format');
  return { width, height, offset };
}

/** Whether every sampled pixel of a raw capture is black. */
export function isBlank(buffer) {
  const { width, height, offset } = rawFrame(buffer);
  const stride = Math.max(1, Math.floor((width * height) / 4096));
  for (let i = 0; i < width * height; i += stride) {
    const at = offset + i * 4;
    if (buffer[at] > 8 || buffer[at + 1] > 8 || buffer[at + 2] > 8)
      return false;
  }
  return true;
}

/**
 * Writes a PNG screenshot. `settle` (seconds) first waits until two raw
 * captures 500 ms apart are identical and not black: the first seconds after
 * a launch are black.
 */
export async function screenshot(dev, out, { settle = 0 } = {}) {
  let settled;
  if (settle > 0) {
    const end = Date.now() + settle * 1000;
    let previous;
    settled = false;
    while (Date.now() < end) {
      const raw = await dev.adb(['exec-out', 'screencap'], {
        binary: true,
        timeout: 30_000,
      });
      if (raw.code === 0 && !isBlank(raw.stdout)) {
        if (previous?.equals(raw.stdout)) {
          settled = true;
          break;
        }
        previous = raw.stdout;
      }
      await sleep(500);
    }
  }
  const shot = await dev.adb(['exec-out', 'screencap', '-p'], {
    binary: true,
    timeout: 30_000,
  });
  if (shot.code !== 0) throw fail(`screencap failed: ${shot.stderr.trim()}`);
  const size = pngSize(shot.stdout);
  const file = path.resolve(out);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, shot.stdout);
  return { path: file, ...size, ...(settled === undefined ? {} : { settled }) };
}

// ---------------------------------------------------------------------------
// Insets, display and the UI tree

const EDGES = ['top', 'right', 'bottom', 'left'];
const zero = () => ({ top: 0, right: 0, bottom: 0, left: 0 });
const larger = (...all) =>
  Object.fromEntries(
    EDGES.map((edge) => [edge, Math.max(...all.map((one) => one[edge]))]),
  );

/** The inset a source's frame makes along the side it lies on. */
function sourceInset([left, top, right, bottom], side, width, height) {
  const inset = zero();
  if (right <= left || bottom <= top) return inset;
  const edge =
    side && side !== 'NONE'
      ? side.toLowerCase()
      : left <= 0 && right >= width
        ? top <= 0
          ? 'top'
          : 'bottom'
        : top <= 0 && bottom >= height
          ? left <= 0
            ? 'left'
            : 'right'
          : undefined;
  if (edge === 'top') inset.top = bottom;
  else if (edge === 'bottom') inset.bottom = height - top;
  else if (edge === 'left') inset.left = right;
  else if (edge === 'right') inset.right = width - left;
  return inset;
}

/**
 * The display and its insets from `dumpsys window`: size, rotation, every
 * inset type the window manager lists (status bar, navigation bar, IME,
 * gestures...), the cutout, and the safe area (system bars and cutout).
 */
export function parseWindow(dump) {
  const size = /\bcur=(\d+)x(\d+)/.exec(dump);
  if (!size) throw fail('No display size in dumpsys window');
  const width = Number(size[1]);
  const height = Number(size[2]);
  // The display's own inset state, before the per-window control map.
  const start = dump.indexOf('WindowInsetsStateController');
  const end = dump.indexOf('Control map:', start);
  const section =
    start >= 0 ? dump.slice(start, end > start ? end : undefined) : dump;
  const insets = {};
  const visible = {};
  const source =
    /InsetsSource id=\S+ type=(\w+) frame=\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\](?: visibleFrame=\S+)? visible=(\w+)(?:.*?sideHint=(\w+))?/g;
  for (const [, type, ...rest] of section.matchAll(source)) {
    const shown = rest[4] === 'true';
    visible[type] ||= shown;
    const inset = shown
      ? sourceInset(rest.slice(0, 4).map(Number), rest[5], width, height)
      : zero();
    insets[type] = larger(insets[type] ?? zero(), inset);
  }
  const cut =
    /DisplayCutout\{insets=Rect\((-?\d+), (-?\d+) - (-?\d+), (-?\d+)\)/.exec(
      section,
    );
  insets.displayCutout = cut
    ? {
        top: Number(cut[2]),
        right: Number(cut[3]),
        bottom: Number(cut[4]),
        left: Number(cut[1]),
      }
    : zero();
  for (const type of ['statusBars', 'navigationBars', 'captionBar', 'ime'])
    insets[type] ??= zero();
  const systemBars = larger(
    insets.statusBars,
    insets.navigationBars,
    insets.captionBar,
  );
  return {
    viewport: { width, height },
    rotation: Number(/\bmRotation=(\d)/.exec(dump)?.[1] ?? 0),
    cutoutSpec: /cutoutSpec=\{([^}]*)\}/.exec(section)?.[1] ?? '',
    safeArea: larger(systemBars, insets.displayCutout),
    insets,
    ime: { visible: visible.ime === true, height: insets.ime.bottom },
  };
}

const decode = (text) =>
  text
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&#10;', '\n')
    .replaceAll('&amp;', '&');

/** The nodes of a `uiautomator dump`, each with its XML parent. */
export function parseHierarchy(xml) {
  const nodes = [];
  const stack = [];
  for (const match of xml.matchAll(/<node\b([^>]*?)(\/?)>|<\/node>/g)) {
    if (match[0] === '</node>') {
      stack.pop();
      continue;
    }
    const attributes = Object.fromEntries(
      [...match[1].matchAll(/([\w-]+)="([^"]*)"/g)].map(([, key, value]) => [
        key,
        decode(value),
      ]),
    );
    const box = /\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/.exec(
      attributes.bounds ?? '',
    );
    const [left, top, right, bottom] = box
      ? box.slice(1).map(Number)
      : [0, 0, 0, 0];
    const node = {
      id: nodes.length,
      type: attributes.class ?? 'node',
      text: attributes.text || attributes['content-desc'] || undefined,
      resourceId: attributes['resource-id'] || undefined,
      package: attributes.package,
      x: left,
      y: top,
      width: right - left,
      height: bottom - top,
      clipped: false,
      visible: right > left && bottom > top,
      focused: attributes.focused === 'true' || undefined,
      parent: stack.at(-1),
    };
    for (const key of Object.keys(node))
      if (node[key] === undefined) delete node[key];
    nodes.push(node);
    if (match[2] !== '/') stack.push(node.id);
  }
  return nodes;
}

const CONTAINERS = new Set([
  'android.widget.ListView',
  'android.widget.ScrollView',
  'android.widget.HorizontalScrollView',
  'android.widget.GridView',
]);

const holds = (box, x, y) =>
  x >= box.x && y >= box.y && x < box.x + box.width && y < box.y + box.height;

const SEMANTICS_ID = /:id\/semantics-(\d+)(?:-in-(\d+))?$/;

/**
 * The scene's semantic nodes are flat virtual children of one host view
 * (hosts/nativescript/android-semantics.mjs). A host that names each one
 * `smp:id/semantics-<id>[-in-<parent id>]` gives the real semantic parent:
 * the node gets that parent's dump id (`parentFrom: 'semantics'`). A parent
 * uiautomator did not list (off screen) leaves the node under the host view.
 * Returns how many nodes carried a semantics id.
 */
export function semanticParents(nodes) {
  const bySemantics = new Map();
  let named = 0;
  for (const node of nodes) {
    const match = SEMANTICS_ID.exec(node.resourceId ?? '');
    if (!match) continue;
    named++;
    node.semanticsId = Number(match[1]);
    if (match[2] !== undefined) node.semanticsParent = Number(match[2]);
    bySemantics.set(node.semanticsId, node);
  }
  for (const node of nodes) {
    if (node.semanticsId === undefined) continue;
    const parent = bySemantics.get(node.semanticsParent);
    if (parent) {
      node.parent = parent.id;
      node.parentFrom = 'semantics';
    }
    delete node.semanticsParent;
    delete node.resourceId;
  }
  return named;
}

/**
 * Without semantics ids, a virtual node's parent is inferred: they are
 * registered group before contents, so it is the latest earlier sibling
 * container (a list: Row, Column) whose box holds its centre. The centre,
 * not a corner: rows of a page overlap by a label's height, and a tab bar
 * floats over the last row, and neither is inside it.
 */
export function nestVirtualNodes(nodes) {
  const groups = new Map();
  for (const node of nodes)
    if (node.parent !== undefined && node.semanticsId === undefined)
      groups.set(node.parent, [...(groups.get(node.parent) ?? []), node]);
  for (const siblings of groups.values()) {
    if (!siblings.some((node) => CONTAINERS.has(node.type))) continue;
    for (const [index, node] of siblings.entries())
      for (let i = index - 1; i >= 0; i--) {
        const candidate = siblings[i];
        if (
          CONTAINERS.has(candidate.type) &&
          holds(candidate, node.x + node.width / 2, node.y + node.height / 2)
        ) {
          node.parent = candidate.id;
          node.parentFrom = 'inferred';
          break;
        }
      }
  }
  return nodes;
}

/**
 * Marks nodes whose box leaves their parent's box or the viewport as clipped
 * and returns the visible ones: the `--overflow` list.
 */
export function findOverflow(nodes, viewport) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const overflow = [];
  for (const node of nodes) {
    if (!node.visible) continue;
    const beyond = (box) => {
      const sides = {};
      if (node.x < box.x) sides.left = box.x - node.x;
      if (node.y < box.y) sides.top = box.y - node.y;
      if (node.x + node.width > box.x + box.width)
        sides.right = node.x + node.width - box.x - box.width;
      if (node.y + node.height > box.y + box.height)
        sides.bottom = node.y + node.height - box.y - box.height;
      return Object.keys(sides).length ? sides : undefined;
    };
    const parent = byId.get(node.parent);
    const ofViewport = beyond({ x: 0, y: 0, ...viewport });
    const ofParent = parent?.visible ? beyond(parent) : undefined;
    if (!ofViewport && !ofParent) continue;
    node.clipped = true;
    overflow.push({
      id: node.id,
      type: node.type,
      ...(node.text ? { text: node.text } : {}),
      box: [node.x, node.y, node.width, node.height],
      ...(ofParent ? { parent: node.parent, beyondParent: ofParent } : {}),
      ...(ofViewport ? { beyondViewport: ofViewport } : {}),
    });
  }
  return overflow;
}

/** The focused window's package (`dumpsys window`'s mCurrentFocus). */
export const focusedPackage = (dump) =>
  /mCurrentFocus=Window\{\S+ \S+ ([^/\s}]+)/.exec(dump)?.[1];

/** dumpsys window and a uiautomator dump, as the lab's tree. */
export async function uiTree(dev, { overflow = false, all = false } = {}) {
  const dump = await dev.shell('dumpsys window');
  const window = parseWindow(dump);
  const remote = '/data/local/tmp/lab-ui.xml';
  const dumped = await dev.adb(
    ['shell', `uiautomator dump ${remote} >/dev/null && cat ${remote}`],
    { timeout: 60_000 },
  );
  await dev.tryShell(`rm -f ${remote}`);
  if (dumped.code !== 0 || !dumped.stdout.includes('<hierarchy'))
    throw fail(
      `uiautomator dump failed: ${(dumped.stderr || dumped.stdout).trim().slice(0, 300)}`,
    );
  const focus = focusedPackage(dump);
  let nodes = parseHierarchy(dumped.stdout);
  const named = semanticParents(nodes);
  nestVirtualNodes(nodes);
  // The app in front, unless asked for system UI too.
  if (!all && focus) {
    nodes = nodes.filter((node) => node.package === focus);
    const kept = new Set(nodes.map((node) => node.id));
    for (const node of nodes) if (!kept.has(node.parent)) delete node.parent;
  }
  for (const node of nodes) if (node.package === focus) delete node.package;
  const overflowing = findOverflow(nodes, window.viewport);
  return {
    viewport: window.viewport,
    safeArea: window.safeArea,
    rotation: window.rotation,
    package: focus,
    nodes,
    ...(overflow
      ? { overflow: overflowing, exitCode: overflowing.length ? 1 : 0 }
      : {}),
    notes: [
      'uiautomator lists nodes visible to the user, with boxes clipped to the display: a box that ends at a display edge may continue past it.',
      named
        ? `A scene is one GL view: its nodes are the semantic nodes it registers (a role or a label), flat in the dump. ${named} carry their id (semanticsId); ${nodes.filter((node) => node.parentFrom === 'semantics').length} have their semantic parent (parentFrom: semantics); the others hang off the GL view, their parent being the root or a node with no role or label.`
        : 'A scene is one GL view: its nodes are the semantic nodes it registers (a role or a label), flat in the dump; this build names no semantic parent, so parents are inferred from registration order and boxes (parentFrom: inferred).',
    ],
  };
}

// ---------------------------------------------------------------------------
// Frames: Perfetto, with SurfaceFlinger's latency history as the fallback

const VSYNC_NS = 1e9 / 60;
/** Intervals shorter than this are inside a motion; longer ones are rests. */
const MOTION_NS = 100e6;

export const checkPackage = (id) => {
  if (!/^[A-Za-z0-9_.]+$/.test(id ?? ''))
    throw fail(`Bad package name "${id}"`, 2);
  return id;
};

/** Nearest-rank percentile of an ascending list. */
export function percentile(sorted, fraction) {
  if (!sorted.length) return null;
  const rank = Math.ceil(fraction * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))];
}

/**
 * Frame statistics from present times (ns). Intervals under 100 ms are frames
 * inside a motion; one that spans n refreshes lost n - 1 frames of the
 * display (`missedFrames`). Content that draws at its own lower rate (a 30 fps
 * video spans 2 refreshes a frame) misses no frame of its own while it keeps
 * that cadence: `contentFps` is the rate its median interval gives, and
 * `missedContentFrames` counts the frames lost against that cadence.
 */
export function frameStats(times, seconds, vsyncNs = VSYNC_NS) {
  const sorted = [...times].sort((a, b) => a - b);
  const intervals = [];
  for (let i = 1; i < sorted.length; i++) {
    const gap = sorted[i] - sorted[i - 1];
    if (gap < MOTION_NS) intervals.push(gap / 1e6);
  }
  const ascending = [...intervals].sort((a, b) => a - b);
  const ms = (value) => (value === null ? null : Math.round(value * 100) / 100);
  const refreshes = intervals.map((gap) =>
    Math.max(1, Math.round((gap * 1e6) / vsyncNs)),
  );
  const cadence = Math.max(
    1,
    percentile(
      [...refreshes].sort((a, b) => a - b),
      0.5,
    ) ?? 1,
  );
  return {
    seconds,
    frames: sorted.length,
    fps: Math.round((sorted.length / seconds) * 10) / 10,
    frameTimeMs: {
      p50: ms(percentile(ascending, 0.5)),
      p90: ms(percentile(ascending, 0.9)),
      p99: ms(percentile(ascending, 0.99)),
      max: ms(ascending.at(-1) ?? null),
    },
    motionFrames: intervals.length,
    missedFrames: refreshes.reduce((sum, n) => sum + n - 1, 0),
    contentFps: intervals.length
      ? Math.round((1e9 / vsyncNs / cadence) * 10) / 10
      : null,
    missedContentFrames: refreshes.reduce(
      (sum, n) => sum + Math.max(0, Math.round(n / cadence) - 1),
      0,
    ),
  };
}

export function perfettoConfig(pkg, seconds) {
  return [
    'buffers { size_kb: 65536 fill_policy: RING_BUFFER }',
    'data_sources { config { name: "android.surfaceflinger.frametimeline" } }',
    'data_sources { config { name: "linux.process_stats" process_stats_config { scan_all_processes_on_start: true } } }',
    `data_sources { config { name: "linux.ftrace" ftrace_config { atrace_categories: "gfx" atrace_categories: "view" atrace_apps: "${checkPackage(pkg)}" } } }`,
    `duration_ms: ${Math.round(seconds * 1000)}`,
    '',
  ].join('\n');
}

/** SQL that keeps the app's layers: its window and any SurfaceView. */
const appLayer = (column, pkg) =>
  `(instr(${column}, ' ${pkg}/') > 0 OR instr(${column}, '[${pkg}/') > 0 OR ${column} GLOB '${pkg}/*')`;

/**
 * Frames of the app in a trace. SurfaceFlinger pulses a `BufferTX - <layer>`
 * counter for each buffer a layer receives: the app's window for a
 * TextureView scene, a SurfaceView layer for a SurfaceView scene. The scene
 * is the app layer with the most buffers.
 */
export async function analyseTrace(ctx, trace, pkg, seconds) {
  const processor = findTraceProcessor();
  if (!processor) throw fail('trace_processor_shell not found');
  const latches = queryTrace(
    processor.path,
    trace,
    `SELECT t.name AS track, c.ts AS ts FROM counter c JOIN counter_track t ON c.track_id = t.id
     WHERE t.name GLOB 'BufferTX - *' AND ${appLayer('substr(t.name, 12)', pkg)} AND c.value > 0.5
     ORDER BY c.ts`,
  );
  const byLayer = new Map();
  for (const row of latches) {
    const layer = layerName(row.track.slice('BufferTX - '.length));
    byLayer.set(layer, [...(byLayer.get(layer) ?? []), Number(row.ts)]);
  }
  const [layer, times] = [...byLayer].sort(
    (a, b) => b[1].length - a[1].length,
  )[0] ?? [undefined, []];
  const jank = queryTrace(
    processor.path,
    trace,
    `SELECT present_type, jank_type, count(*) AS n FROM actual_frame_timeline_slice
     WHERE ${appLayer('layer_name', pkg)} GROUP BY 1, 2 ORDER BY n DESC`,
  );
  // Frame callbacks the app's threads ran: with no frame drawn, each one is
  // a wakeup an idle scene should not have.
  const callbacks = queryTrace(
    processor.path,
    trace,
    `SELECT count(*) AS n FROM slice s JOIN thread_track tt ON s.track_id = tt.id
     JOIN thread USING (utid) JOIN process p USING (upid)
     WHERE p.name = '${pkg}' AND (s.name = 'AChoreographer_frameCallback' OR s.name GLOB 'Choreographer#doFrame*')`,
  );
  return {
    ...frameStats(times, seconds),
    frameCallbacks: Number(callbacks[0]?.n ?? 0),
    layer,
    layers: Object.fromEntries(
      [...byLayer].map(([name, list]) => [name, list.length]),
    ),
    frameTimeline: Object.fromEntries(
      jank.map((row) => [
        `${row.present_type} / ${row.jank_type}`,
        Number(row.n),
      ]),
    ),
    processor: processor.version,
  };
}

/** A layer name without SurfaceFlinger's id suffix and handle prefix. */
export const layerName = (name) =>
  name.replace(/#\d+$/, '').replace(/^[0-9a-f]{4,8} (?=\S)/, '');

/**
 * Records a Perfetto trace while an optional input script (inputStep steps)
 * runs. `--background-wait` returns once every data source has started, so
 * the first input is in the trace; the device shell then waits for the
 * tracing process to end.
 */
async function perfettoCapture(ctx, dev, pkg, seconds, steps) {
  const name = `${new Date().toISOString().replaceAll(':', '-')}-frames.pftrace`;
  const remote = `/data/misc/perfetto-traces/lab-${Date.now()}.pftrace`;
  const started = await dev.adb(
    ['shell', `perfetto --background-wait --txt -c - -o ${remote}`],
    { input: perfettoConfig(pkg, seconds), timeout: 60_000 },
  );
  const pid = /^\s*(\d+)\s*$/.exec(started.stdout)?.[1];
  if (started.code !== 0 || !pid)
    throw fail(
      `perfetto did not start: ${(started.stderr || started.stdout).trim().slice(-300)}`,
    );
  let inputError;
  try {
    for (const step of steps ?? []) await runStep(dev, step);
  } catch (error) {
    inputError = error;
  }
  const done = await dev.adb(
    [
      'shell',
      `while [ -d /proc/${pid} ]; do sleep 0.1; done; stat -c %s ${remote}`,
    ],
    { timeout: (seconds + 60) * 1000 },
  );
  try {
    if (done.code !== 0 || !(Number(done.stdout.trim()) > 0))
      throw fail(
        `perfetto wrote no trace: ${(done.stderr || done.stdout).trim().slice(-300)}`,
      );
    if (inputError) throw inputError;
    const local = path.join(ctx.scratch, 'perf', name);
    mkdirSync(path.dirname(local), { recursive: true });
    const pulled = await dev.adb(['pull', remote, local], { timeout: 120_000 });
    if (pulled.code !== 0)
      throw fail(`adb pull failed: ${pulled.stderr.trim()}`);
    return local;
  } finally {
    await dev.tryShell(`rm -f ${remote}`);
  }
}

/** The app's buffer layers as SurfaceFlinger names them for --latency. */
export function bufferLayers(list, pkg) {
  const names = new Set();
  for (const line of list.split('\n')) {
    const name = line
      .trim()
      .replace(/^RequestedLayerState\{/, '')
      .replace(/ parentId=.*$/, '')
      .replace(/\}$/, '');
    const bare = layerName(name);
    if (bare.startsWith(`${pkg}/`) || bare.startsWith(`SurfaceView[${pkg}/`))
      names.add(name);
  }
  return [...names];
}

/** Present times (ns) in a `dumpsys SurfaceFlinger --latency` answer. */
export function latencyPresents(text) {
  return text
    .split('\n')
    .slice(1)
    .map((line) => line.trim().split(/\s+/).map(Number))
    .filter(
      (row) =>
        row.length === 3 && row[1] > 0 && row[1] < Number.MAX_SAFE_INTEGER,
    )
    .map((row) => row[1]);
}

/**
 * SurfaceFlinger keeps each layer's last 127 presents; sampled every second
 * they cover a capture of an app that draws under 127 fps.
 */
async function latencyCapture(dev, pkg, seconds, steps) {
  const layers = bufferLayers(
    await dev.shell('dumpsys SurfaceFlinger --list'),
    pkg,
  );
  if (!layers.length) throw fail(`${pkg} has no buffer layer on screen`);
  const presents = new Map(layers.map((layer) => [layer, new Set()]));
  const uptime = async () =>
    Math.round(
      Number((await dev.shell('cat /proc/uptime')).split(' ')[0]) * 1e9,
    );
  const sample = async () => {
    for (const layer of layers)
      for (const ts of latencyPresents(
        await dev.tryShell(`dumpsys SurfaceFlinger --latency ${quote(layer)}`),
      ))
        presents.get(layer).add(ts);
  };
  const start = await uptime();
  const end = Date.now() + seconds * 1000;
  const input = (async () => {
    for (const step of steps ?? []) await runStep(dev, step);
  })();
  while (Date.now() < end) {
    await sleep(Math.min(1000, Math.max(0, end - Date.now())));
    await sample();
  }
  await input;
  const stop = await uptime();
  let best = [];
  let layer;
  for (const [name, set] of presents) {
    const times = [...set].filter((ts) => ts >= start && ts <= stop);
    if (times.length >= best.length) {
      best = times;
      layer = layerName(name);
    }
  }
  return { times: best, layer };
}

/**
 * The app's frames for `seconds` while `steps` (inputStep) run: Perfetto's
 * buffer latches, or the SurfaceFlinger latency history when Perfetto or
 * trace_processor fails.
 */
export async function measureFrames(ctx, dev, pkg, seconds, options = {}) {
  const { steps, source } = options;
  checkPackage(pkg);
  const warnings = [];
  if (source !== 'sf') {
    try {
      const trace = await perfettoCapture(ctx, dev, pkg, seconds, steps);
      const stats = await analyseTrace(ctx, trace, pkg, seconds);
      return { ...stats, source: 'perfetto', raw: trace };
    } catch (error) {
      if (source === 'perfetto' || error.exitCode === 2) throw error;
      warnings.push(`perfetto: ${error.message}`);
    }
  }
  const { times, layer } = await latencyCapture(dev, pkg, seconds, steps);
  return {
    ...frameStats(times, seconds),
    layer,
    source: 'surfaceflinger-latency',
    ...(warnings.length ? { warnings } : {}),
  };
}

/** Context switches of each thread of a process (/proc/<pid>/task). */
export function parseSwitches(text) {
  const threads = {};
  for (const line of text.split('\n')) {
    const [tid, name, ...counts] = line.trim().split('|');
    if (!/^\d+$/.test(tid ?? '')) continue;
    threads[tid] = {
      name,
      switches: counts.reduce(
        (sum, count) => sum + (Number(/\d+/.exec(count)?.[0]) || 0),
        0,
      ),
    };
  }
  return threads;
}

export async function threadSwitches(dev, pid) {
  return parseSwitches(
    await dev.tryShell(
      `cd /proc/${pid}/task && for t in *; do echo "$t|$(cat $t/comm)|$(grep ctxt_switches $t/status | tr '\\n' '|')"; done`,
    ),
  );
}

/** Wakeups per thread between two samples, busiest first. */
export function wakeups(before, after) {
  return Object.entries(after)
    .map(([tid, { name, switches }]) => ({
      tid: Number(tid),
      name,
      wakeups: switches - (before[tid]?.switches ?? 0),
    }))
    .filter((thread) => thread.wakeups > 0)
    .sort((a, b) => b.wakeups - a.wakeups);
}

// ---------------------------------------------------------------------------
// Memory

/** The App Summary of `dumpsys meminfo <package>`, in bytes. */
export function parseMeminfo(text) {
  const kb = (pattern) => {
    const match = pattern.exec(text);
    return match ? Number(match[1]) * 1024 : undefined;
  };
  const totalBytes = kb(/TOTAL PSS:\s+(\d+)/);
  if (totalBytes === undefined) throw fail('No App Summary in dumpsys meminfo');
  // The Pss column sits a few spaces after the label; an empty one (Unknown)
  // must not read the Rss column further right.
  const summary = (label) =>
    kb(new RegExp(`^\\s*${label}:[ \\t]{1,12}(\\d+)`, 'm'));
  const table = (label) => kb(new RegExp(`^\\s*${label}\\s+(\\d+)`, 'm'));
  // GL memory has rows only when the guest allocates it (SwiftShader); with
  // the host GPU there are none and the size is unknown, not 0.
  const gl = ['GL mtrack', 'EGL mtrack', 'Gfx dev']
    .map(table)
    .filter((bytes) => bytes !== undefined);
  return {
    totalBytes,
    rssBytes: kb(/TOTAL RSS:\s+(\d+)/),
    javaHeapBytes: summary('Java Heap'),
    nativeHeapBytes: summary('Native Heap'),
    graphicsBytes: summary('Graphics'),
    codeBytes: summary('Code'),
    unknownBytes: summary('Unknown') ?? table('Unknown'),
    textureBytes: gl.length
      ? gl.reduce((sum, bytes) => sum + bytes, 0)
      : undefined,
  };
}

/** The pid of a running package, or undefined. */
export async function pidOf(dev, pkg) {
  const pid = (await dev.tryShell(`pidof ${checkPackage(pkg)}`)).trim();
  return /^\d+/.test(pid) ? Number(pid.split(/\s+/)[0]) : undefined;
}

// ---------------------------------------------------------------------------
// The verbs `phone` and `tv` share

/**
 * lib/cli.mjs options() with the verb's defaults; a usage error names the
 * verb's usage line.
 */
export function parse(argv, spec, usage, defaults = {}) {
  try {
    const { opts, rest } = options(argv, spec);
    return { values: { ...defaults, ...opts }, positionals: rest };
  } catch (error) {
    if (error.exitCode === EXIT.usage) error.message += `\nusage: ${usage}`;
    throw error;
  }
}

const frameSource = (source) => {
  if (source !== undefined && source !== 'perfetto' && source !== 'sf')
    throw fail('--source perfetto|sf', 2);
  return source;
};

const writeJson = (file, value) => {
  mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
};

/**
 * What an idle scene may do, from an idle system app on these emulators
 * (Settings: 0 frames, 0 frame callbacks, its main thread woken 0.2 times a
 * second). A frame loop wakes the main thread about 60 times a second. The
 * wakeup limit is what catches a loop when the frame callbacks are unknown
 * (the SurfaceFlinger source).
 */
export const IDLE_BASELINE = {
  framesDrawn: 0,
  frameCallbacks: 0,
  mainThreadWakeupsPerSecond: 1,
  source: 'idle Settings app: 0 frames, 0 callbacks, 0.2 main-thread wakeups/s',
};

export const idlePass = ({
  framesDrawn,
  frameCallbacks,
  mainThreadWakeupsPerSecond,
}) =>
  framesDrawn <= IDLE_BASELINE.framesDrawn &&
  (frameCallbacks ?? 0) <= IDLE_BASELINE.frameCallbacks &&
  mainThreadWakeupsPerSecond <= IDLE_BASELINE.mainThreadWakeupsPerSecond;

/**
 * The booted emulator, awake: a display that slept (KEYCODE_SLEEP, a power
 * key) shows black, draws nothing and would pass `idle`. Exit 1 with how to
 * start it when it is not up.
 */
async function ready(ctx, profile) {
  const tools = sdkTools(ctx);
  const dev = adbDevice(tools, serialOf(profile));
  if (!(await bootState(dev)).booted)
    throw fail(
      `${profile.form} (${dev.serial}) is not up: run "lab ${profile.form} up"`,
    );
  const power = await dev.tryShell('dumpsys power | grep mWakefulness=');
  if (!/mWakefulness=Awake/.test(power)) {
    ctx.log?.(`waking ${dev.serial} (${power.trim() || 'state unknown'})`);
    await dev.tryShell('input keyevent KEYCODE_WAKEUP');
    await dev.tryShell('wm dismiss-keyguard');
  }
  return { tools, dev };
}

const packageOf = (ctx, values) => {
  const id = values.package ?? appState(ctx).package;
  if (!id)
    throw fail('No app: pass --package <id>, or build or install first', 2);
  return checkPackage(id);
};

/**
 * A verb that needs the booted device. `check(values, positionals)` validates
 * the arguments first, so a usage error is exit 2 whatever the device's state;
 * what it returns is run's last argument.
 */
const onDevice = (profile, { check, defaults, ...spec }, run) => ({
  ...spec,
  run: async (ctx, argv) => {
    const { values, positionals } = parse(
      argv,
      spec.options ?? {},
      spec.usage,
      defaults,
    );
    const checked = check?.(values, positionals);
    const device = await ready(ctx, profile);
    return run(ctx, device, values, positionals, checked);
  },
});

async function waitFor(read, done, timeoutMs, what) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > end) throw fail(`Timed out waiting for ${what}`, 1, value);
    await sleep(500);
  }
}

const insetsOf = async (dev) => parseWindow(await dev.shell('dumpsys window'));

/**
 * The insets once a change has landed: the watched part differs from
 * `before` and three reads 700 ms apart agree. An overlay lands in about a
 * second; System UI resizes its bars a moment later.
 */
async function settledInsets(dev, before, watched) {
  const key = (window) => JSON.stringify(watched(window));
  const end = Date.now() + 10_000;
  let last = await insetsOf(dev);
  let changed = key(last) !== key(before);
  let stable = 0;
  while (Date.now() < end) {
    await sleep(700);
    const next = await insetsOf(dev);
    stable = JSON.stringify(next) === JSON.stringify(last) ? stable + 1 : 0;
    changed ||= key(next) !== key(before);
    last = next;
    if (changed && stable >= 2) return last;
  }
  throw fail('The display did not settle in 10 s', 1, last);
}

/** Settings verbs both forms have: ime, insets, fontscale, dark. */
export function sharedSettings(profile) {
  return {
    insets: onDevice(
      profile,
      {
        usage: 'insets',
        summary:
          'Current insets per type (status bar, navigation, cutout, IME)',
      },
      (ctx, { dev }) => insetsOf(dev),
    ),
    ime: onDevice(
      profile,
      {
        usage: 'ime <show [x y]|hide|status>',
        summary: 'Whether the soft keyboard is up and how tall; show taps x y',
        check: (values, [action = 'status', x, y]) => {
          if (!['show', 'hide', 'status'].includes(action))
            throw fail('ime <show [x y]|hide|status>', 2);
          return {
            action,
            tap: x === undefined ? undefined : inputStep(['tap', x, y]),
          };
        },
      },
      async (ctx, { dev }, values, positionals, { action, tap }) => {
        const state = async () => {
          const window = await insetsOf(dev);
          const shown = /mInputShown=true/.test(
            await dev.tryShell('dumpsys input_method'),
          );
          return { ...window.ime, inputShown: shown };
        };
        if (action === 'status') return state();
        // The first keyboard after a boot can take several seconds.
        if (action === 'show') {
          if (tap) await runStep(dev, tap);
          else if (!(await state()).visible)
            throw fail(
              'ime show needs the x y of a text field to tap: nothing opens the keyboard without one',
              2,
            );
          return waitFor(state, (s) => s.visible, 15_000, 'the keyboard');
        }
        if ((await state()).visible)
          await dev.shell('input keyevent KEYCODE_BACK');
        return waitFor(
          state,
          (s) => !s.visible,
          15_000,
          'the keyboard to close',
        );
      },
    ),
    fontscale: onDevice(
      profile,
      {
        usage: 'fontscale [n]',
        summary: 'System font scale (1 is default; up restores it)',
        check: (values, [scale]) =>
          scale === undefined ? undefined : number(scale, 'fontscale', 0.5, 3),
      },
      async (ctx, { dev }, values, positionals, scale) => {
        if (scale !== undefined)
          await dev.shell(`settings put system font_scale ${scale}`);
        const now = (await dev.shell('settings get system font_scale')).trim();
        return { fontScale: now === 'null' ? 1 : Number(now) };
      },
    ),
    dark: onDevice(
      profile,
      {
        usage: 'dark [on|off]',
        summary: 'System dark theme (night mode; up restores the default)',
        check: (values, [mode]) => {
          if (mode !== undefined && !['on', 'off'].includes(mode))
            throw fail('dark <on|off>', 2);
        },
      },
      async (ctx, { dev }, values, [mode]) => {
        if (mode)
          await dev.shell(`cmd uimode night ${mode === 'on' ? 'yes' : 'no'}`);
        const now = await dev.shell('cmd uimode night');
        return { dark: /Night mode: yes/.test(now) };
      },
    ),
  };
}

/** A verb this form does not have, with the reason (exit 3). */
export const unsupported = (usage, reason) => ({
  usage,
  summary: `unsupported: ${reason}`,
  lease: false,
  run: async () => {
    throw fail(reason, 3, { unsupported: true, reason });
  },
});

/** What `lab doctor` checks for one form: SDK tools, image, KVM, JDK. */
export function androidDoctor(profile, probe) {
  const tools = sdkTools({ env: probe.env, toolEnv: probe.toolEnv });
  const java = path.join(tools.env.JAVA_HOME, 'bin/java');
  let kvm;
  try {
    accessSync('/dev/kvm', constants.R_OK | constants.W_OK);
    kvm = { name: 'kvm', status: 'ok', detail: '/dev/kvm' };
  } catch (error) {
    kvm = { name: 'kvm', status: 'missing', detail: `/dev/kvm: ${error.code}` };
  }
  const image = path.join(tools.sdk, ...profile.image.split(';'));
  const avd = path.join(tools.avdHome, `${profile.avd}.avd`, 'config.ini');
  const processor = findTraceProcessor();
  return [
    probe.file('jdk 21', java, 'Android builds'),
    probe.file('adb', tools.adb, 'every verb'),
    probe.file('emulator', tools.emulator, 'up'),
    probe.file('avdmanager', tools.avdmanager, 'up creates the AVD'),
    tools.aapt2
      ? { name: 'aapt2', status: 'ok', detail: tools.aapt2 }
      : {
          name: 'aapt2',
          status: 'missing',
          detail: 'no SDK build-tools (install, build read APKs with it)',
        },
    probe.file('system image', image, `sdkmanager "${profile.image}"`),
    kvm,
    {
      name: 'avd',
      status: 'ok',
      detail: existsSync(avd)
        ? `${profile.avd} in ${tools.avdHome}`
        : `${profile.avd} is created by the first up`,
    },
    {
      name: 'trace_processor',
      status: processor ? 'ok' : 'warn',
      detail: processor
        ? processor.version
        : 'not found: perf falls back to SurfaceFlinger latency, idle cannot see frame callbacks',
    },
  ];
}

/** The target module for one form: `phone` or `tv`. */
export function androidTarget(form, extra = {}) {
  const profile = PROFILES[form];
  const serial = serialOf(profile);
  return {
    name: form,
    device: serial,
    doctor: (probe) => androidDoctor(profile, probe),
    summary:
      form === 'phone'
        ? `Android phone emulator ${profile.avd} (Pixel 7, API 36, ${serial})`
        : `Android TV emulator ${profile.avd} (1080p, API 36, ${serial})`,
    verbs: {
      up: {
        usage: 'up [--gpu host,swiftshader_indirect] [--wipe]',
        summary: `Create ${profile.avd} on first use and boot it headless`,
        run: async (ctx, argv) => {
          const { values } = parse(
            argv,
            { gpu: 'string', wipe: 'boolean' },
            'up [--gpu mode] [--wipe]',
          );
          return up(ctx, profile, values);
        },
      },
      down: {
        usage: 'down',
        summary: 'Stop the emulator',
        run: async (ctx) => ({
          avd: profile.avd,
          ...(await stopEmulator(sdkTools(ctx), profile)),
        }),
      },
      status: {
        usage: 'status',
        summary: "Running, booted, GPU, the app in front and this agent's app",
        lease: false,
        run: async (ctx) => {
          const tools = sdkTools(ctx);
          const dev = adbDevice(tools, serial);
          const running = emulatorPids(profile).length > 0;
          const boot = running ? await bootState(dev) : { booted: false };
          const app = appState(ctx);
          const result = {
            target: form,
            avd: profile.avd,
            serial,
            running,
            booted: boot.booted,
            avdExists: existsSync(
              path.join(tools.avdHome, `${profile.avd}.avd`, 'config.ini'),
            ),
          };
          if (!boot.booted)
            return { ...result, lastGpu: readState(tools, profile)?.gpu };
          const pid = app.package ? await pidOf(dev, app.package) : undefined;
          return {
            ...result,
            ...(await describe(tools, dev, profile)),
            foreground: focusedPackage(await dev.tryShell('dumpsys window')),
            app: app.package
              ? { package: app.package, apk: app.apk, pid }
              : null,
          };
        },
      },
      build: {
        usage: 'build <appDir>',
        summary: `Scaffold and build an app for ${profile.target} under scratch`,
        lease: false,
        run: (ctx, argv) =>
          buildApp(
            ctx,
            profile,
            parse(argv, {}, 'build <appDir>').positionals[0],
          ),
      },
      install: onDevice(
        profile,
        {
          usage: 'install [artifact.apk]',
          summary: 'adb install -r (the last build by default)',
        },
        (ctx, { dev }, values, [artifact]) => install(ctx, dev, artifact),
      ),
      launch: onDevice(
        profile,
        {
          usage:
            'launch [--arg k=v]... [--deeplink uri] [--package id] [--activity name]',
          summary:
            'Start the app (string extras or a VIEW deep link) and wait for it',
          options: {
            arg: 'list',
            deeplink: 'string',
            package: 'string',
            activity: 'string',
          },
          check: (values) =>
            (values.arg ?? []).flatMap((pair) => {
              const at = pair.indexOf('=');
              if (at < 1) throw fail(`--arg ${pair}: expected key=value`, 2);
              return [
                '--es',
                quote(pair.slice(0, at)),
                quote(pair.slice(at + 1)),
              ];
            }),
        },
        async (ctx, { dev }, values, positionals, extras) => {
          const id = packageOf(ctx, values);
          const activity =
            values.activity ??
            appState(ctx).activity ??
            'com.tns.NativeScriptActivity';
          const intent = values.deeplink
            ? `-a android.intent.action.VIEW -d ${quote(values.deeplink)} ${extras.join(' ')} ${id}`
            : `-n ${id}/${activity} ${extras.join(' ')}`;
          const out = await dev.shell(`am start -W ${intent}`, {
            timeout: 60_000,
          });
          const started = parseAmStart(out);
          if (started.error || started.status !== 'ok')
            throw fail(`am start: ${started.error ?? out.trim().slice(-300)}`);
          return { package: id, ...started, pid: await pidOf(dev, id) };
        },
      ),
      stop: onDevice(
        profile,
        {
          usage: 'stop [--package id]',
          summary: 'Force-stop the app',
          options: { package: 'string' },
        },
        async (ctx, { dev }, values) => {
          const id = packageOf(ctx, values);
          await dev.shell(`am force-stop ${id}`);
          return { package: id, stopped: true };
        },
      ),
      key: onDevice(
        profile,
        {
          usage: 'key <name...> [--gap ms]',
          summary:
            'Key presses: Up Down Left Right Select Back Home Menu ... or KEYCODE_*',
          options: { gap: 'string' },
          check: (values, names) => {
            if (!names.length) throw fail('key <name...>', 2);
            return {
              codes: names.map(keycode),
              gap:
                values.gap === undefined
                  ? 0
                  : number(values.gap, 'gap', 0, 60_000),
            };
          },
        },
        async (ctx, { dev }, values, names, { codes, gap }) => {
          if (!gap) await runInput(dev, ['key', ...codes]);
          else
            for (const [i, code] of codes.entries()) {
              if (i) await sleep(gap);
              await runInput(dev, ['key', code]);
            }
          return { keys: codes };
        },
      ),
      tap: onDevice(
        profile,
        {
          usage: 'tap <x> <y>',
          summary: 'Tap at device pixels',
          check: (values, args) => inputStep(['tap', ...args]),
        },
        async (ctx, { dev }, values, args, step) => {
          await runStep(dev, step);
          return { tap: args.map(Number) };
        },
      ),
      swipe: onDevice(
        profile,
        {
          usage: 'swipe <x1> <y1> <x2> <y2> <ms>',
          summary: 'Swipe in device pixels',
          check: (values, args) => inputStep(['swipe', ...args]),
        },
        async (ctx, { dev }, values, args, step) => {
          await runStep(dev, step);
          return { swipe: args.map(Number) };
        },
      ),
      text: onDevice(
        profile,
        {
          usage: 'text <string>',
          summary: 'Type text into the focused field',
          check: (values, words) => inputStep(['text', ...words]),
        },
        async (ctx, { dev }, values, words, step) => {
          await runStep(dev, step);
          return { text: words.join(' ') };
        },
      ),
      shot: onDevice(
        profile,
        {
          usage: 'shot [out.png] [--settle seconds]',
          summary: 'PNG screenshot at the display resolution',
          options: { settle: 'string' },
          check: (values) =>
            values.settle === undefined
              ? 0
              : number(values.settle, 'settle', 0, 120),
        },
        (ctx, { dev }, values, [out], settle) =>
          screenshot(
            dev,
            out ?? path.join(ctx.scratch, `shot-${Date.now()}.png`),
            { settle },
          ),
      ),
      tree: onDevice(
        profile,
        {
          usage: 'tree [--overflow] [--all] [--out file.json]',
          summary:
            'UI tree (uiautomator) with viewport and safe area; --overflow exits 1 on overflow',
          options: {
            overflow: 'boolean',
            all: 'boolean',
            out: 'string',
          },
        },
        async (ctx, { dev }, values) => {
          const tree = await uiTree(dev, values);
          if (values.out) writeJson(values.out, tree);
          return tree;
        },
      ),
      perf: onDevice(
        profile,
        {
          usage:
            'perf --seconds N [--input "key Down; sleep 500; swipe ..."|@file] [--out file.json] [--source perfetto|sf] [--package id]',
          summary:
            'Frame times of the app (Perfetto buffer latches) while an input script runs',
          options: {
            seconds: 'string',
            input: 'string',
            out: 'string',
            source: 'string',
            package: 'string',
          },
          defaults: { seconds: '10' },
          check: (values) => ({
            seconds: number(values.seconds, 'seconds', 1, 600),
            source: frameSource(values.source),
            // The whole script is checked before the trace starts.
            steps: values.input
              ? parseScript(values.input).map(inputStep)
              : undefined,
          }),
        },
        async (ctx, { dev, tools }, values, positionals, checked) => {
          const id = packageOf(ctx, values);
          if (!(await pidOf(dev, id))) throw fail(`${id} is not running`);
          const { seconds, ...options } = checked;
          const result = await measureFrames(ctx, dev, id, seconds, options);
          const state = readState(tools, profile);
          const out = {
            package: id,
            ...result,
            gpu: state?.gpu,
            accelerated: state?.accelerated,
            ...(state?.accelerated
              ? {}
              : {
                  note: "The emulator renders on the CPU: frame times are not a GPU's",
                }),
          };
          if (values.out) writeJson(values.out, out);
          return out;
        },
      ),
      idle: onDevice(
        profile,
        {
          usage:
            'idle --seconds N [--settle seconds] [--source perfetto|sf] [--package id]',
          summary:
            'Frames and thread wakeups with no input after settling: an idle scene draws 0',
          options: {
            seconds: 'string',
            settle: 'string',
            package: 'string',
            source: 'string',
          },
          defaults: { seconds: '10', settle: '3' },
          check: (values) => ({
            seconds: number(values.seconds, 'seconds', 1, 600),
            settleSeconds: number(values.settle, 'settle', 0, 120),
            source: frameSource(values.source),
          }),
        },
        async (ctx, { dev }, values, positionals, checked) => {
          const { seconds, settleSeconds, source } = checked;
          const id = packageOf(ctx, values);
          const pid = await pidOf(dev, id);
          if (!pid) throw fail(`${id} is not running`);
          await sleep(settleSeconds * 1000);
          const before = await threadSwitches(dev, pid);
          const from = Date.now();
          const frames = await measureFrames(ctx, dev, id, seconds, {
            source,
          });
          const after = await threadSwitches(dev, pid);
          const elapsed = (Date.now() - from) / 1000;
          const threads = wakeups(before, after);
          const perSecond = (count) => Math.round((count / elapsed) * 10) / 10;
          const total = threads.reduce(
            (sum, thread) => sum + thread.wakeups,
            0,
          );
          const main = perSecond(
            threads.find((thread) => thread.tid === pid)?.wakeups ?? 0,
          );
          const pass = idlePass({
            framesDrawn: frames.frames,
            frameCallbacks: frames.frameCallbacks,
            mainThreadWakeupsPerSecond: main,
          });
          return {
            package: id,
            seconds,
            settleSeconds,
            framesDrawn: frames.frames,
            frameCallbacks: frames.frameCallbacks,
            layer: frames.layer,
            wakeups: total,
            wakeupsPerSecond: perSecond(total),
            mainThreadWakeupsPerSecond: main,
            busiestThreads: threads.slice(0, 5),
            baseline: IDLE_BASELINE,
            pass,
            source: frames.source,
            ...(frames.warnings ? { warnings: frames.warnings } : {}),
            ...(frames.raw ? { raw: frames.raw } : {}),
            exitCode: pass ? 0 : 1,
          };
        },
      ),
      mem: onDevice(
        profile,
        {
          usage: 'mem [--package id]',
          summary: 'dumpsys meminfo: total PSS, graphics, native and Java heap',
          options: { package: 'string' },
        },
        async (ctx, { dev }, values) => {
          const id = packageOf(ctx, values);
          const text = await dev.shell(`dumpsys meminfo ${id}`);
          if (/No process found/.test(text)) throw fail(`${id} is not running`);
          const raw = path.join(ctx.scratch, `meminfo-${Date.now()}.txt`);
          writeFileSync(raw, text);
          const memory = parseMeminfo(text);
          return {
            package: id,
            ...memory,
            raw,
            ...(memory.textureBytes === undefined
              ? {
                  note: 'No GL rows in meminfo: with -gpu host GL memory is on the host GPU, so textureBytes is unknown',
                }
              : {}),
          };
        },
      ),
      logs: onDevice(
        profile,
        {
          usage:
            'logs [--follow [--seconds N]] [--since 30s] [--tags] [--lines N] [--package id]',
          summary:
            'logcat of the app pid (or the SolidTV/SolidRefresh/SolidMultiplatform tags)',
          options: {
            follow: 'boolean',
            seconds: 'string',
            since: 'string',
            tags: 'boolean',
            lines: 'string',
            package: 'string',
          },
          defaults: { lines: '40' },
          check: (values) => {
            const match =
              values.since === undefined
                ? undefined
                : /^(\d+)(s|m|h)$/.exec(values.since);
            if (values.since !== undefined && !match)
              throw fail('--since <n>s|m|h', 2);
            if (values.seconds !== undefined && !values.follow)
              throw fail('--seconds bounds --follow', 2);
            return {
              back:
                match && Number(match[1]) * { s: 1, m: 60, h: 3600 }[match[2]],
              count: number(values.lines, 'lines', 0, 100_000),
              // A follow holds the device's lease: bound it for agents.
              followMs:
                values.seconds === undefined
                  ? undefined
                  : number(values.seconds, 'seconds', 1, 24 * 3600) * 1000,
            };
          },
        },
        async (ctx, { dev, tools }, values, positionals, checked) => {
          const { back, count, followMs } = checked;
          const id = packageOf(ctx, values);
          const pid = await pidOf(dev, id);
          const filter =
            values.tags || !pid ? ['-s', ...LOG_TAGS] : [`--pid=${pid}`];
          const since = [];
          if (back) {
            const now = Number((await dev.shell('date +%s')).trim());
            since.push('-T', `${now - back}.000`);
          }
          const args = ['logcat', '-v', 'threadtime', ...since, ...filter];
          if (values.follow) {
            const child = spawn(tools.adb, ['-s', dev.serial, ...args], {
              env: tools.env,
              stdio: ['ignore', 'pipe', 'inherit'],
            });
            child.stdout.setEncoding('utf8');
            child.stdout.on('data', (chunk) =>
              process.stdout.write(ctx.redact ? ctx.redact(chunk) : chunk),
            );
            const stop = () => child.kill('SIGINT');
            process.once('SIGINT', stop);
            const limit = followMs && setTimeout(stop, followMs);
            const code = await new Promise((resolve) =>
              child.on('close', resolve),
            );
            clearTimeout(limit);
            process.off('SIGINT', stop);
            return { package: id, pid, followed: true, code };
          }
          const result = await dev.adb(
            [...args.slice(0, 1), '-d', ...args.slice(1)],
            {
              timeout: 60_000,
            },
          );
          const lines = result.stdout.split('\n').filter(Boolean);
          const file = path.join(ctx.scratch, `logcat-${Date.now()}.txt`);
          writeFileSync(file, result.stdout);
          return {
            package: id,
            pid,
            filter: filter.join(' '),
            lines: lines.length,
            file,
            tail: lines.slice(-count),
          };
        },
      ),
      record: onDevice(
        profile,
        {
          usage: 'record <out.mp4> --seconds N',
          summary: 'Screen recording (screenrecord, up to 180 s)',
          options: { seconds: 'string' },
          defaults: { seconds: '10' },
          check: (values) => number(values.seconds, 'seconds', 1, 180),
        },
        async (ctx, { dev }, values, [out], seconds) => {
          const file = path.resolve(
            out ?? path.join(ctx.scratch, `record-${Date.now()}.mp4`),
          );
          const remote = `/data/local/tmp/lab-record-${Date.now()}.mp4`;
          await dev.shell(`screenrecord --time-limit ${seconds} ${remote}`, {
            timeout: (seconds + 30) * 1000,
          });
          mkdirSync(path.dirname(file), { recursive: true });
          const pulled = await dev.adb(['pull', remote, file], {
            timeout: 120_000,
          });
          await dev.tryShell(`rm -f ${remote}`);
          if (pulled.code !== 0)
            throw fail(`adb pull failed: ${pulled.stderr.trim()}`);
          return { path: file, seconds, bytes: statSync(file).size };
        },
      ),
      ...sharedSettings(profile),
      ...extra,
    },
  };
}

/** Phone-only verbs: rotation, cutout and navigation mode. */
export function phoneSettings(profile) {
  const ROTATIONS = {
    portrait: 0,
    landscape: 1,
    'reverse-portrait': 2,
    'reverse-landscape': 3,
  };
  return {
    rotate: onDevice(
      profile,
      {
        usage: 'rotate <portrait|landscape|reverse-landscape>',
        summary: 'Lock the display rotation (up restores portrait)',
        check: (values, [name]) => {
          if (!Object.hasOwn(ROTATIONS, name ?? ''))
            throw fail(`rotate <${Object.keys(ROTATIONS).join('|')}>`, 2);
        },
      },
      async (ctx, { dev }, values, [name]) => {
        let window = await insetsOf(dev);
        await dev.shell('settings put system accelerometer_rotation 0');
        await dev.shell(`settings put system user_rotation ${ROTATIONS[name]}`);
        if (window.rotation !== ROTATIONS[name]) {
          const from = window.rotation;
          window = await settledInsets(dev, window, (w) => w.rotation).catch(
            async () => {
              // The Pixel launcher, for one, is portrait only.
              const front = focusedPackage(
                await dev.tryShell('dumpsys window'),
              );
              throw fail(
                `The display stayed at rotation ${from}: ${front ?? 'the app in front'} fixes its orientation. The rotation applies to the next app that allows it.`,
                1,
                { rotation: name, applied: false, front },
              );
            },
          );
        }
        return {
          rotation: name,
          viewport: window.viewport,
          safeArea: window.safeArea,
        };
      },
    ),
    cutout: onDevice(
      profile,
      {
        usage: `cutout [none|device|${CUTOUTS.join('|')}]`,
        summary:
          'Display cutout: the Pixel 7 hole (device), an emulated shape or none',
        check: (values, [name]) => {
          if (
            name !== undefined &&
            name !== 'device' &&
            name !== 'none' &&
            !CUTOUTS.includes(name)
          )
            throw fail(`cutout <none|device|${CUTOUTS.join('|')}>`, 2);
        },
      },
      async (ctx, { dev }, values, [name]) => {
        const list = () => dev.tryShell('cmd overlay list');
        let window;
        if (name !== undefined && cutoutOf(await list(), profile) !== name) {
          const before = await insetsOf(dev);
          await setCutout(dev, profile, name);
          window = await settledInsets(dev, before, (w) => [
            w.cutoutSpec,
            w.insets.displayCutout,
          ]);
        } else window = await insetsOf(dev);
        return {
          cutout: cutoutOf(await list(), profile),
          displayCutout: window.insets.displayCutout,
          safeArea: window.safeArea,
          ...(name === undefined
            ? {}
            : {
                note: 'System UI can resize the status and navigation bars for a new cutout late (seen: only at the next change); the cutout insets are current.',
              }),
        };
      },
    ),
    nav: onDevice(
      profile,
      {
        usage: 'nav [gesture|3button]',
        summary:
          'Navigation mode (recreates the activity; up restores gesture)',
        check: (values, [name]) => {
          if (name !== undefined && !Object.hasOwn(NAVIGATION, name))
            throw fail(`nav <${Object.keys(NAVIGATION).join('|')}>`, 2);
        },
      },
      async (ctx, { dev }, values, [name]) => {
        // navigation_mode: 0 three buttons, 1 two buttons, 2 gestures.
        const mode = async () =>
          ({ 0: '3button', 1: '2button', 2: 'gesture' })[
            (await dev.shell('settings get secure navigation_mode')).trim()
          ] ?? 'unknown';
        let window = await insetsOf(dev);
        if (name !== undefined && (await mode()) !== name) {
          await setNavigation(dev, name);
          await waitFor(mode, (m) => m === name, 10_000, `${name} navigation`);
          window = await settledInsets(
            dev,
            window,
            (w) => w.insets.navigationBars,
          );
        }
        return {
          nav: await mode(),
          navigationBars: window.insets.navigationBars,
          safeArea: window.safeArea,
        };
      },
    ),
  };
}
