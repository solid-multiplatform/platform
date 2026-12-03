#!/usr/bin/env node
// Runs the Media3 engine and `<Video>` on an Android emulator: an app made
// with the CLI, with the video package added as a user adds it, whose scene
// is ./android-video/app.tsx. Run from packages/platform after a build:
//
//   node tests/native-device/android-video.mjs --serial emulator-<port> \
//     --app <directory> [--build] [--out <directory>]
//
// `--app` is the generated app; `--build` creates it when it does not exist
// (pack, init, install, add video) and builds the APK. Without `--build` the
// APK is expected from an earlier run.
//
// Checked, in the app: the player conformance suite against the engine the
// generated entry installed, on a surface of the host. Checked from outside,
// in a screenshot of a red scene with one `<Video>` playing a plain green
// clip: the green is there, it is the size of the node, and it fills the hole
// the scene cut for it. The package is uninstalled afterwards. Only
// emulators are accepted.
import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const framework = path.resolve(here, '../..');
const video = path.resolve(framework, '../video');
const sdk = process.env.ANDROID_SDK_ROOT ?? process.env.ANDROID_HOME;
const adbPath = sdk ? path.join(sdk, 'platform-tools/adb') : 'adb';
const CLIP = 'green.webm';
const RED = 0xff0000;
const GREEN = 0x00ff00;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function options(argv) {
  const result = {};
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i].replace(/^--/, '');
    if (name === 'build') result.build = true;
    else result[name] = argv[++i];
  }
  return result;
}

function run(command, args, cwd) {
  const result = spawnSync(command, args, { stdio: 'inherit', cwd });
  if (result.status !== 0)
    throw new Error(`${command} ${args.join(' ')} failed (${result.status})`);
}

const apkOf = (app) => path.join(app, 'video.apk');

function build(app) {
  const target = path.join(app, 'targets/android');
  if (!existsSync(app)) {
    const scratch = path.join(path.dirname(app), path.basename(app) + '-pack');
    mkdirSync(scratch, { recursive: true });
    run('corepack', ['pnpm', 'pack', '--pack-destination', scratch], framework);
    const archive = readdirSync(scratch).find((name) => name.endsWith('.tgz'));
    run('tar', ['-xzf', path.join(scratch, archive), '-C', scratch]);
    run('node', [
      path.join(scratch, 'package/cli/main.mjs'),
      'init',
      app,
      '--targets',
      'android',
    ]);
    run('corepack', ['pnpm', 'install'], app);
    // The video package, as an app gets it: a packed archive and `add video`.
    const packed = path.join(scratch, 'video');
    mkdirSync(packed, { recursive: true });
    run(
      'npm',
      ['pack', '--silent', '--ignore-scripts', '--pack-destination', packed],
      video,
    );
    run(
      'corepack',
      [
        'pnpm',
        'platform',
        'add',
        'video',
        path.join(packed, readdirSync(packed)[0]),
      ],
      app,
    );
    run('corepack', ['pnpm', 'install', '--no-frozen-lockfile'], app);
    run('corepack', ['pnpm', 'install', '--no-frozen-lockfile'], target);
    // The clip goes into the app's bundle, where `asset:///app/` finds it.
    const config = path.join(target, 'webpack.config.js');
    const source = readFileSync(config, 'utf8');
    const anchor = 'chainSolidTV(config);';
    if (source.split(anchor).length !== 2)
      throw new Error('webpack.config.js is not the generated one');
    writeFileSync(
      config,
      source.replace(
        anchor,
        anchor +
          `\n    config.plugin('CopyWebpackPlugin').tap((args) => {\n      args[0].patterns.push({ from: path.resolve(__dirname, '${CLIP}'), to: '${CLIP}' });\n      return args;\n    });`,
      ),
    );
  }
  copyFileSync(path.join(video, 'tests/media', CLIP), path.join(target, CLIP));
  copyFileSync(
    path.join(here, 'android-video/app.tsx'),
    path.join(app, 'src/app.tsx'),
  );
  run('corepack', ['pnpm', 'build', 'android'], app);
  copyFileSync(
    path.join(
      target,
      'platforms/android/app/build/outputs/apk/debug/app-debug.apk',
    ),
    apkOf(app),
  );
}

/** adb against one emulator. Anything else is refused. */
function device(serial) {
  if (!/^emulator-\d+$/.test(serial ?? ''))
    throw new Error('Expected an emulator serial (emulator-<port>)');
  const adb = (args, encoding = 'utf8') =>
    execFileSync(adbPath, ['-s', serial, ...args], {
      encoding,
      maxBuffer: 256 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  const shell = (command) => adb(['shell', command]);
  const tryShell = (command) => {
    try {
      return shell(command);
    } catch (error) {
      return String(error.stdout ?? '');
    }
  };
  return { adb, shell, tryShell };
}

/** A screenshot as pixels (`screencap` without -p: a header, then RGBA). */
function capture({ adb }) {
  const raw = adb(['exec-out', 'screencap'], 'buffer');
  const width = raw.readUInt32LE(0);
  const height = raw.readUInt32LE(4);
  const offset = raw.length - width * height * 4;
  if (raw.readUInt32LE(8) !== 1 || offset < 12 || offset > 16)
    throw new Error('Unexpected screencap format');
  return {
    width,
    height,
    at: (x, y) => raw.readUInt32BE(offset + (y * width + x) * 4) >>> 8,
  };
}

const near = (a, b, tolerance) =>
  Math.abs((a >> 16) - (b >> 16)) <= tolerance &&
  Math.abs(((a >> 8) & 255) - ((b >> 8) & 255)) <= tolerance &&
  Math.abs((a & 255) - (b & 255)) <= tolerance;

/** The box around every pixel `test` accepts; null when there is none. */
function bounds(shot, test) {
  let left = Infinity;
  let top = Infinity;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < shot.height; y++)
    for (let x = 0; x < shot.width; x++)
      if (test(shot.at(x, y))) {
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
  return right < 0
    ? null
    : { left, top, width: right - left + 1, height: bottom - top + 1 };
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
  console.log('ok   ' + message);
}

async function until(read, timeout, what) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > end) throw new Error('Timed out waiting for ' + what);
    await sleep(500);
  }
}

async function drive({ serial, app, out }) {
  const emulator = device(serial);
  const { adb, shell, tryShell } = emulator;
  const id = JSON.parse(
    readFileSync(path.join(app, 'solid-platform.config.json'), 'utf8'),
  ).id;
  if (
    shell('pm list packages')
      .split('\n')
      .includes('package:' + id)
  )
    throw new Error(id + ' is already installed on ' + serial);
  mkdirSync(out, { recursive: true });
  const read = () => {
    try {
      return JSON.parse(shell(`run-as ${id} cat files/video.json`));
    } catch {
      return undefined;
    }
  };
  try {
    adb(['install', '-r', apkOf(app)]);
    shell('input keyevent KEYCODE_WAKEUP');
    shell('wm dismiss-keyguard');
    shell(`am start -W -n ${id}/com.tns.NativeScriptActivity`);
    console.log(
      `     Android ${shell('getprop ro.build.version.release').trim()} (API ${shell('getprop ro.build.version.sdk').trim()}), ${shell('getprop ro.product.model').trim()}`,
    );

    // The scene stage: a screenshot while the clip is on screen.
    const playing = await until(
      () => {
        const result = read();
        return result?.scene || result?.done ? result : undefined;
      },
      240000,
      'the conformance suite and the scene',
    );
    const shot = capture(emulator);
    const png = path.join(out, 'android-video.png');
    writeFileSync(png, adb(['exec-out', 'screencap', '-p'], 'buffer'));
    console.log('     ' + png);
    const result = await until(
      () => (read()?.done ? read() : undefined),
      20000,
      'the result',
    );
    writeFileSync(
      path.join(out, 'android-video.json'),
      JSON.stringify(result, null, 2) + '\n',
    );
    assert(!result.failure, 'the app ran its checks' + (result.failure ?? ''));

    // In the app: the suite against the engine the entry installed.
    for (const entry of result.conformance)
      console.log(
        (entry.error ? 'FAIL ' : 'ok   ') +
          'conformance: ' +
          entry.name +
          (entry.error ? '\n       ' + entry.error : ''),
      );
    const failed = result.conformance.filter((entry) => entry.error);
    assert(
      result.conformance.length > 0 && failed.length === 0,
      `${result.conformance.length - failed.length} of ${result.conformance.length} conformance cases pass on Media3`,
    );
    assert(
      result.capabilities.rate === true && result.capabilities.volume === true,
      'the engine reports rate and volume',
    );

    // `<Video>` in the scene.
    const scene = playing.scene ?? result.scene;
    assert(
      scene && scene.errors.length === 0,
      '<Video> reported no error' + (scene?.errors.join('; ') ?? ''),
    );
    assert(
      scene.state === 'playing' && scene.position > 0.5,
      `<Video> plays: ${scene.state} at ${scene.position.toFixed(2)} s of ${scene.duration}`,
    );
    assert(
      result.scene.later > scene.position,
      `the position advances: ${scene.position.toFixed(2)} to ${result.scene.later.toFixed(2)} s`,
    );

    // From outside: the clip's green in the red scene.
    const scale = shot.width / scene.viewport.width;
    const green = bounds(shot, (pixel) => near(pixel, GREEN, 60));
    assert(green, 'the clip is on screen');
    const expected = {
      width: scene.box.width * scale,
      height: scene.box.height * scale,
    };
    assert(
      Math.abs(green.width - expected.width) <= 4 &&
        Math.abs(green.height - expected.height) <= 4,
      `it has the node's size: ${green.width} x ${green.height} px for ${expected.width} x ${expected.height}`,
    );
    assert(
      Math.abs(green.left - scene.box.x * scale) <= 2,
      `it is at the node's left edge: ${green.left} px for ${scene.box.x * scale}`,
    );
    // The hole the scene cut, in the rows around the clip: everything there
    // that is not the scene's red. A surface that missed the hole would
    // leave part of it black, or hide part of the clip behind the red.
    const top = green.top - Math.round(scene.box.y * scale);
    const cut = bounds(
      {
        width: shot.width,
        height: Math.min(shot.height, green.top + green.height + 8),
        at: (x, y) => (y < green.top - 8 ? RED : shot.at(x, y)),
      },
      (pixel) => !near(pixel, RED, 60),
    );
    assert(
      cut &&
        Math.abs(cut.left - green.left) <= 2 &&
        Math.abs(cut.top - green.top) <= 2 &&
        Math.abs(cut.width - green.width) <= 3 &&
        Math.abs(cut.height - green.height) <= 3,
      `it fills the hole the scene cut: hole ${cut?.width} x ${cut?.height} at ${cut?.left},${cut?.top}; clip at ${green.left},${green.top}`,
    );
    console.log(
      `     scene origin is ${top} px below the top of the screen (system bars)`,
    );
  } finally {
    tryShell('am force-stop ' + id);
    tryShell('pm uninstall ' + id);
    tryShell('input keyevent KEYCODE_HOME');
  }
}

const given = options(process.argv.slice(2));
if (!given.app || !given.serial) {
  console.error(
    'Usage: android-video.mjs --serial emulator-<port> --app <directory> [--build] [--out <directory>]',
  );
  process.exit(2);
}
given.app = path.resolve(given.app);
given.out = path.resolve(given.out ?? path.join(given.app, 'evidence'));
try {
  device(given.serial);
  if (given.build) build(given.app);
  await drive(given);
  console.log(`PASS video on ${given.serial}`);
} catch (error) {
  console.error('FAIL ' + (error.stack ?? error));
  process.exit(1);
}
