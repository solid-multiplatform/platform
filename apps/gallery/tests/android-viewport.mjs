#!/usr/bin/env node
// Run the generated gallery on an Android phone emulator. The window manager
// supplies the display and inset frames. Screenshots and real taps prove the
// scene reaches the edges and the safe-area tab bar remains interactive.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { device } from '../../../packages/platform/tests/native-device/android-probe.mjs';
import { parseDisplay } from '../../../packages/platform/tests/native-device/android-viewport.mjs';

const id = 'dev.solidapp.sona';
const navigation = 'com.android.internal.systemui.navbar.';
const background = 0x08080a;
const surface = 0x111114;
const accent = 0xe2603f;
const [
  serial,
  apk = 'apps/gallery/build/gallery-x86_64.apk',
  out = 'apps/gallery/build/viewport',
] = process.argv.slice(2);
if (!serial)
  throw new Error(
    'Usage: android-viewport.mjs <emulator serial> [apk] [screenshot directory]',
  );
const emulator = device(serial);
const { adb, shell, raw } = emulator;

const wait = async (label, read) => {
  const deadline = Date.now() + 30000;
  let seen;
  do {
    seen = read();
    if (seen) return seen;
    await setTimeout(350);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${label}`);
};

function shot() {
  const pixels = raw('exec-out', 'screencap');
  const width = pixels.readUInt32LE(0);
  const height = pixels.readUInt32LE(4);
  const start = pixels.length - width * height * 4;
  if (pixels.readUInt32LE(8) !== 1 || start < 12 || start > 16)
    throw new Error('Unexpected screencap format');
  return {
    width,
    height,
    at: (x, y) => pixels.readUInt32BE(start + (y * width + x) * 4) >>> 8,
  };
}

function count(image, color, left, top, right, bottom) {
  let matches = 0;
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      const pixel = image.at(x, y);
      if (
        Math.abs((pixel >> 16) - (color >> 16)) <= 3 &&
        Math.abs(((pixel >> 8) & 255) - ((color >> 8) & 255)) <= 3 &&
        Math.abs((pixel & 255) - (color & 255)) <= 3
      )
        matches++;
    }
  }
  return matches;
}

function edgeToEdge(image) {
  const { width, height } = image;
  const left = Math.floor(width / 5);
  const right = width - left;
  const top = Math.floor(height / 5);
  const bottom = Math.floor(height / 2);
  const solid = (rgb, x1, y1, x2, y2) =>
    count(image, rgb, x1, y1, x2, y2) > (x2 - x1) * (y2 - y1) * 0.65;
  return (
    solid(background, left, 1, right, 9) &&
    solid(surface, left, height - 9, right, height - 1) &&
    solid(background, 1, top, 9, bottom) &&
    solid(background, width - 9, top, width - 1, bottom)
  );
}

const setting = (space, name) => shell(`settings get ${space} ${name}`).trim();
const set = (space, name, value) =>
  shell(
    value === 'null'
      ? `settings delete ${space} ${name}`
      : `settings put ${space} ${name} ${value}`,
  );
const navMode = () => setting('secure', 'navigation_mode');
const originalMode = navMode();
const originalAuto = setting('system', 'accelerometer_rotation');
const originalRotation = setting('system', 'user_rotation');
const select = (mode) =>
  shell(`cmd overlay enable-exclusive --category ${navigation}${mode}`);
const density = Number(
  [...shell('wm density').matchAll(/density: (\d+)/g)].at(-1)?.[1],
);
if (!density) throw new Error('Could not read the emulator density');
const px = (dp) => Math.round((dp * density) / 160);
const save = (name) =>
  writeFileSync(
    path.join(out, `${name}.png`),
    raw('exec-out', 'screencap', '-p'),
  );
if (shell(`pm list packages ${id}`).split('\n').includes(`package:${id}`))
  throw new Error(`${id} is already installed on ${serial}`);
mkdirSync(out, { recursive: true });
try {
  if (originalMode !== '2') select('gestural');
  await wait('gesture navigation', () => navMode() === '2');
  set('system', 'accelerometer_rotation', 0);
  set('system', 'user_rotation', 0);
  adb('install', '-r', apk);
  shell('input keyevent KEYCODE_WAKEUP');
  shell('wm dismiss-keyguard');
  shell(`am start -W -n ${id}/com.tns.NativeScriptActivity`);

  for (const [rotation, name] of [
    [0, 'portrait'],
    [1, 'landscape'],
    [3, 'landscape-reversed'],
  ]) {
    set('system', 'user_rotation', rotation);
    const display = await wait(name, () => {
      const dump = shell('dumpsys window displays');
      const state = parseDisplay(dump);
      return (
        state &&
        dump.includes(`mDisplayRotation=ROTATION_${rotation * 90}`) &&
        state.width > state.height === (rotation !== 0) &&
        state.insets.systemBars.top > 0 &&
        state.navigation.bottom > 0 &&
        state
      );
    });
    const {
      width,
      height,
      insets: { safeArea },
    } = display;
    const tile = (width - safeArea.left - safeArea.right) / 4;
    const tabBottom = height - safeArea.bottom;
    const fill = (image, index) =>
      count(
        image,
        accent,
        Math.floor(safeArea.left + tile * index),
        tabBottom - px(69),
        Math.floor(safeArea.left + tile * (index + 1)),
        tabBottom - px(17),
      );
    const active = (index, other) => {
      const image = shot();
      return (
        image.width === width &&
        image.height === height &&
        edgeToEdge(image) &&
        fill(image, index) >= 20 &&
        fill(image, other) < 20
      );
    };
    const tap = (index) =>
      shell(
        `input tap ${Math.round(safeArea.left + tile * (index + 0.5))} ${tabBottom - px(42)}`,
      );
    await wait(`${name} edge-to-edge Library`, () => active(0, 3));
    save(`${name}-library`);
    tap(3);
    await wait(`${name} Settings tap`, () => active(3, 0));
    save(`${name}-settings`);
    tap(0);
    await wait(`${name} Library tap`, () => active(0, 3));
    console.log(
      `PASS ${name}: ${width}x${height}, background behind all edges and Library/Settings taps`,
    );
  }
} finally {
  emulator.tryShell(`pm uninstall ${id}`);
  set('system', 'user_rotation', originalRotation);
  set('system', 'accelerometer_rotation', originalAuto);
  if (originalMode === '0') select('threebutton');
  if (originalMode === '1') select('twobutton');
}
