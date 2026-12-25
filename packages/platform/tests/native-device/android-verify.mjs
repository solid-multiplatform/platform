// The device checks behind `android-probe.mjs verify`: every service the
// Android providers offer is driven through the probe app and then checked
// from outside it with adb. Each check waits on a condition with a bound, no
// fixed sleeps, and every device setting a check changes is put back, also
// when the check fails.
//
// `shared` is for an emulator someone else is using: the checks that would
// change a device-wide setting (battery override, wifi and data, night mode,
// the virtual sensors) only read, and say so in their row.
import {
  APP_LINK_HOST,
  focusedWindow,
  inFront,
  resumedActivity,
} from './android-probe.mjs';
import { checkMobileScene } from './mobile-scene/check.mjs';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { recreationCheck, viewportCheck } from './android-viewport.mjs';
import {
  ANDROID_SERVICES,
  androidServiceSupported,
} from '../../hosts/nativescript/providers/android/requirements.mjs';
import { mediaSessionRecords } from './android-media-session.mjs';
import { idleCheck } from './android-idle.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A USB boot keyboard's HID report descriptor: 8-byte reports. */
const BOOT_KEYBOARD = [
  0x05, 0x01, 0x09, 0x06, 0xa1, 0x01, 0x05, 0x07, 0x19, 0xe0, 0x29, 0xe7, 0x15,
  0x00, 0x25, 0x01, 0x75, 0x01, 0x95, 0x08, 0x81, 0x02, 0x95, 0x01, 0x75, 0x08,
  0x81, 0x01, 0x95, 0x05, 0x75, 0x01, 0x05, 0x08, 0x19, 0x01, 0x29, 0x05, 0x91,
  0x02, 0x95, 0x01, 0x75, 0x03, 0x91, 0x01, 0x95, 0x06, 0x75, 0x08, 0x15, 0x00,
  0x25, 0x65, 0x05, 0x07, 0x19, 0x00, 0x29, 0x65, 0x81, 0x00, 0xc0,
];
/** The HID usages of a keyboard's Right and Left arrows (DPAD_RIGHT, DPAD_LEFT). */
const KEYBOARD_RIGHT = 0x4f;
const KEYBOARD_LEFT = 0x50;

/** Polls `read` until it returns something truthy; throws `what` at the bound. */
async function until(what, read, timeout = 15000, interval = 250) {
  const end = Date.now() + timeout;
  let last;
  for (;;) {
    try {
      last = await read();
      if (last) return last;
    } catch (error) {
      last = error.message;
    }
    if (Date.now() > end)
      throw new Error(
        `${what} (waited ${timeout} ms; last: ${String(last).slice(0, 160)})`,
      );
    await sleep(interval);
  }
}

/** Thrown by a check that cannot run on this device as it is being used. */
class Skipped extends Error {}

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

const near = (a, b, tolerance) =>
  typeof a === 'number' && Math.abs(a - b) <= tolerance;

/**
 * Runs the checks for one form on one emulator. Returns the result object
 * that `verify` prints and writes; `failed` counts the failing rows.
 */
export async function runChecks({ emulator, probe: app, form, shared, only }) {
  const { adb, shell, tryShell } = emulator;
  const id = app.id;
  const rows = [];
  /** Adds a finished row to the result and says so at once. */
  const report = (row) => {
    rows.push(row);
    console.error(`${row.status.padEnd(14)} ${row.service}`);
  };
  const restored = [];
  let restores = [];
  /** Registers how to put back what the running check changes. */
  const restoring = (name, undo) => restores.push({ name, undo });
  /** Puts back what a check changed, whether it passed or not. */
  const restore = async () => {
    const pending = restores.reverse();
    restores = [];
    for (const { name, undo } of pending) {
      try {
        await undo();
        restored.push(name);
      } catch (error) {
        const row = { service: 'restore ' + name, gate: '', ms: 0 };
        failed(row, error);
        report(row);
      }
    }
  };

  const topActivity = () => resumedActivity(emulator);
  const onTop = () => topActivity()[1] === id;
  /** Android lets only the app with input focus read the clipboard. */
  const focused = () => focusedWindow(emulator).startsWith(id + '/');
  /**
   * Marks a row failed with the error, and with what was in front then: a
   * dialog, a chooser or an overlay left by an earlier check shows there.
   */
  const failed = (row, error, status = 'fail') => {
    row.status = status;
    row.detail = `${error.message.split('\n')[0]} [${inFront(emulator)}]`;
    console.error(`${row.service}: ${row.detail}`);
  };
  /**
   * Runs one check into its row. What it changed is put back whether it
   * passed or not, and after a failure the probe starts again: whatever
   * state that left, the next check starts clean.
   */
  const run = async (row, check) => {
    const started = Date.now();
    const preview = row.gate === 'preview';
    try {
      row.detail = await check();
      row.status = 'pass';
    } catch (error) {
      // A default service must be checked; a preview may be left out.
      if (preview && error instanceof Skipped) {
        row.status = 'not checked';
        row.detail = error.message.split('\n')[0];
      } else failed(row, error, preview ? 'preview failed' : 'fail');
      await restore();
      await app.restart().catch(() => {});
    }
    await restore();
    row.ms = Date.now() - started;
    report(row);
  };
  /** Brings the probe back to the front through its own link channel. */
  const front = () =>
    // Asked again while another app's activity is still arriving on top.
    // Not `am start -W`, which the probe's steps use: over an app that is
    // still starting (the browser's first launch) it has not returned in
    // three minutes, though the link was delivered.
    until(
      'probe activity on top',
      () => {
        if (onTop()) return true;
        shell(
          `am start -a android.intent.action.VIEW -d 'solidprobe://run/available?id=front&names=links' ${id} >/dev/null`,
        );
        return false;
      },
      20000,
      1000,
    );
  let uid;
  const ownUid = () =>
    (uid ??= /uid:(\d+)/.exec(
      shell(`cmd package list packages -U ${id}`),
    )?.[1]);
  /** The dump of the probe's own window. */
  const ownWindow = () =>
    tryShell('dumpsys window windows')
      .split(/\n(?=\s*Window #\d+)/)
      .filter(
        (block) => /^\s*Window #\d+/.test(block) && block.includes(id + '/'),
      )
      .join('\n');
  const section = (text, from, to) => {
    const start = text.search(from);
    if (start < 0) return '';
    const rest = text.slice(start);
    const end = rest.slice(1).search(to);
    return end < 0 ? rest : rest.slice(0, end + 1);
  };
  /** Runs a recording step and returns the name of its result file. */
  const record = async (step, args) => {
    const name = app.send(step, args);
    await app.wait(name);
    return name;
  };
  const events = (name) => app.read(name)?.value?.events ?? [];
  /** A later step's answer proves the app handled everything sent before. */
  const settled = () => app.step('available', { names: 'links' });
  /**
   * Holds a key of a USB keyboard for `ms`: `hid` makes the keyboard through
   * /dev/uhid, so the key is real input, which Android repeats itself as it
   * does a remote's. `input keyevent` cannot hold a key: Android does not
   * repeat injected keys, and `--duration` sends one repeat. Returns at
   * once; the keyboard is plugged in for 1.5 s before the press, and
   * removed after the release.
   */
  const holdKey = (usage, ms) => {
    const file = '/data/local/tmp/probe-hold-key.json';
    const report = (key) => ({
      id: 1,
      command: 'report',
      report: [0, 0, key, 0, 0, 0, 0, 0],
    });
    const delay = (duration) => ({ id: 1, command: 'delay', duration });
    const script = [
      {
        id: 1,
        command: 'register',
        name: 'Probe keyboard',
        vid: 0x18d1,
        pid: 0x4ee7,
        bus: 'usb',
        descriptor: BOOT_KEYBOARD,
      },
      delay(1500),
      report(usage),
      delay(ms),
      report(0),
      delay(200),
    ];
    shell(`echo '${script.map((e) => JSON.stringify(e)).join(' ')}' > ${file}`);
    shell(`sh -c 'hid ${file}' >/dev/null 2>&1 &`);
  };

  /**
   * The TV scene's viewport: its 1920x1080 design at the display's pixels per
   * unit, and on each edge the inset of the visible system-bar sources the
   * system reports, in scene units, with the overscan floor under the safe
   * area. Nothing else may reserve room on a TV.
   */
  const tvViewport = async () => {
    const sizes = [
      ...shell('wm size').matchAll(/(?:Physical|Override) size: (\d+)x(\d+)/g),
    ];
    // An override, when there is one, is printed after the physical size.
    const [width, height] = sizes.at(-1).slice(1).map(Number);
    const scale = Math.min(width / 1920, height / 1080);
    const px = { top: 0, right: 0, bottom: 0, left: 0 };
    const sources = new Set();
    for (const [, type, l, t, r, b] of shell('dumpsys window').matchAll(
      /InsetsSource id=\S+ type=(statusBars|navigationBars|captionBar) frame=\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\] visible=true/g,
    )) {
      const [left, top, right, bottom] = [l, t, r, b].map(Number);
      sources.add(type);
      if (top <= 0 && left <= 0 && right >= width)
        px.top = Math.max(px.top, bottom);
      else if (bottom >= height && left <= 0 && right >= width)
        px.bottom = Math.max(px.bottom, height - top);
      else if (left <= 0) px.left = Math.max(px.left, right);
      else if (right >= width) px.right = Math.max(px.right, width - left);
    }
    const v = await app.step('viewport');
    expect(
      v.width === 1920 && v.height === 1080,
      `scene ${v.width}x${v.height}, not the 1920x1080 design`,
    );
    expect(near(v.scale, scale, 1e-6), `scale ${v.scale}, display ${scale}`);
    for (const edge of Object.keys(px)) {
      const measured = px[edge] / scale;
      // What the TV measures is also its overscan kind, which is never less
      // than the SDK's floor: 5% of the 1920x1080 scene on each edge.
      const floor = edge === 'top' || edge === 'bottom' ? 54 : 96;
      for (const [kind, expected] of [
        ['systemBars', measured],
        ['overscan', Math.max(measured, floor)],
        ['safeArea', Math.max(measured, floor)],
      ])
        expect(
          near(v.insets[kind][edge], expected, 0.5),
          `${kind}.${edge} ${v.insets[kind][edge]}, expected ${expected} (the window reports ${measured})`,
        );
      expect(v.insets.ime[edge] === 0, `ime.${edge} ${v.insets.ime[edge]}`);
    }
    const area = Object.values(v.insets.safeArea).join(',');
    return `1920x1080 at ${v.scale} px a unit on a ${width}x${height} display; safe area ${area} (${sources.size ? [...sources].join(', ') : 'no system-bar sources'} in the window's insets)`;
  };

  const boot = await app.restart();
  const installed = new Set(boot.services);
  const preview = new Set(boot.preview);

  const checks = {
    async clipboard() {
      // Right after a start the system's starting window can still hold
      // input focus, and without focus a read gives nothing.
      await until('the probe window has input focus', focused);
      // From Android 13 a copy shows System UI's clipboard overlay for a
      // few seconds; the next check starts once it is gone.
      restoring('clipboard overlay gone', () =>
        until(
          'the clipboard overlay gone',
          () => !/ClipboardOverlay/.test(tryShell('dumpsys window windows')),
          20000,
        ),
      );
      const text = 'probe clip ' + Date.now();
      expect(
        (await app.step('clipboard', { text })) === text,
        'write then read differs',
      );
      expect(
        (await app.step('clipboard-read')) === text,
        'second read differs',
      );
      return 'round trip';
    },
    async share() {
      // Whatever the chooser or its target leave, the next check starts with
      // the probe in front.
      restoring('probe in front after share', front);
      await front();
      const name = app.send('share', { text: 'shared by verify' });
      // With several targets the chooser stays until it is answered; with
      // one, it starts that target and closes by itself (the TV emulator).
      let seen = 0;
      const chooser = await until('share chooser on top, or an answer', () => {
        const [, pkg, activity] = topActivity();
        seen = pkg && pkg !== id ? seen + 1 : 0;
        return seen >= 3
          ? `${pkg}/${activity}`
          : app.read(name)
            ? 'answered'
            : null;
      });
      if (chooser === 'answered') {
        const answer = app.read(name);
        expect(
          answer.ok && answer.value === 'shared',
          'answered ' + JSON.stringify(answer),
        );
        await front();
        return 'the chooser started its only target: shared';
      }
      // The answer comes as the chooser closes. A Back that arrives while it
      // is still opening can be lost: pressed again until there is one.
      const opened = chooser.split('/')[0];
      const answer = await until(
        'an answer once Back dismissed the chooser',
        () => {
          const given = app.read(name);
          if (!given && topActivity()[1] === opened)
            shell('input keyevent KEYCODE_BACK');
          return given;
        },
        20000,
        1500,
      );
      expect(
        answer.ok && answer.value === 'dismissed',
        'answered ' + JSON.stringify(answer),
      );
      return `chooser ${chooser.split('.').pop()} shown, BACK dismissed`;
    },
    async haptics() {
      await app.step('haptics', { ms: '120' });
      await until('vibration in dumpsys vibrator_manager', () =>
        tryShell('dumpsys vibrator_manager').includes(id),
      );
      // The system records the HapticFeedbackConstants value of each
      // feedback; a warning has none of its own and plays LONG_PRESS (0).
      const constants = { selection: 4, success: 16, warning: 0, error: 17 };
      const count = (reason) =>
        tryShell('dumpsys vibrator_manager')
          .split('\n')
          .filter((line) => line.includes(id) && line.includes(reason)).length;
      for (const [effect, constant] of Object.entries(constants)) {
        const reason = `performHapticFeedback(constant=${constant})`;
        const before = count(reason);
        await app.step('haptics', { effect });
        await until(`${effect} as ${reason} in dumpsys vibrator_manager`, () =>
          count(reason) > before ? true : undefined,
        );
      }
      return 'vibrator_manager entries: a 120 ms vibration; selection, success, warning, error as feedback constants 4, 16, 0, 17';
    },
    async deviceInfo() {
      const info = await app.step('deviceInfo');
      expect(
        typeof info.platform === 'string' &&
          typeof info.model === 'string' &&
          info.model.length > 0 &&
          typeof info.osVersion === 'string',
        'unexpected shape: ' + Object.keys(info),
      );
      return `platform ${info.platform}; ${Object.keys(info).sort().join(', ')}`;
    },
    async battery() {
      const shape = (state) =>
        state &&
        state.level >= 0 &&
        state.level <= 1 &&
        typeof state.charging === 'boolean';
      if (shared) {
        expect(shape(await app.step('battery')), 'unexpected shape');
        return 'shape only (shared device: no battery override)';
      }
      restoring('battery', () => shell('dumpsys battery reset'));
      shell('dumpsys battery set level 37');
      shell('dumpsys battery unplug');
      const state = await until('level 0.37, not charging', async () => {
        const value = await app.step('battery');
        return near(value.level, 0.37, 0.001) && value.charging === false
          ? value
          : null;
      });
      shell('dumpsys battery reset');
      return `level ${state.level}, charging ${state.charging}; reset`;
    },
    async memory() {
      const info = await app.step('memory');
      const total =
        Number(/MemTotal:\s+(\d+)/.exec(shell('cat /proc/meminfo'))?.[1]) /
        2 ** 20;
      expect(
        info.deviceMemoryGb > total * 0.7 && info.deviceMemoryGb < total * 1.5,
        `${info.deviceMemoryGb} GiB against MemTotal ${total.toFixed(2)} GiB`,
      );
      expect(typeof info.lowMemory === 'boolean', 'lowMemory is not a boolean');
      expect(
        Number.isInteger(info.appLimitMb) && info.appLimitMb > 0,
        'appLimitMb is ' + info.appLimitMb,
      );
      // Leaving the app: the system's own UI_HIDDEN, which Android 14 and
      // later still send, is moderate pressure. A HIDDEN trim sent by hand
      // is another; Android refuses one to a process in the foreground.
      const pressure = await record('memory-pressure-subscribe');
      shell('input keyevent KEYCODE_HOME');
      await until('moderate pressure after leaving the app', () =>
        events(pressure).includes('moderate'),
      );
      shell(`am send-trim-memory ${id} HIDDEN`);
      await until(
        'moderate pressure after a HIDDEN trim',
        () => events(pressure).filter((each) => each === 'moderate').length > 1,
      );
      await front();
      await app.step('unsubscribe', { name: 'memory-pressure' });
      return `${info.deviceMemoryGb} GiB, MemTotal ${total.toFixed(2)} GiB, appLimitMb ${info.appLimitMb}; leaving the app, then a HIDDEN trim: ${JSON.stringify(events(pressure))}`;
    },
    async display() {
      const info = await app.step('display');
      expect(
        typeof info?.refreshRate === 'number' && info.refreshRate > 0,
        'refresh rate is ' + info?.refreshRate,
      );
      expect(
        info.current === info.refreshRate,
        `displayRefreshRate ${info.current} against displayInfo ${info.refreshRate}`,
      );
      expect(
        Array.isArray(info.supportedRefreshRates) &&
          info.supportedRefreshRates.length > 0,
        'no supported refresh rates',
      );
      expect(
        info.supportedRefreshRates.includes(info.refreshRate),
        `${info.refreshRate} Hz is not one of ${info.supportedRefreshRates}`,
      );
      // The display service reads Display.getMode(); dumpsys reads the same
      // mode through the display manager.
      const mode =
        /fps=([0-9.]+)/.exec(tryShell('dumpsys display')) ??
        /renderFrameRate ([0-9.]+)/.exec(tryShell('dumpsys display'));
      if (mode) {
        expect(
          near(info.refreshRate, Number(mode[1]), 0.5),
          `service ${info.refreshRate} Hz against dumpsys ${mode[1]}`,
        );
      }
      return `${info.refreshRate} Hz; supported ${info.supportedRefreshRates.join(', ')}`;
    },
    async keepAwake() {
      await app.step('keepAwake', { on: '1' });
      await until('KEEP_SCREEN_ON set', () =>
        ownWindow().includes('KEEP_SCREEN_ON'),
      );
      await app.step('keepAwake', { on: '0' });
      await until('KEEP_SCREEN_ON cleared', () => {
        const dump = ownWindow();
        return dump && !dump.includes('KEEP_SCREEN_ON');
      });
      return 'window flag on, then off';
    },
    async orientation() {
      const size = () => {
        const match = /cur=(\d+)x(\d+)/.exec(
          tryShell('dumpsys window displays'),
        );
        return match ? Number(match[1]) - Number(match[2]) : 0;
      };
      const before = Math.sign(size());
      restoring('rotation', async () => {
        await app.attempt('orientation', { lock: 'any' });
        await until(
          'rotation restored',
          () => Math.sign(size()) === before,
          10000,
        );
      });
      await app.step('orientation', { lock: 'landscape' });
      await until('display landscape', () => size() > 0);
      await app.step('orientation', { lock: 'portrait' });
      await until('display portrait', () => size() < 0);
      await app.step('orientation', { lock: 'any' });
      await until('rotation restored', () => Math.sign(size()) === before);
      return 'landscape, portrait, released';
    },
    async systemBars() {
      // What the window asked of the system, read from the system: `apr=`
      // lists the light-bar appearances (a light bar has dark glyphs), and
      // the bars whose visibility is not the default are listed by name.
      const read = () => {
        const dump = ownWindow();
        const appearance = /\bapr=([^\n]*)/.exec(dump)?.[1] ?? '';
        const changed =
          /non-default-visibility types:([^\n]*)/.exec(dump)?.[1] ?? '';
        const bar = (name, flag) => ({
          glyphs: appearance.includes(flag) ? 'dark' : 'light',
          shown: !changed.includes(name),
        });
        return {
          status: bar('statusBars', 'LIGHT_STATUS_BARS'),
          navigation: bar('navigationBars', 'LIGHT_NAVIGATION_BARS'),
        };
      };
      const text = ({ status, navigation }) =>
        [status, navigation]
          .map((bar) => `${bar.glyphs} ${bar.shown ? 'shown' : 'hidden'}`)
          .join(' / ');
      const before = read();
      const wanted = (status, navigation) =>
        text({
          status: { ...before.status, ...status },
          navigation: { ...before.navigation, ...navigation },
        });
      /** Runs the step, then waits for the system to report the bars. */
      const set = async (args, status, navigation) => {
        const bars = wanted(status, navigation);
        await app.step('systemBars', args);
        await until(
          `bars ${bars}`,
          () => text(read()) === bars || expect(false, text(read())),
        );
      };
      const glyphs = (status, navigation) =>
        set({ status, navigation }, { glyphs: status }, { glyphs: navigation });
      // `content` names the glyphs, one bar at a time.
      await glyphs('dark', 'dark');
      await glyphs('light', 'light');
      await glyphs('dark', 'light');
      await glyphs('light', 'dark');
      // NativeScript restyles both bars when the system theme changes. The
      // app's glyphs must outlast that, whichever way the theme goes.
      if (!shared) {
        const night = () =>
          /Night mode: (\w+)/.exec(tryShell('cmd uimode night'))?.[1] ?? 'no';
        const original = night();
        const other = original === 'yes' ? 'no' : 'yes';
        const scheme = { yes: 'dark', no: 'light' };
        restoring('night mode', () => shell(`cmd uimode night ${original}`));
        for (const [mode, status, navigation] of [
          [other, 'dark', 'light'],
          [original, 'light', 'dark'],
        ]) {
          await glyphs(status, navigation);
          shell(`cmd uimode night ${mode}`);
          await until(
            'the app saw the theme change',
            async () => (await app.step('colorScheme')) === scheme[mode],
          );
          // The window's next layout carries its appearance to the system.
          await sleep(1000);
          const bars = wanted({ glyphs: status }, { glyphs: navigation });
          expect(
            text(read()) === bars,
            `after night ${mode}: ${text(read())}, not ${bars}`,
          );
        }
      }
      // Each bar is hidden and shown on its own, whatever it was before.
      await set(
        { statusHidden: '1', navigationHidden: '0' },
        { shown: false },
        { shown: true },
      );
      await set(
        { statusHidden: '0', navigationHidden: '1' },
        { shown: true },
        { shown: false },
      );
      // One style replacing another: both hidden, straight after a style
      // that hid one of them. The restore gives back the bars, not that style.
      await set(
        { statusHidden: '1', navigationHidden: '1' },
        { shown: false },
        { shown: false },
      );
      await set({ restore: '1' }, {}, {});
      return `status / navigation were ${text(before)}: glyphs and visibility of each set, ${shared ? '' : 'glyphs kept across a system theme change, '}then restored`;
    },
    // A rect at the left edge left to the app, in the window manager's
    // record of where edge swipes are the app's; then given back.
    async systemGestures() {
      const excluded = () =>
        [
          ...(
            /mSystemGestureExclusion=SkRegion\((.*)\)$/m.exec(
              tryShell('dumpsys window displays'),
            )?.[1] ?? ''
          ).matchAll(/\((\d+),(\d+),(\d+),(\d+)\)/g),
        ].map((rect) => rect.slice(1).join(','));
      const rect = { x: 0, y: 320, width: 24, height: 96 };
      restoring('system gestures', () => app.attempt('systemGestures'));
      const scale = await app.step('systemGestures', rect);
      const px = [
        Math.floor(rect.x * scale),
        Math.floor(rect.y * scale),
        Math.ceil((rect.x + rect.width) * scale),
        Math.ceil((rect.y + rect.height) * scale),
      ].join(',');
      await until(
        `the window manager excludes ${px}`,
        () => excluded().includes(px),
        5000,
      );
      await app.step('systemGestures');
      await until(
        'the exclusion given back',
        () => !excluded().includes(px),
        5000,
      );
      return `${px} px excluded, then given back`;
    },
    // The keyboard the probe's own field raised goes down on
    // `dismissKeyboard()`, as the input method service sees it (the TV host
    // does not publish the keyboard to the scene).
    async softKeyboard() {
      const shown = () =>
        /\bmInputShown=true\b/.test(tryShell('dumpsys input_method'));
      // The emulator has a hardware keyboard: the software one shows only
      // with this setting, which a shared device keeps as it is.
      const before = tryShell(
        'settings get secure show_ime_with_hard_keyboard',
      ).trim();
      if (shared && before !== '1')
        throw new Skipped(
          'needs show_ime_with_hard_keyboard, not changed on a shared device',
        );
      if (!shared) {
        restoring('show_ime_with_hard_keyboard', () =>
          shell(
            before === 'null'
              ? 'settings delete secure show_ime_with_hard_keyboard'
              : `settings put secure show_ime_with_hard_keyboard ${before}`,
          ),
        );
        shell('settings put secure show_ime_with_hard_keyboard 1');
      }
      restoring('keyboard', () => app.attempt('keyboard', { show: '0' }));
      await app.step('keyboard', { show: '1' });
      await until('the keyboard up', shown, 15000);
      await app.step('dismissKeyboard');
      await until(
        'the keyboard down after dismissKeyboard()',
        () => !shown(),
        15000,
      );
      return "the keyboard the probe's field raised went down on dismissKeyboard()";
    },
    async openExternal() {
      const since = shell("date +'%m-%d %H:%M:%S.000'").trim();
      await app.step('openExternal', { url: 'https://example.com/' });
      // Another app's activity on top, or, where it closes at once, the
      // system's record of having started it for this link.
      const started = new RegExp(
        `START u0 \\{act=android\\.intent\\.action\\.VIEW dat=https://example\\.com[^}]*cmp=(?!${id.replaceAll('.', '\\.')}/)`,
      );
      const how = await until('the link opened in another app', () => {
        const pkg = topActivity()[1];
        if (pkg && pkg !== id) return 'on top';
        return started.test(
          tryShell(`logcat -d -T '${since}' -s ActivityTaskManager:I`),
        )
          ? 'started'
          : null;
      });
      await front();
      return `browser activity ${how}, probe brought back`;
    },
    async links() {
      // Cold: `restart` force-stops the app and starts it with a VIEW intent,
      // which the app reads as its initial link. Warm: a link to the running
      // app, delivered to the subscription.
      const cold = await app.restart();
      expect(cold.form === form, 'cold link did not run the boot step');
      const before = shell(`pidof ${id}`).trim();
      await app.step('available', { names: 'links' });
      expect(
        shell(`pidof ${id}`).trim() === before,
        'warm link restarted the app',
      );
      if (form !== 'phone' || boot.sdk < 31)
        return 'cold (initial) and warm (subscription) custom-scheme VIEW intents';
      // This reserved test domain has no hosted assetlinks.json. Inject an
      // approval for the test package, then let Android resolve the URL itself.
      shell(`pm set-app-links --package ${id} 1 ${APP_LINK_HOST}`);
      const web = { web: true };
      expect(
        (await app.restart(web)).form === form,
        'cold HTTPS link did not boot the app',
      );
      const webPid = shell(`pidof ${id}`).trim();
      await app.step('available', { names: 'links' }, undefined, web);
      expect(
        shell(`pidof ${id}`).trim() === webPid,
        'warm HTTPS link restarted the app',
      );
      return 'cold and warm custom-scheme and HTTPS VIEW intents (emulator domain approval)';
    },
    async connectivity() {
      // Live requests are listed one per line; the log of past ones, which
      // starts each line with a time, is not counted.
      const callbacks = () =>
        (
          tryShell('dumpsys connectivity').match(
            new RegExp(
              `^\\s+NetworkRequest \\[.*RequestorPkg: ${id.replaceAll('.', '\\.')}\\b`,
              'gm',
            ),
          ) ?? []
        ).length;
      const base = callbacks();
      const name = await record('connectivity-subscribe');
      await until('callback registered', () => callbacks() > base);
      let detail = 'shared device: wifi and data left alone';
      /** The system's default network: how it connects, and if to internet. */
      const defaultNetwork = () => {
        const dump = tryShell('dumpsys connectivity');
        const current = /Active default network: (\d+)/.exec(dump)?.[1];
        const line = dump
          .split('\n')
          .find(
            (line) =>
              line.includes(`network{${current}}`) &&
              line.includes('Transports: '),
          );
        return {
          transport: /Transports: (\w+)/.exec(line)?.[1],
          internet: /\bINTERNET\b/.test(line),
        };
      };
      const before = defaultNetwork().transport;
      if (before === 'ETHERNET') {
        // The TV emulator has wired Ethernet and no telephony service.
        // Turning off Wi-Fi and mobile data cannot disconnect its eth0.
        expect(
          await app.step('connectivity'),
          'Ethernet online in the system but offline in the app',
        );
        detail =
          'online on the active Ethernet network; callback registered and removed';
      } else if (!shared) {
        const radios = Object.entries({
          wifi: 'wifi_on',
          data: 'mobile_data',
        }).filter(
          ([, setting]) =>
            tryShell(`settings get global ${setting}`).trim() !== '0',
        );
        const enable = () => {
          for (const [radio] of radios) shell(`svc ${radio} enable`);
        };
        // Mobile data is back within a second or two, wifi several later:
        // a default network that changes hands is the next checks' too.
        restoring('wifi and data', async () => {
          enable();
          await until(
            `the default network on ${before} again`,
            () => {
              const now = defaultNetwork();
              return now.internet && now.transport === before;
            },
            60000,
          );
        });
        shell('svc wifi disable');
        shell('svc data disable');
        await until('offline event', () => events(name).includes(false), 30000);
        enable();
        await until(
          'online event after offline',
          () => events(name).lastIndexOf(true) > events(name).indexOf(false),
          45000,
        );
        // The default network can still change hands as the radios settle
        // (wifi, then mobile data, or back): online() holds once one has.
        await until(
          'online() true after wifi and data came back',
          async () => (await app.step('connectivity')) === true,
          30000,
        );
        detail = `events ${JSON.stringify(events(name))}`;
      } else
        await until(
          'online() true',
          async () => (await app.step('connectivity')) === true,
        );
      // The link the system reports for its default network, which can
      // still be settling after the radios came back.
      const linkOf = () =>
        ({ WIFI: 'wifi', ETHERNET: 'ethernet', CELLULAR: 'cellular' })[
          defaultNetwork().transport
        ];
      const quality = await until(
        "connectionQuality().type is the default network's transport",
        async () => {
          const read = await app.step('connection-quality');
          const link = linkOf();
          if (read && link && read.type === link) return read;
          throw new Error(`${JSON.stringify(read)} on ${link}`);
        },
      );
      detail += `; quality ${JSON.stringify(quality)}`;
      if (!shared) {
        // Data Saver on: saveData, and the subscribers hear of it.
        const heard = events(name).length;
        restoring('Data Saver', () =>
          shell('cmd netpolicy set restrict-background false'),
        );
        shell('cmd netpolicy set restrict-background true');
        await until(
          'saveData after Data Saver on',
          async () =>
            (await app.step('connection-quality'))?.saveData === true &&
            events(name).length > heard,
        );
        shell('cmd netpolicy set restrict-background false');
        await until(
          'no saveData after Data Saver off',
          async () =>
            (await app.step('connection-quality'))?.saveData === false,
        );
        detail += '; Data Saver on and off reached saveData and the subscriber';
      }
      await app.step('unsubscribe', { name: 'connectivity' });
      await until('callback unregistered', () => callbacks() <= base);
      return `${detail}; callback registered while subscribed, none after dispose`;
    },
    async lifecycle() {
      const name = await record('lifecycle-subscribe');
      shell('input keyevent KEYCODE_HOME');
      await until('inactive after HOME', () => events(name).includes(false));
      await front();
      await until(
        'active after relaunch',
        () => events(name).lastIndexOf(true) > events(name).indexOf(false),
      );
      await app.step('unsubscribe', { name: 'lifecycle' });
      return `events ${JSON.stringify(events(name))}`;
    },
    async settings() {
      const value = 'kept-' + Date.now();
      await app.step('settings', { key: 'verify', set: value });
      await until('value in the settings XML', () =>
        tryShell(
          `run-as ${id} cat shared_prefs/solid.settings.probe.xml`,
        ).includes(value),
      );
      await app.restart();
      expect(
        (await app.step('settings', { key: 'verify' })) === value,
        'lost after force-stop',
      );
      return 'XML holds the value; read back after force-stop';
    },
    async secureStorage() {
      const secret = 'plain-' + Date.now();
      const prefs = () =>
        tryShell(
          `run-as ${id} cat shared_prefs/solid.secure.probe.xml 2>/dev/null`,
        );
      // `set` resolves before the file is written: wait for this write, not
      // for an entry an earlier run may have left.
      const before = prefs();
      await app.step('secure', { key: 'verify', set: secret });
      const xml = await until('a new entry in the secure prefs', () => {
        const text = prefs();
        return text.includes('name="verify"') && text !== before ? text : null;
      });
      expect(!xml.includes(secret), 'plaintext found in the prefs file');
      // Everything the app stores, except the probe's own step results.
      const grep = tryShell(
        `run-as ${id} sh -c 'grep -rc ${secret} shared_prefs databases no_backup cache 2>/dev/null'`,
      )
        .split('\n')
        .filter((line) => /:[1-9]\d*$/.test(line.trim()));
      expect(grep.length === 0, 'plaintext found in app data');
      await app.restart();
      expect(
        (await app.step('secure', { key: 'verify' })) === secret,
        'did not decrypt after restart',
      );
      return 'ciphertext in prefs, plaintext grep 0, decrypts after restart';
    },
    async notifications() {
      const permission = 'android.permission.POST_NOTIFICATIONS';
      tryShell(`pm revoke ${id} ${permission}`); // kills the app
      await app.restart();
      const revoked = await app.step('notification-permission');
      expect(revoked !== 'granted', 'granted while revoked');
      shell(`pm grant ${id} ${permission}`);
      await until(
        'permission granted',
        async () => (await app.step('notification-permission')) === 'granted',
      );
      const title = 'Verify ' + Date.now();
      await app.step('notify', { tag: 'verify', title });
      await until('notification posted', () =>
        tryShell('dumpsys notification --noredact').includes(title),
      );
      return `revoked: ${revoked}; granted: posted, in dumpsys notification`;
    },
    async jobs() {
      tryShell(`run-as ${id} rm -f files/probe/job-ran.json`);
      await app.step('job');
      await until(
        'job 7001 ran',
        () => {
          tryShell(`cmd jobscheduler run -f ${id} 7001`);
          return app.read('job-ran')?.value?.jobId === 7001;
        },
        20000,
        1000,
      );
      return 'scheduled an hour out; ran when forced';
    },
    async fileSystem() {
      const result = await app.step('fs');
      expect(result.bytesMatch, 'bytes differ');
      expect(
        JSON.stringify(result.listed).includes('a.txt'),
        'listing lacks a.txt',
      );
      expect(result.existsAfterRemove === false, 'file exists after remove');
      const read = Object.entries(result.refused).filter(
        ([, why]) => why === 'READ',
      );
      expect(
        read.length === 0,
        'read outside the roots: ' + read.map(([path]) => path),
      );
      // A link inside a root that points out of every root.
      const documents = result.directories.documents;
      shell(
        `run-as ${id} sh -c 'echo outside > shared_prefs/verify-outside.txt'`,
      );
      shell(
        `run-as ${id} ln -sfn ../../shared_prefs ${documents}/probe-fs/escape`,
      );
      const escaped = await app.attempt('fs-read', {
        path: 'probe-fs/escape/verify-outside.txt',
      });
      tryShell(
        `run-as ${id} rm -f ${documents}/probe-fs/escape shared_prefs/verify-outside.txt`,
      );
      expect(!escaped.ok, 'read through a symlink that leaves the roots');
      return `round trip; ${Object.keys(result.refused).length} traversals and a symlink escape refused`;
    },
    async locale() {
      const tag = await app.step('locale');
      expect(
        /^[a-z]{2,3}(-[A-Za-z0-9]+)*$/.test(tag),
        'not a language tag: ' + tag,
      );
      const device =
        tryShell('getprop persist.sys.locale').trim() ||
        tryShell('getprop ro.product.locale').trim();
      if (device)
        expect(
          tag.split('-')[0] === device.split('-')[0],
          `${tag} against ${device}`,
        );
      return `language tag ${tag}`;
    },
    async colorScheme() {
      const night = () =>
        /Night mode: (\w+)/.exec(tryShell('cmd uimode night'))?.[1] ?? 'no';
      const original = night();
      const scheme = { yes: 'dark', no: 'light' };
      if (shared) {
        const current = await app.step('colorScheme');
        expect(
          current === 'dark' || current === 'light',
          'unexpected value ' + current,
        );
        if (scheme[original])
          expect(
            current === scheme[original],
            `${current} with night ${original}`,
          );
        return `${current} (shared device: night mode left alone)`;
      }
      restoring('night mode', () => shell(`cmd uimode night ${original}`));
      const first = original === 'yes' ? 'no' : 'yes';
      const second = first === 'yes' ? 'no' : 'yes';
      const name = await record('colorScheme-subscribe');
      const seen = (value) =>
        events(name).some(
          (event) => event.scheme === value && event.signal === value,
        );
      shell(`cmd uimode night ${first}`);
      await until(scheme[first] + ' event', () => seen(scheme[first]));
      shell(`cmd uimode night ${second}`);
      await until(scheme[second] + ' event', () => seen(scheme[second]));
      await app.step('unsubscribe', { name: 'colorScheme' });
      const count = events(name).length;
      shell(`cmd uimode night ${first}`);
      await until(
        'app saw the change',
        async () => (await app.step('colorScheme')) === scheme[first],
      );
      expect(events(name).length === count, 'an event arrived after dispose');
      shell(`cmd uimode night ${original}`);
      return `events ${events(name)
        .map((event) => event.scheme)
        .join(', ')}; none after dispose`;
    },
    async preferences() {
      const same = ({ service, applied }) =>
        Object.keys(service).every((name) => service[name] === applied[name]);
      const current = await app.step('preferences');
      expect(
        typeof current.service.textScale === 'number' &&
          typeof current.service.reducedMotion === 'boolean' &&
          same(current),
        'unexpected value ' + JSON.stringify(current),
      );
      if (shared)
        return `${JSON.stringify(current.service)} (shared device: settings left alone)`;
      const saved = (key) => {
        const value = tryShell(`settings get ${key}`).trim();
        restoring(key, () =>
          shell(
            value === 'null' || value === ''
              ? `settings delete ${key}`
              : `settings put ${key} ${value}`,
          ),
        );
        return value;
      };
      const seen = [];
      /**
       * Puts a system setting and waits until the scene has it: only the
       * provider's own listeners can tell the scene, which must be the one
       * already mounted.
       */
      const change = async (key, value, field, expected) => {
        shell(`settings put ${key} ${value}`);
        await until(`${field} ${expected} in the scene`, async () => {
          const read = await app.step('preferences');
          expect(read.mount === current.mount, 'the scene was mounted again');
          return read.applied[field] === expected && same(read);
        });
        seen.push(`${field} ${expected}`);
      };
      const scale = Number(saved('system font_scale'));
      const other = near(scale, 1.3, 0.001) ? 1.15 : 1.3;
      await change('system font_scale', other, 'textScale', other);
      saved('global animator_duration_scale');
      await change('global animator_duration_scale', 0, 'reducedMotion', true);
      await change('global animator_duration_scale', 1, 'reducedMotion', false);
      const { sdk } = boot;
      // High-contrast text, then the contrast level (Android 14 and later).
      // On a phone the level also changes the system's colours, for which
      // Android recreates the activity: only a TV shows it reach the scene
      // in place.
      for (const contrast of [
        'secure high_text_contrast_enabled',
        ...(sdk >= 34 && form === 'tv' ? ['secure contrast_level'] : []),
      ]) {
        saved(contrast);
        await change(contrast, 1, 'highContrast', true);
        await change(contrast, 0, 'highContrast', false);
      }
      return `${seen.join(', ')}: each reached the mounted scene`;
    },
    async speech() {
      // `uiautomator events` is an accessibility service of its own (no
      // spoken feedback) that prints the events it hears: with none on, the
      // announcement is not even sent.
      const file = '/data/local/tmp/probe-announcements.txt';
      const heard = () =>
        tryShell(`cat ${file}`)
          .split('\n')
          .filter((line) => line.includes('TYPE_ANNOUNCEMENT'))
          .map((line) => /Text: \[([^\]]*)\]/.exec(line)?.[1]);
      const listening = () =>
        tryShell('dumpsys accessibility').includes('Ui Automation[');
      if (listening()) throw new Skipped('another UiAutomation is connected');
      const pid = shell(
        `nohup uiautomator events >${file} 2>/dev/null & echo $!`,
      ).trim();
      restoring('uiautomator', () =>
        shell(`kill ${pid} 2>/dev/null; rm -f ${file}`),
      );
      await until('uiautomator listening', listening);
      const { active } = await app.step('announce', { text: 'Movies|Two' });
      await until('both announcements', () => heard().length === 2);
      expect(
        heard().join() === 'Movies,Two',
        'announced ' + JSON.stringify(heard()),
      );
      expect(active === false, 'active() without a spoken-feedback service');
      return 'Movies, Two announced in order to a listening service; active() false without a screen reader';
    },
    async audio() {
      // A focus stack entry names its owner as `-- pack: <package>`.
      const held = () => tryShell('dumpsys audio').includes(`pack: ${id}`);
      const played = await app.step('audio-play', {}, 30000);
      expect(played.playing === true, 'not playing');
      await until('audio focus held', held);
      await app.step('audio-stop');
      await until('audio focus released', () => !held());
      return 'focus held while playing, released on stop';
    },
    async mediaSession() {
      const sessions = () => tryShell('dumpsys media_session');
      const own = () => mediaSessionRecords(sessions(), id);
      const name = await record('media-session');
      await until('active session with metadata', () => {
        const dump = own();
        return /active=true/.test(dump) && dump.includes('Probe Track');
      });
      // The pause key goes to the media button session: only send it when
      // that is the probe's.
      await until('probe holds the media button session', () =>
        new RegExp(`Media button session is ${id.replaceAll('.', '\\.')}`).test(
          sessions(),
        ),
      );
      shell('cmd media_session dispatch pause');
      await until('pause action delivered', () =>
        events(name).includes('pause'),
      );
      await app.step('media-session-clear');
      await until('session released', () => !/active=true/.test(own()));
      return 'active with metadata; dispatched pause delivered; released';
    },

    async keyEvents() {
      const name = await record('keys');
      // In touch mode a phone's first navigation key only leaves it, giving
      // the canvas view focus; the next one reaches the scene.
      if (form === 'phone') shell('input keyevent KEYCODE_DPAD_DOWN');
      shell('input keyevent KEYCODE_DPAD_DOWN');
      await until('keydown ArrowDown on the key target', () =>
        events(name).some(
          (event) => event.type === 'keydown' && event.key === 'ArrowDown',
        ),
      );
      // A digit and a colour key, by their DOM names.
      shell('input keyevent KEYCODE_1 KEYCODE_PROG_RED');
      await until('keydown 1 and ColorF0Red on the key target', () =>
        ['1', 'ColorF0Red'].every((key) =>
          events(name).some(
            (event) => event.type === 'keydown' && event.key === key,
          ),
        ),
      );
      await until(
        'the ArrowDown shortcut to fire (the keydown arrived)',
        () => events(name).some((event) => event.shortcut === 'ArrowDown'),
        5000,
      );
      // A held arrow repeats with Android's own repeats, and nothing
      // repeats after its release.
      const of = (key) => events(name).filter((event) => event.key === key);
      const repeats = (key) =>
        of(key).filter((event) => event.type === 'keydown' && event.repeat)
          .length;
      const released = (key) =>
        of(key).at(-1)?.type === 'keyup' ? true : undefined;
      holdKey(KEYBOARD_RIGHT, 1500);
      await until('repeats of the held ArrowRight, then its keyup', () =>
        repeats('ArrowRight') >= 5 ? released('ArrowRight') : undefined,
      );
      const right = of('ArrowRight').length;
      await sleep(600);
      expect(
        of('ArrowRight').length === right,
        'ArrowRight repeated after its keyup',
      );
      // Held while another activity takes the window: the key is released
      // then, though its release goes to the other window.
      holdKey(KEYBOARD_LEFT, 4000);
      await until('repeats of the held ArrowLeft', () =>
        repeats('ArrowLeft') >= 2 ? true : undefined,
      );
      shell('am start -a android.settings.SETTINGS >/dev/null');
      await until(
        'a keyup for ArrowLeft when the window lost focus',
        () => released('ArrowLeft'),
        3000,
        100,
      );
      const left = of('ArrowLeft').length;
      // The hold goes on in the other window; the probe hears none of it.
      await sleep(4000);
      await front();
      expect(
        of('ArrowLeft').length === left,
        'ArrowLeft repeated after the window lost focus',
      );
      await app.step('unsubscribe', { name: 'keys' });
      const count = events(name).length;
      shell('input keyevent KEYCODE_DPAD_DOWN');
      await settled();
      expect(events(name).length === count, 'an event arrived after dispose');
      return `DPAD_DOWN: keydown ArrowDown and the shortcut; 1 and PROG_RED by name; ${repeats('ArrowRight')} native repeats of a keyboard's held Right, none after its keyup; a held Left released when Settings took the window; none after dispose`;
    },
    async download() {
      const stamp = Date.now();
      const text = 'probe download ' + stamp;
      const saved = `verify-${stamp}.txt`;
      const fetched = `verify-url-${stamp}.txt`;
      const body = 'served to DownloadManager ' + stamp;
      let requests = 0;
      const server = createServer((request, response) => {
        requests++;
        response.writeHead(200, {
          'content-type': 'text/plain',
          'content-length': Buffer.byteLength(body),
        });
        response.end(request.method === 'HEAD' ? undefined : body);
      });
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const port = server.address().port;
      const cat = (name) =>
        tryShell(`cat /sdcard/Download/${name} 2>/dev/null`);
      try {
        adb('reverse', `tcp:${port}`, `tcp:${port}`);
        await app.step('download', { name: saved, text });
        await until('saved file in Downloads', () => cat(saved) === text);
        await app.step('download-url', {
          url: `http://127.0.0.1:${port}/${fetched}`,
          name: fetched,
        });
        await until(
          'fetched file in Downloads',
          () => cat(fetched) === body,
          30000,
        );
        expect(requests > 0, 'the test server saw no request');
      } finally {
        try {
          adb('reverse', '--remove', `tcp:${port}`);
        } catch {
          // already gone
        }
        await new Promise((resolve) => server.close(resolve));
        for (const name of [saved, fetched]) {
          tryShell(`rm -f /sdcard/Download/${name}`);
          tryShell(
            `content delete --uri content://media/external/downloads --where "_display_name='${name}'"`,
          );
        }
      }
      return 'save() to Downloads; saveUrl() fetched from a host server over adb reverse';
    },
    async request() {
      // A server on this machine over adb reverse: one path never answers,
      // the others answer once with a response the HTTP cache may keep.
      const seen = { cached: 0, poster: 0 };
      // Bodies the provider must give back as they were sent: UTF-8 text
      // beyond ASCII, as text and as JSON, and every byte value.
      const TEXT = 'héllo wörld ✓ 日本 🎬';
      const BYTES = Buffer.from(
        Array.from({ length: 70_000 }, (_, i) => (i * 31 + (i >> 8)) & 255),
      );
      let sum = 0;
      for (const [i, byte] of BYTES.entries())
        sum = (sum + byte * (i + 1)) % 65521;
      const fixed = {
        text: ['text/plain; charset=utf-8', TEXT],
        json: ['application/json', JSON.stringify({ title: TEXT })],
        bytes: ['application/octet-stream', BYTES],
      };
      const sockets = new Set();
      const server = createServer((request, response) => {
        const name = request.url.slice(1).split('?')[0];
        if (name === 'stall') return;
        if (name === 'hop') {
          // A relative Location, resolved against the request's URL.
          response.writeHead(302, { location: '/text?from=hop' });
          response.end();
          return;
        }
        if (name in fixed) {
          const [type, body] = fixed[name];
          response.writeHead(200, {
            'content-type': type,
            'cache-control': 'no-store',
          });
          response.end(body);
          return;
        }
        if (!(name in seen)) {
          response.writeHead(404);
          response.end();
          return;
        }
        seen[name]++;
        response.writeHead(200, {
          'content-type': 'text/plain',
          'cache-control': 'max-age=600',
        });
        response.end(`${name} ${seen[name]}`);
      });
      server.on('connection', (socket) => {
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
      });
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const port = server.address().port;
      // An HTTP/1.0 server: no length, the body ends when it closes. The
      // runtime's global fetch never settled against one on the emulator.
      const old = createNetServer((socket) => {
        sockets.add(socket);
        socket.on('close', () => sockets.delete(socket));
        socket.once('data', () =>
          socket.end(
            'HTTP/1.0 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n' +
              TEXT,
          ),
        );
      });
      await new Promise((resolve) => old.listen(0, '127.0.0.1', resolve));
      const oldPort = old.address().port;
      // Unique per run: the HTTP cache outlives the app.
      const at = (name) => `http://127.0.0.1:${port}/${name}?run=${Date.now()}`;
      try {
        adb('reverse', `tcp:${port}`, `tcp:${port}`);
        adb('reverse', `tcp:${oldPort}`, `tcp:${oldPort}`);
        const http10 = await app.step('request', {
          url: `http://127.0.0.1:${oldPort}/old?run=${Date.now()}`,
          timeoutMs: '10000',
        });
        expect(
          http10.status === 200 && http10.body === TEXT,
          `an HTTP/1.0 response that ends at the close: ${JSON.stringify(http10)}`,
        );
        const timeout = await app.step('request', {
          url: at('stall'),
          timeoutMs: '2000',
        });
        expect(
          timeout.name === 'TimeoutError' && near(timeout.ms, 2000, 200),
          `timeoutMs 2000 on a server that never answers: ${JSON.stringify(timeout)}`,
        );
        const aborted = await app.step('request', {
          url: at('stall'),
          abortMs: '300',
        });
        expect(
          aborted.name === 'AbortError' && aborted.sinceAbort < 100,
          `an abort did not reject at once: ${JSON.stringify(aborted)}`,
        );
        const text = await app.step('request', { url: at('text') });
        expect(
          text.status === 200 && text.body === TEXT,
          `UTF-8 text read back as ${JSON.stringify(text)}, not ${JSON.stringify(TEXT)}`,
        );
        const json = await app.step('request', {
          url: at('json'),
          read: 'json',
        });
        expect(
          json.body?.title === TEXT,
          `UTF-8 JSON read back as ${JSON.stringify(json.body)}`,
        );
        const bytes = await app.step('request', {
          url: at('bytes'),
          read: 'bytes',
        });
        expect(
          bytes.body?.length === BYTES.length && bytes.body?.sum === sum,
          `${BYTES.length} bytes (checksum ${sum}) read back as ${JSON.stringify(bytes.body)}`,
        );
        const hop = await app.step('request', { url: at('hop') });
        expect(
          hop.status === 200 &&
            hop.body === TEXT &&
            hop.redirected === true &&
            /\/text\?from=hop$/.test(hop.url),
          `a relative redirect was not followed: ${JSON.stringify(hop)}`,
        );
        const manual = await app.step('request', {
          url: at('hop'),
          redirect: 'manual',
        });
        expect(
          manual.status === 302 && manual.location === '/text?from=hop',
          `redirect 'manual' did not give the redirect: ${JSON.stringify(manual)}`,
        );
        const url = at('cached');
        const first = await app.step('request', { url });
        const second = await app.step('request', { url });
        expect(
          first.status === 200 && second.body === first.body,
          `the cached response differs: ${JSON.stringify([first, second])}`,
        );
        expect(
          seen.cached === 1 && second.hits > first.hits,
          `two requests for a response kept 600 s: the server saw ${seen.cached}, cache hits ${first.hits} then ${second.hits}`,
        );
        // The renderer's loads share the cache, which outlives the process.
        const poster = at('poster');
        await app.step('platform-fetch', { url: poster });
        await app.restart();
        const again = await app.step('platform-fetch', { url: poster });
        const requested = await app.step('request', { url: poster });
        expect(
          seen.poster === 1 && again.bytes > 0 && requested.body === 'poster 1',
          `a poster loaded, the app restarted, loaded again and requested: the server saw ${seen.poster}`,
        );
        return (
          `an HTTP/1.0 response read to its close in ${http10.ms} ms; ` +
          `TimeoutError after ${timeout.ms} ms (timeoutMs 2000); AbortError ${aborted.sinceAbort} ms after the abort; ` +
          `UTF-8 text and JSON and ${BYTES.length} bytes read back unchanged; a relative redirect followed, and given with 'manual'; ` +
          `a response kept 600 s reached the server once for two requests (${second.source}), ` +
          'and a poster once for two renderer loads across a restart and a request'
        );
      } finally {
        for (const reversed of [port, oldPort])
          try {
            adb('reverse', '--remove', `tcp:${reversed}`);
          } catch {
            // already gone
          }
        for (const socket of sockets) socket.destroy();
        await new Promise((resolve) => server.close(resolve));
        await new Promise((resolve) => old.close(resolve));
      }
    },
    async geolocation() {
      if (shared)
        throw new Skipped(
          'needs `adb emu geo fix`, not sent to a shared device',
        );
      for (const name of ['ACCESS_FINE_LOCATION', 'ACCESS_COARSE_LOCATION'])
        shell(`pm grant ${id} android.permission.${name}`);
      // A provider's live listeners are `<uid>/<package>/<key> Request[...]`;
      // the event log's lines start with a time.
      const listener = new RegExp(
        `^\\s+\\d+/${id.replaceAll('.', '\\.')}/\\S+ Request\\[`,
        'm',
      );
      const registered = () => listener.test(tryShell('dumpsys location'));
      expect(!registered(), 'a location listener exists before any watch');
      const fix = (latitude, longitude) =>
        adb('emu', 'geo', 'fix', String(longitude), String(latitude));
      const pending = app.send('geo', { timeout: '20000' });
      const current = await until(
        'a current position',
        () => {
          fix(52.37, 4.9);
          return app.read(pending);
        },
        25000,
        1000,
      );
      expect(current.ok, 'getCurrentPosition: ' + current.error);
      expect(
        near(current.value.latitude, 52.37, 0.01) &&
          near(current.value.longitude, 4.9, 0.01),
        `position ${current.value.latitude}, ${current.value.longitude}`,
      );
      const name = await record('geo-watch');
      await until('watch registered', registered);
      await until(
        'a watched position',
        () => {
          fix(48.85, 2.35);
          return events(name).some((event) =>
            near(event.latitude, 48.85, 0.01),
          );
        },
        25000,
        1000,
      );
      await app.step('unsubscribe', { name: 'geo' });
      await until('watch unregistered', () => !registered());
      return 'geo fix read as current position and by a watch; no registration after dispose';
    },
    async sensors() {
      const available = await app.step('sensors');
      expect(available.accelerometer === true, 'no accelerometer reported');
      // A connection is listed by its listener's class and the app's uid.
      const connected = () =>
        new RegExp(`\\| uid ${ownUid()} \\|`).test(
          section(
            tryShell('dumpsys sensorservice'),
            /\d+ (?:open event|active) connections/,
            /\d+ (?:open )?direct connections|Previous Registrations/,
          ),
        );
      expect(!connected(), 'a sensor connection exists before any watch');
      if (!shared) {
        const before = /= (\S+)/.exec(
          adb('emu', 'sensor', 'get', 'acceleration'),
        )?.[1];
        expect(before, 'the emulator gives no acceleration');
        restoring('acceleration', () =>
          adb('emu', 'sensor', 'set', 'acceleration', before),
        );
        adb('emu', 'sensor', 'set', 'acceleration', '1.5:2.5:9');
      }
      const name = app.send('sensor-watch', { type: 'accelerometer' });
      const reading = await until('accelerometer readings', () => {
        const value = app.read(name)?.value;
        if (!value?.latest) return null;
        return shared || near(value.latest.x, 1.5, 0.3) ? value.latest : null;
      });
      expect(connected(), 'no sensor connection while watching');
      await app.step('unsubscribe', { name: 'sensor' });
      await until('sensor connection closed', () => !connected());
      return `${shared ? 'readings' : `x ${reading.x.toFixed(1)} y ${reading.y.toFixed(1)}`}; connection only while watched`;
    },
    async fullscreen() {
      const parts = [];
      if (form === 'phone') {
        const statusBar = () =>
          /type=statusBars[^\n]*visible=(true|false)/.exec(
            tryShell('dumpsys window displays'),
          )?.[1] ??
          /type=statusBars[^\n]*visible=(true|false)/.exec(
            tryShell('dumpsys window'),
          )?.[1];
        await app.step('fullscreen', { on: '0' });
        await until('status bar visible first', () => statusBar() === 'true');
        await app.step('fullscreen', { on: '1' });
        await until('status bar hidden', () => statusBar() === 'false');
        await app.step('fullscreen', { on: '0' });
        await until('status bar back', () => statusBar() === 'true');
        parts.push('immersive on and off');
      }
      expect(parts.length > 0, 'nothing to check on this device');
      return parts.join('; ');
    },
    async mediaCapabilities() {
      const value = await app.step('mediaCapabilities');
      expect(
        Array.isArray(value.drm) && Array.isArray(value.codecs),
        'unexpected shape',
      );
      expect(typeof value.hdr === 'boolean', 'hdr is not a boolean');
      expect(
        value.codecs.includes('video/avc') &&
          value.codecs.includes('audio/mp4a-latm'),
        'no H.264 or AAC decoder listed',
      );
      expect(
        value.drm.every((name) => /^(com|org)\./.test(name)),
        'unexpected DRM names',
      );
      return `${value.codecs.length} decoder types, DRM [${value.drm.join(', ')}], hdr ${value.hdr}`;
    },
    async contacts() {
      // 2,000 contacts, written by the probe with a permission only it has
      // (the provider under test never writes), and deleted afterwards. The
      // seeding step collects its own garbage before it answers, so the read
      // below pays only for what it allocates itself.
      const seeded =
        'content://com.android.contacts/raw_contacts?caller_is_syncadapter=true';
      const clean = () =>
        tryShell(
          `content delete --uri '${seeded}' --where "display_name LIKE 'Seed Person%'"`,
        );
      for (const name of ['READ_CONTACTS', 'WRITE_CONTACTS'])
        shell(`pm grant ${id} android.permission.${name}`);
      clean();
      restoring('seeded contacts', clean);
      for (let from = 0; from < 2000; from += 250)
        await app.step(
          'contacts-seed',
          { from: String(from), count: '250' },
          60000,
        );
      const all = await app.step('contacts', { limit: '2000' }, 60000);
      expect(all.count === 2000, `read ${all.count} of 2000`);
      // The scene's frame callbacks kept arriving while the rows were read.
      expect(
        all.worstFrameGapMs < 100 && all.frames > all.ms / 50,
        `worst frame gap ${all.worstFrameGapMs} ms, ${all.frames} frames in ${all.ms} ms`,
      );
      const first = await app.step('contacts', { limit: '100' });
      const second = await app.step('contacts', {
        limit: '100',
        after: first.last,
      });
      expect(
        first.count === 100 &&
          second.count === 100 &&
          Number(second.first[0].id) > Number(first.last),
        'the second page does not continue the first',
      );
      const found = await app.step('contacts', { search: 'Person1999' });
      expect(
        found.count === 1 && found.first[0].displayName === 'Seed Person1999',
        'search did not find the one contact',
      );
      expect(
        found.first[0].phones?.length === 1,
        'the contact has no phone number',
      );
      clean();
      return `2000 read in ${all.ms} ms over ${all.frames} frames, worst frame gap ${all.worstFrameGapMs} ms (Choreographer, in the app); pages of 100 continue; search finds one`;
    },
    async calendar() {
      const account = 'account_name=verify&account_type=LOCAL';
      const calendars = `content://com.android.calendar/calendars?caller_is_syncadapter=true&${account}`;
      const clean = () =>
        tryShell(
          `content delete --uri '${calendars}' --where "account_name='verify'"`,
        );
      shell(`pm grant ${id} android.permission.READ_CALENDAR`);
      clean();
      restoring('test calendar', clean);
      shell(
        `content insert --uri '${calendars}' --bind account_name:s:verify --bind account_type:s:LOCAL --bind name:s:verify --bind calendar_displayName:s:Verify --bind calendar_access_level:i:700 --bind ownerAccount:s:verify --bind visible:i:1 --bind sync_events:i:1`,
      );
      const calendarId = /_id=(\d+)/.exec(
        shell(
          `content query --uri content://com.android.calendar/calendars --projection _id --where "account_name='verify'"`,
        ),
      )?.[1];
      expect(calendarId, 'the test calendar was not created');
      const start = Date.UTC(2031, 0, 6, 9);
      const hour = 3600000;
      for (let i = 0; i < 3; i++)
        shell(
          `content insert --uri content://com.android.calendar/events --bind calendar_id:i:${calendarId} --bind title:s:VerifyEvent${i} --bind dtstart:l:${start + i * 2 * hour} --bind dtend:l:${start + i * 2 * hour + hour} --bind eventTimezone:s:UTC`,
        );
      const range = {
        start: String(start - hour),
        end: String(start + 8 * hour),
      };
      const listed = await until('three inserted events', async () => {
        const value = await app.step('calendar', range);
        return value.events.length === 3 ? value : null;
      });
      expect(
        listed.events.map((event) => event.title).join() ===
          'VerifyEvent0,VerifyEvent1,VerifyEvent2' &&
          listed.events[0].start === start &&
          listed.events[0].calendarId === calendarId,
        'unexpected events: ' + JSON.stringify(listed.events).slice(0, 200),
      );
      const limited = await app.step('calendar', { ...range, limit: '2' });
      expect(
        limited.events.length === 2,
        'limit 2 returned ' + limited.events.length,
      );
      const outside = await app.step('calendar', {
        start: String(start + 24 * hour),
        end: String(start + 48 * hour),
      });
      expect(outside.events.length === 0, 'events outside the range');
      clean();
      return 'three inserted events read in order; limit and range respected; calendar removed';
    },
    async maps() {
      await app.step('maps');
      await until('a maps activity on top', () => {
        const pkg = topActivity()[1];
        return pkg && pkg !== id;
      });
      await front();
      return 'geo: intent resolved and opened; probe brought back';
    },
  };

  /**
   * Hardware Back and, with gesture navigation, the edge swipe reach the
   * scene while it wants Back (a held dispatcher handler) and keep the app
   * in front. At the root the app registers no callback: the system takes
   * the press (from API 33 the swipe is the system's back-to-home, not an
   * app callback) and the app leaves.
   */
  async function back() {
    const gestural = () =>
      tryShell('settings get secure navigation_mode').trim() === '2';
    if (!gestural() && !shared) {
      const overlay = 'com.android.internal.systemui.navbar.gestural';
      const before =
        /\[x\]\s+(com\.android\.internal\.systemui\.navbar\.\S+)/.exec(
          tryShell('cmd overlay list android'),
        )?.[1];
      restoring('navigation mode', async () => {
        if (before) shell(`cmd overlay enable-exclusive --category ${before}`);
        else shell(`cmd overlay disable ${overlay}`);
        await until('navigation mode put back', () => !gestural(), 20000);
      });
      shell(`cmd overlay enable-exclusive --category ${overlay}`);
      await until('gesture navigation', gestural, 20000);
      // A navigation-mode overlay recreates the activity, and with it the
      // scene and its dispatcher: start from a fresh probe.
      await app.restart();
    }
    // A system Back at the root returns to the preceding task. Arrange for
    // that task to be Home before asserting TYPE_RETURN_TO_HOME; an earlier
    // share or Settings probe can otherwise legitimately yield TYPE_CROSS_TASK.
    const homeComponent = shell(
      'cmd package resolve-activity --brief -a android.intent.action.MAIN -c android.intent.category.HOME',
    )
      .trim()
      .split('\n')
      .at(-1);
    const homePackage = homeComponent.split('/')[0];
    expect(
      homeComponent.includes('/'),
      'could not resolve the launcher activity',
    );
    shell(`am force-stop ${id}`);
    shell('input keyevent KEYCODE_HOME');
    await until(
      'launcher foreground before the Back check',
      () => topActivity()[1] === homePackage,
    );
    await app.restart();
    const predictive = boot.sdk >= 33;
    const held = await record('back-hold');
    expect(app.read(held).value.wants === true, 'a held handler not wanted');
    const presses = (count) =>
      until(`${count} Back presses in the scene`, () => {
        const seen = events(held).length;
        if (seen > count) throw new Error(`${seen} presses`);
        return seen === count;
      });
    shell('input keyevent KEYCODE_BACK');
    await presses(1);
    await settled();
    expect(onTop(), 'a handled Back key left the app');
    const gesture = gestural();
    // From the left edge towards the middle, as a thumb does.
    const swipe = () => {
      const [width, height] = (
        /(\d+)x(\d+)\s*$/.exec(shell('wm size').trim()) ?? []
      )
        .slice(1)
        .map(Number);
      expect(width > 0 && height > 0, 'no screen size');
      const y = Math.round(height / 2);
      shell('logcat -c');
      shell(`input swipe 1 ${y} ${Math.round(width * 0.6)} ${y} 400`);
    };
    // What System UI started for the last swipe: an app callback, or its own
    // back-to-home. Logged from API 33, where back is predictive.
    const navigation = () =>
      /BackNavigationInfo\{mType=(TYPE_[A-Z_]+)/.exec(
        tryShell('logcat -d -s ShellBackPreview:D'),
      )?.[1];
    if (gesture) {
      swipe();
      await presses(2);
      await settled();
      expect(onTop(), 'a handled Back gesture left the app');
      if (predictive)
        expect(
          navigation() === 'TYPE_CALLBACK',
          'a handled swipe went to ' + navigation(),
        );
    }
    const handled = gesture ? 2 : 1;

    const released = await app.step('back-release');
    expect(
      released.released && released.wants === false,
      'still wanted after release: ' + JSON.stringify(released),
    );
    let root = 'Back key';
    if (gesture) {
      swipe();
      await until('a swipe at the root left the app', () => !onTop());
      if (predictive) {
        const type = await until('the root swipe in the log', navigation);
        expect(
          type === 'TYPE_RETURN_TO_HOME',
          'the root swipe went to ' + type + ', not the system',
        );
      }
      root = predictive
        ? "swipe (the system's back-to-home) and Back key"
        : 'swipe and Back key';
      await front();
    }
    shell('input keyevent KEYCODE_BACK');
    await until('Back at the root left the app', () => !onTop());
    expect(
      events(held).length === handled,
      'the released handler saw a root Back',
    );
    await front();
    return (
      `held handler: Back key${gesture ? ' and edge swipe' : ''} handled in the scene, app kept in front; ` +
      `at the root the ${root} left the app without reaching it` +
      (gesture ? '' : '; no gesture navigation on a shared device')
    );
  }

  const availability = await app.step('available', {
    names: ANDROID_SERVICES.join(','),
  });
  try {
    for (const service of ANDROID_SERVICES) {
      if (only && !only.includes(service)) continue;
      const gate = preview.has(service) ? 'preview' : 'default';
      const row = { service, gate, status: '', detail: '', ms: 0 };
      if (!installed.has(service)) {
        row.gate = androidServiceSupported(service, form) ? gate : 'phone only';
        row.status = 'unavailable';
        if (availability[service] !== 'unavailable') {
          row.status = 'fail';
          row.detail = `not installed, yet reported ${availability[service]}`;
        } else
          row.detail = androidServiceSupported(service, form)
            ? 'the device or the manifest cannot support it'
            : 'reports unavailable on a TV';
      } else if (!androidServiceSupported(service, form)) {
        row.status = 'fail';
        row.detail = 'a phone-only service is installed on a TV';
      } else if (!checks[service]) {
        row.status = gate === 'default' ? 'fail' : 'not checked';
        row.detail =
          gate === 'default'
            ? 'a default service without a check'
            : 'preview: no check';
      } else {
        await run(row, checks[service]);
        continue;
      }
      report(row);
    }
    const mobileScene = async () => {
      shell(`am force-stop ${id}`);
      shell(`run-as ${id} rm -f files/mobile-scene.json`);
      try {
        shell(
          `am start -W -n ${id}/com.tns.NativeScriptActivity --ez solidLayoutProbe true`,
        );
        const report = await until(
          'mobile scene layout and focus',
          () => {
            const raw = tryShell(
              `run-as ${id} cat files/mobile-scene.json 2>/dev/null`,
            );
            try {
              return JSON.parse(raw);
            } catch {
              return false;
            }
          },
          45000,
        );
        // The report can be written while the system's splash screen still
        // fades out over the scene (its "starting_reveal" animation), which
        // tints the whole screenshot.
        await until(
          'the splash screen removed',
          () =>
            !tryShell('dumpsys SurfaceFlinger --list').includes(
              `Splash Screen ${id}`,
            ),
        );
        return checkMobileScene(
          report,
          Buffer.from(shell('screencap -p | base64'), 'base64'),
        );
      } finally {
        await app.restart();
      }
    };
    const hostChecks = {
      ...(form === 'phone' && { mobileScene }),
      viewport: form === 'tv' ? tvViewport : viewportCheck,
      activityRecreation: recreationCheck,
      // CLAUDE.md rule 5 on the probe's own idle scene; a cold start too.
      sceneIdle: idleCheck,
    };
    for (const [service, check] of Object.entries(hostChecks)) {
      if (only && !only.includes(service)) continue;
      await run({ service, gate: 'host' }, () =>
        check({
          emulator,
          app,
          sdk: boot.sdk,
          shared,
          until,
          expect,
          restoring,
        }),
      );
    }
    // Back is the phone host's, not a service: a row of its own. Android TV
    // delivers Back through its key handler and is not changed by it.
    if (form === 'phone' && (!only || only.includes('back')))
      await run({ service: 'back', gate: 'host' }, back);
  } finally {
    await restore();
  }
  return {
    form,
    sdk: boot.sdk,
    shared: Boolean(shared),
    ...(only ? { only } : {}),
    featureDetectionMs: boot.detectMs,
    hostServices: boot.hostServices,
    restored,
    rows,
    failed: rows.filter((row) => row.status === 'fail').length,
  };
}

/** The result as a text table. */
export function table(result) {
  const columns = ['service', 'gate', 'status', 'ms', 'detail'];
  const cells = result.rows.map((row) =>
    columns.map((name) => String(row[name] ?? '')),
  );
  const widths = columns.map((name, i) =>
    Math.max(
      name.length,
      ...cells.map((row) => (i === columns.length - 1 ? 0 : row[i].length)),
    ),
  );
  const line = (row) =>
    row
      .map((cell, i) => (i === row.length - 1 ? cell : cell.padEnd(widths[i])))
      .join('  ');
  return [
    `Android ${result.form}, API ${result.sdk}${result.shared ? ', shared device' : ''}; feature detection ${result.featureDetectionMs} ms`,
    line(columns),
    ...cells.map(line),
    `${result.rows.length} rows, ${result.failed} failed`,
  ].join('\n');
}
