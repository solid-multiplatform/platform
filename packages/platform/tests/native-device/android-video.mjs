#!/usr/bin/env node
// Runs the Media3 engine and `<Video>` on an Android emulator: an app made
// with the CLI, with the video package added as a user adds it, whose scene
// is ./android-video/app.tsx. Run from packages/platform after a build:
//
//   node tests/native-device/android-video.mjs --serial emulator-<port> \
//     --app <directory> [--form phone|tv] [--build] [--out <directory>]
//     [--pip-loop <rounds>]
//
// `--app` is the generated app; `--build` creates it when it does not exist
// (pack, init, install, add video) and builds the APK. Without `--build` the
// APK is expected from an earlier run.
//
// Checked, in the app: the player conformance suite against the engine the
// generated entry installed, on a surface of the host. Checked from outside,
// in a screenshot of a red scene with one `<Video>` playing a plain green
// clip: the green is there, it is the size of the node, and it fills the hole
// the scene cut for it. Then half out of a clipping parent: none of the green
// is outside the parent. Then picture-in-picture, which the app's config asks
// for: `enterPip` pins the task (`dumpsys activity`) and the small window
// shows the clip and nothing of the scene; `exitPip` brings the scene back
// with the clip in its hole; and with `setAutoPip`, Home pins the task. The
// package is uninstalled afterwards. Only emulators are accepted.
//
// `--pip-loop <rounds>` runs only picture-in-picture, entered and left
// through the player that many times; each time the full scene must be on
// screen within 500 ms of the task leaving the pinned mode, with the clip at
// its node's place and size. The 500 ms is wall-clock time that includes the
// system's expand animation: it grows with the load of the machine.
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
import {
  mediaSessionRecords,
  playbackServiceRecord,
} from './android-media-session.mjs';
import { inFront, resumedActivity } from './android-probe.mjs';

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
    else if (name === 'pip-loop') result.rounds = Number(argv[++i]);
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

function build(app, form) {
  const targetName = form === 'tv' ? 'android-tv' : 'android';
  const target = path.join(app, 'targets', targetName);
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
      targetName,
    ]);
    run('corepack', ['pnpm', 'install'], app);
    // The app asks for picture-in-picture in its config; the build writes
    // the manifest entry.
    const settings = path.join(app, 'solid-platform.config.json');
    writeFileSync(
      settings,
      JSON.stringify(
        {
          ...JSON.parse(readFileSync(settings, 'utf8')),
          video: {
            pictureInPicture: form === 'phone',
            backgroundPlayback: form === 'phone',
          },
        },
        null,
        2,
      ) + '\n',
    );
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
  run('corepack', ['pnpm', 'build', targetName], app);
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

async function until(read, timeout, what, interval = 500) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > end) throw new Error('Timed out waiting for ' + what);
    await sleep(interval);
  }
}

async function drive({ serial, app, out, form, rounds }) {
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
    // `--pip-loop`: the app reads the count when it starts.
    if (rounds > 0)
      shell(
        `run-as ${id} sh -c 'mkdir -p files && echo ${rounds} > files/pip-loop'`,
      );
    shell('input keyevent KEYCODE_WAKEUP');
    shell('wm dismiss-keyguard');
    shell(`am start -W -n ${id}/com.tns.NativeScriptActivity`);
    console.log(
      `     Android ${shell('getprop ro.build.version.release').trim()} (API ${shell('getprop ro.build.version.sdk').trim()}), ${shell('getprop ro.product.model').trim()}`,
    );

    const save = (name) => {
      const png = path.join(out, `android-video-${name}.png`);
      writeFileSync(png, adb(['exec-out', 'screencap', '-p'], 'buffer'));
      console.log('     ' + png);
    };
    /** Lets the app go on: it waits for this file after each step. */
    const go = (name) => shell(`run-as ${id} touch files/${name}`);
    const failure = () => {
      const result = read();
      if (result?.failure) throw new Error('The app failed: ' + result.failure);
      return result;
    };
    const step = (name) =>
      until(
        () => (failure()?.pip?.steps.includes(name) ? read() : undefined),
        30000,
        'the app to reach "' + name + '"',
      );
    // The task's line in the activity dump says which windowing mode it is in.
    const pinned = () =>
      shell('dumpsys activity activities')
        .split('\n')
        .some(
          (line) =>
            line.includes('Task{') &&
            line.includes(id) &&
            line.includes('mode=pinned'),
        );
    // Android may report leaving PiP before the shrinking window has been
    // replaced by a full scene frame. Wait for the background at both edges,
    // capturing back to back (one capture takes about 150 ms). Returns the
    // frame; `waited` is how long it took.
    const fullScene = async (name) => {
      const start = Date.now();
      try {
        const frame = await until(
          () => {
            const shot = capture(emulator);
            const y = Math.floor(shot.height / 2);
            return (
              near(shot.at(4, y), RED, 30) &&
              near(shot.at(shot.width - 5, y), RED, 30) &&
              shot
            );
          },
          10000,
          'the full-screen scene frame',
          0,
        );
        frame.waited = Date.now() - start;
        console.log(`     ${name}: full scene after ${frame.waited} ms`);
        return frame;
      } catch (cause) {
        const mode = pinned()
          ? 'the task is still pinned'
          : 'the task has left pinned mode';
        throw new Error(`${name}: the full scene never appeared (${mode})`, {
          cause,
        });
      } finally {
        save(name);
      }
    };
    /**
     * The clip in the scene: the node's size, at the node's left edge, and
     * filling the hole the scene cut for it.
     */
    const inScene = (shot, scene, when) => {
      const scale = shot.width / scene.viewport.width;
      const green = bounds(shot, (pixel) => near(pixel, GREEN, 60));
      assert(green, `${when}: the clip is on screen`);
      const expected = {
        width: scene.box.width * scale,
        height: scene.box.height * scale,
      };
      assert(
        Math.abs(green.width - expected.width) <= 4 &&
          Math.abs(green.height - expected.height) <= 4,
        `${when}: it has the node's size: ${green.width} x ${green.height} px for ${expected.width} x ${expected.height}`,
      );
      assert(
        Math.abs(green.left - scene.box.x * scale) <= 2,
        `${when}: it is at the node's left edge: ${green.left} px for ${scene.box.x * scale}`,
      );
      // The hole, in the rows around the clip: everything there that is not
      // the scene's red. A surface that missed the hole would leave part of
      // it black, or hide part of the clip behind the red.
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
        `${when}: it fills the hole the scene cut: hole ${cut?.width} x ${cut?.height} at ${cut?.left},${cut?.top}; clip at ${green.left},${green.top}`,
      );
      return green;
    };

    if (rounds > 0) {
      // Only enterPip and exitPip, `rounds` times: the scene must be back
      // at full size within 500 ms of the task leaving the pinned mode.
      const { scene } = await until(
        () => (failure()?.scene ? read() : undefined),
        60000,
        'the scene',
      );
      await fullScene('scene');
      const offered = await until(() => failure()?.pip, 30000, 'the loop');
      assert(offered.available, 'the engine offers picture-in-picture');
      const waits = [];
      for (let round = 1; round <= rounds; round++) {
        go('start-' + round);
        await step('entered-' + round);
        await until(pinned, 10000, 'the pinned task');
        // The window settles after its animation.
        await sleep(1000);
        go('entered-' + round);
        await step('left-' + round);
        await until(
          () => !pinned(),
          10000,
          'the task to leave the pinned mode',
          100,
        );
        const back = await fullScene('back-' + round);
        waits.push(back.waited);
        // Laid out for the full window, not the small one's scene scaled
        // up (which is red at both edges too): the clip is at the node's
        // place and size, in its hole.
        inScene(back, scene, 'back-' + round);
      }
      const slow = waits.filter((ms) => ms > 500).length;
      writeFileSync(
        path.join(out, 'android-video-pip-loop.json'),
        JSON.stringify({ rounds, waits }, null, 2) + '\n',
      );
      assert(
        slow === 0,
        `the full scene is back within 500 ms in ${rounds - slow} of ${rounds} rounds (ms: ${waits.join(', ')})`,
      );
      return;
    }

    // The suite, then the scene: a screenshot while the clip is on screen.
    const playing = await until(
      () => (failure()?.scene ? read() : undefined),
      240000,
      'the conformance suite and the scene',
    );
    const first = await fullScene('scene');
    for (const entry of playing.conformance)
      console.log(
        (entry.error ? 'FAIL ' : 'ok   ') +
          'conformance: ' +
          entry.name +
          (entry.error ? '\n       ' + entry.error : ''),
      );
    const failed = playing.conformance.filter((entry) => entry.error);
    assert(
      playing.conformance.length > 0 && failed.length === 0,
      `${playing.conformance.length - failed.length} of ${playing.conformance.length} conformance cases pass on Media3`,
    );
    assert(
      playing.capabilities.rate === true &&
        playing.capabilities.volume === true,
      'the engine reports rate and volume',
    );
    const scene = playing.scene;
    assert(
      scene.errors.length === 0,
      '<Video> reported no error' + scene.errors.join('; '),
    );
    assert(
      scene.state === 'playing' && scene.position > 0.5,
      `<Video> plays: ${scene.state} at ${scene.position.toFixed(2)} s of ${scene.duration}`,
    );
    const green = inScene(first, scene, 'in the scene');
    const scale = first.width / scene.viewport.width;
    assert(
      near(
        first.at(
          green.left + Math.round(green.width / 2),
          green.top + Math.round(28 * scale),
        ),
        RED,
        30,
      ),
      'a scene child is visible over the playing clip',
    );

    // Scrolled up by half in a clipping parent that has the node's old
    // place, the scene drawing nothing around it: the lower half is there,
    // and nothing of the clip is above the parent.
    await until(() => failure()?.cut, 30000, 'the clipped video');
    const half = bounds(capture(emulator), (pixel) => near(pixel, GREEN, 60));
    save('cut');
    assert(
      half &&
        Math.abs(half.top - green.top) <= 2 &&
        Math.abs(half.left - green.left) <= 2 &&
        Math.abs(half.width - green.width) <= 3 &&
        Math.abs(half.height - green.height / 2) <= 3,
      `a clipping parent cuts the clip off: ${half?.width} x ${half?.height} px at ${half?.left},${half?.top} in the parent at ${green.left},${green.top}`,
    );
    go('cut-checked');

    const finish = async () => {
      const result = await until(
        () => (failure()?.done ? read() : undefined),
        20000,
        'the result',
      );
      writeFileSync(
        path.join(out, 'android-video.json'),
        JSON.stringify(result, null, 2) + '\n',
      );
      assert(
        result.scene.later > scene.position,
        `the position advances: ${scene.position.toFixed(2)} to ${result.scene.later.toFixed(2)} s`,
      );
    };
    if (form === 'tv') {
      assert(
        playing.capabilities.pip === false &&
          playing.capabilities.autoPip === false,
        'the TV reports picture-in-picture unavailable',
      );
      await finish();
      return;
    }

    // Picture-in-picture, through the player.
    const offered = await until(() => failure()?.pip, 30000, 'the next step');
    assert(
      offered.available && offered.auto,
      'the engine offers picture-in-picture and entering by itself',
    );
    assert(!pinned(), 'the task is not pinned before');
    go('start');
    await step('entered');
    await until(pinned, 10000, 'the pinned task');
    assert(true, 'enterPip: the task is pinned, and snapshot.pip is true');
    // The window settles after its animation.
    await sleep(1500);
    const small = capture(emulator);
    save('pip');
    const window = bounds(small, (pixel) => near(pixel, GREEN, 60));
    assert(
      window && window.width < first.width / 1.5,
      `the small window shows the clip: ${window?.width} x ${window?.height} px`,
    );
    assert(
      Math.abs(window.width / window.height - 16 / 9) < 0.08,
      `it has the clip's shape: ${(window.width / window.height).toFixed(3)} for 1.778`,
    );
    // Nothing of the scene in it: no red in or around the clip.
    const ring = 12;
    let red = 0;
    for (
      let y = Math.max(0, window.top - ring);
      y < Math.min(small.height, window.top + window.height + ring);
      y++
    )
      for (
        let x = Math.max(0, window.left - ring);
        x < Math.min(small.width, window.left + window.width + ring);
        x++
      )
        if (near(small.at(x, y), RED, 30)) red++;
    assert(
      red === 0,
      `the scene is not in the small window: ${red} red pixels`,
    );
    go('entered');

    await step('left');
    await until(() => !pinned(), 10000, 'the task to leave the pinned mode');
    assert(true, 'exitPip: the task is not pinned, and snapshot.pip is false');
    inScene(await fullScene('back'), scene, 'back in the scene');
    go('left');

    // Entering by itself: the driver leaves the app while the clip plays.
    await step('armed');
    shell('input keyevent KEYCODE_HOME');
    await until(pinned, 10000, 'the pinned task after Home');
    await step('auto-entered');
    assert(true, 'setAutoPip: Home pins the task, and snapshot.pip is true');
    go('auto-entered');
    await step('auto-left');
    await until(() => !pinned(), 10000, 'the task to leave the pinned mode');
    assert(true, 'exitPip brings the app back from there too');
    inScene(await fullScene('auto-back'), scene, 'back after automatic entry');

    const backgroundStep = (phase) =>
      until(
        () => {
          const next = failure()?.background;
          return next?.phase === phase ? next : undefined;
        },
        30000,
        'background playback to reach "' + phase + '"',
      );
    const resumedPackage = () => resumedActivity(emulator)[1];
    const leave = async () => {
      shell('input keyevent KEYCODE_HOME');
      await until(
        () => {
          const resumed = resumedPackage();
          return resumed && resumed !== id;
        },
        10000,
        'the launcher to cover the app',
      );
      assert(!pinned(), 'Home leaves the activity outside picture-in-picture');
    };
    const ownSession = () =>
      mediaSessionRecords(shell('dumpsys media_session'), id);
    const playbackService = () =>
      playbackServiceRecord(shell(`dumpsys activity services ${id}`), id);

    go('start-background');
    await backgroundStep('enabled');
    await leave();
    await until(
      () => /isForeground=true/.test(playbackService()),
      10000,
      'the foreground Media3 service',
    );
    assert(true, 'the Media3 service stays in the foreground after Home');
    const session = await until(
      () => {
        const records = ownSession();
        return (
          records.includes('active=true') &&
          records.includes('Solid Video Probe') &&
          records.includes('Media3') &&
          records
        );
      },
      10000,
      'the app’s active media session with metadata',
    );
    writeFileSync(
      path.join(out, 'android-video-media-session.txt'),
      session + '\n',
    );
    assert(
      true,
      'the app owns an active media session with the title and artist',
    );
    go('home-with-background');
    const advanced = await backgroundStep('advanced');
    assert(
      advanced.after > advanced.before && resumedPackage() !== id,
      `the position advances in the background: ${advanced.before.toFixed(2)} to ${advanced.after.toFixed(2)} s`,
    );
    shell(`am start -n ${id}/com.tns.NativeScriptActivity`);
    await until(() => resumedPackage() === id, 10000, 'the app in front again');
    go('return-from-background');
    await backgroundStep('stopped');
    await until(
      () => !ownSession() && !playbackService(),
      10000,
      'the session and service to stop',
    );
    assert(
      true,
      'stopping playback releases the media session and the service',
    );
    go('stopped-checked');
    await backgroundStep('disabled');
    await leave();
    await backgroundStep('paused');
    assert(
      !ownSession(),
      'Home pauses playback with the background setting off',
    );
    go('pause-checked');

    await finish();
  } catch (error) {
    // Before the app is removed: what was in front when the check failed.
    console.error(`     in front: ${inFront(emulator)}`);
    throw error;
  } finally {
    tryShell('am force-stop ' + id);
    tryShell('pm uninstall ' + id);
    tryShell('input keyevent KEYCODE_HOME');
  }
}

const given = options(process.argv.slice(2));
given.form ??= 'phone';
if (
  !given.app ||
  !given.serial ||
  !['phone', 'tv'].includes(given.form) ||
  (given.rounds !== undefined &&
    !(Number.isInteger(given.rounds) && given.rounds > 0))
) {
  console.error(
    'Usage: android-video.mjs --serial emulator-<port> --app <directory> [--form phone|tv] [--build] [--out <directory>] [--pip-loop <rounds>]',
  );
  process.exit(2);
}
given.app = path.resolve(given.app);
given.out = path.resolve(given.out ?? path.join(given.app, 'evidence'));
try {
  device(given.serial);
  if (given.build) build(given.app, given.form);
  await drive(given);
  console.log(`PASS video on ${given.serial}`);
} catch (error) {
  console.error('FAIL ' + (error.stack ?? error));
  process.exit(1);
}
