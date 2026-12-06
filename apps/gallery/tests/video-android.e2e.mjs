// Drives the signed gallery APK on a portrait phone emulator.
// Run after apps/gallery/build.mjs:
//   node apps/gallery/tests/video-android.e2e.mjs emulator-<port> [apk]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  mediaSessionRecords,
  playbackServiceRecord,
} from '../../../packages/platform/tests/native-device/android-media-session.mjs';

const [
  ,
  ,
  serial,
  apk = fileURLToPath(new URL('../build/gallery-x86_64.apk', import.meta.url)),
] = process.argv;
assert.match(
  serial ?? '',
  /^emulator-\d+$/,
  'Expected a phone emulator serial',
);
const sdk = process.env.ANDROID_SDK_ROOT ?? process.env.ANDROID_HOME;
const adbPath = sdk ? path.join(sdk, 'platform-tools/adb') : 'adb';
const id = 'dev.solidapp.sona';
const launcher = `${id}/com.tns.NativeScriptActivity`;
const out = mkdtempSync(path.join(os.tmpdir(), 'gallery-android-video-'));
const adb = (args, encoding = 'utf8') =>
  execFileSync(adbPath, ['-s', serial, ...args], {
    encoding,
    maxBuffer: 32 * 1024 * 1024,
    timeout: 30000,
  });
const shell = (command) => adb(['shell', command]);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, label, timeout = 10000) {
  const deadline = Date.now() + timeout;
  do {
    const value = check();
    if (value) return value;
    await sleep(250);
  } while (Date.now() < deadline);
  throw new Error('Timed out: ' + label);
}
function screenshot() {
  const bytes = adb(['exec-out', 'screencap'], 'buffer');
  const width = bytes.readUInt32LE(0);
  const height = bytes.readUInt32LE(4);
  const header = bytes.length - 4 * width * height;
  assert.equal(bytes.readUInt32LE(8), 1, 'RGBA screen capture');
  assert.ok(header === 12 || header === 16, 'screencap header');
  return {
    width,
    height,
    pixel: (x, y) => bytes.readUInt32BE(header + (y * width + x) * 4) >>> 8,
  };
}
const save = (label) => {
  const file = path.join(out, `${label}.png`);
  writeFileSync(file, adb(['exec-out', 'screencap', '-p'], 'buffer'));
  console.log(file);
};
const tap = (x, y) => shell(`input tap ${Math.round(x)} ${Math.round(y)}`);
const activities = () => shell('dumpsys activity activities');
const onTop = () =>
  /(?:topResumedActivity|mResumedActivity|ResumedActivity)[=:]\s*ActivityRecord\{\S+ \S+ ([^\s/}]+)\//.exec(
    activities(),
  )?.[1] === id;
const pinned = () =>
  activities()
    .split('\n')
    .some(
      (line) =>
        line.includes('Task{') &&
        line.includes(id) &&
        line.includes('mode=pinned'),
    );
const ownSession = () =>
  mediaSessionRecords(shell('dumpsys media_session'), id);
const playing = () => {
  const session = ownSession();
  return (
    session.includes('Studio session') &&
    /state=PlaybackState\s*\{state=(?:PLAYING\(3\)|3)[, }]/.test(session)
  );
};

assert.ok(
  !shell('pm list packages')
    .split('\n')
    .includes('package:' + id),
  `${id} is already installed on ${serial}`,
);
adb(['install', apk]);
try {
  shell('input keyevent KEYCODE_WAKEUP');
  shell('wm dismiss-keyguard');
  shell(`am start -n ${launcher}`);
  await until(onTop, 'the Gallery activity');
  const app = await until(
    () => {
      const shot = screenshot();
      return shot.pixel(4, Math.round(shot.height / 2)) === 0x08080a && shot;
    },
    'the Gallery scene',
    20000,
  );

  // Android uses density-independent scene units. Watch is the second tab;
  // its video is followed by the progress line and the two playback buttons.
  const scale =
    Number(
      [...shell('wm density').matchAll(/density:\s*(\d+)/gi)].at(-1)?.[1],
    ) / 160;
  assert.ok(scale > 0 && app.height > app.width, 'portrait phone density');
  const clipHeight = Math.round(((app.width / scale - 40) * 9) / 16);
  const controlsY = (170 + clipHeight) * scale;
  const content = app.width / scale - 40;
  const playWidth = Math.min(132, content / 2 - 12);
  const pipWidth = Math.min(176, content - playWidth - 12);
  const playX = (20 + playWidth / 2) * scale;
  const pipX = (20 + playWidth + 12 + pipWidth / 2) * scale;
  tap(app.width * 0.3, app.height - 78 * scale);
  await until(() => {
    const session = ownSession();
    return (
      session.includes('Studio session') &&
      /state=PlaybackState\s*\{state=(?:PAUSED\(2\)|2)[, }]/.test(session) &&
      Number(/buffered position=(\d+)/.exec(session)?.[1]) > 0
    );
  }, 'the clip loaded on the Watch screen');
  tap(playX, controlsY);
  await until(playing, 'the Watch clip playing');
  await until(() => {
    const sample = screenshot().pixel(
      Math.round(app.width / 2),
      Math.round((104 + clipHeight / 2) * scale),
    );
    return ((sample >> 16) & 255) > 100 && ((sample >> 8) & 255) > 100;
  }, 'the clip visible through the scene');
  save('watch');

  tap(pipX, controlsY);
  await until(pinned, 'picture-in-picture from the Watch button');
  save('pip');
  shell(`am start -n ${launcher}`);
  await until(
    () => !pinned() && onTop(),
    'return to the Gallery from picture-in-picture',
  );

  if (!playing()) {
    tap(playX, controlsY);
    await until(playing, 'restart the clip');
  }
  shell('input keyevent KEYCODE_HOME');
  await until(
    () =>
      !onTop() &&
      !pinned() &&
      playing() &&
      /isForeground=true/.test(
        playbackServiceRecord(shell(`dumpsys activity services ${id}`), id),
      ),
    'the clip playing in a foreground service after Home',
  );
  console.log(
    'PASS Gallery Watch playback, picture-in-picture, and background audio',
  );
} catch (error) {
  save('failure');
  throw error;
} finally {
  adb(['uninstall', id]);
}
