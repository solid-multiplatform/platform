#!/usr/bin/env node
// The Android idle gate (CLAUDE.md rule 5): while an app's scene is idle its
// main thread sleeps and no scene buffer reaches the screen. Run from
// packages/platform against a running app:
//
//   node tests/native-device/android-idle.mjs --serial <serial> --package <id> \
//     [--seconds 10] [--cold] [--activity <class>] [--out <file>]
//
// Over adb it reads every thread's context switches (voluntary plus
// nonvoluntary, in /proc/<pid>/task/*/status, which the shell user may read)
// at the start and the end of a window, and counts the scene buffers
// presented in it: SurfaceFlinger's frame rows for the scene's SurfaceView
// layer (`dumpsys SurfaceFlinger --latency`), or the window's rendered frames
// (`dumpsys gfxinfo`) for a scene in a TextureView. The window starts only
// after the app has logged that its renderer went idle (`SolidScene: idle <n>`,
// which the probe app and the starter's counting variant log); when the scene
// draws during the window, the window starts again after its next idle. Gate:
// the main thread wakes fewer than WAKE_LIMIT times a second and no scene
// buffer is presented. Every thread at or above the limit is listed.
//
// `--cold` first records a cold start, not gated: the force-stopped app
// started with `am start -W` (its TotalTime), and the time from that command
// to the scene's first frame (`SolidScene: first frame`). It needs an app
// that logs both lines.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The main thread must wake fewer times than this per second while idle. */
export const WAKE_LIMIT = 2;
/** The log tag of the scene markers. */
export const SCENE_TAG = 'SolidScene';
const ACTIVITY = 'com.tns.NativeScriptActivity';
const PENDING = 9223372036854775807n;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const adbPath = () => {
  const sdk = process.env.ANDROID_SDK_ROOT ?? process.env.ANDROID_HOME;
  return sdk ? path.join(sdk, 'platform-tools/adb') : 'adb';
};

/**
 * The threads of `grep -H` over /proc/<pid>/task/*\/status, by thread id:
 * the name and the context switches so far (voluntary + nonvoluntary).
 */
export function parseTasks(text) {
  const tasks = new Map();
  for (const line of text.split('\n')) {
    const match = /^\/proc\/\d+\/task\/(\d+)\/status:(\w+):\s*(.*?)\s*$/.exec(
      line,
    );
    if (!match) continue;
    const [, id, key, value] = match;
    const tid = Number(id);
    let task = tasks.get(tid);
    if (task === undefined) tasks.set(tid, (task = { name: '', switches: 0 }));
    if (key === 'Name') task.name = value;
    else if (/^(non)?voluntary_ctxt_switches$/.test(key))
      task.switches += Number(value);
  }
  return tasks;
}

/**
 * The gate over two thread samples taken `seconds` apart. `frames` is the
 * count of scene buffers presented in between; null when it could not be
 * read, which fails.
 */
export function idleVerdict({
  pid,
  before,
  after,
  seconds,
  frames,
  limit = WAKE_LIMIT,
}) {
  const threads = [];
  for (const [tid, end] of after) {
    // A thread started inside the window counts from 0.
    const wakes = end.switches - (before.get(tid)?.switches ?? 0);
    threads.push({ tid, name: end.name, wakes, perSecond: wakes / seconds });
  }
  threads.sort((a, b) => b.perSecond - a.perSecond || a.tid - b.tid);
  const main = threads.find((thread) => thread.tid === pid);
  const busy = threads.filter((thread) => thread.perSecond >= limit);
  const reasons = [];
  if (main === undefined) reasons.push(`no main thread (pid ${pid})`);
  else if (main.perSecond >= limit)
    reasons.push(
      `the main thread woke ${main.perSecond.toFixed(1)} times a second (limit: under ${limit})`,
    );
  if (frames === null || frames === undefined)
    reasons.push('the scene buffers presented could not be counted');
  else if (frames > 0)
    reasons.push(`${frames} scene buffers presented while idle`);
  return { seconds, limit, main, busy, frames, pass: !reasons.length, reasons };
}

/**
 * The scene's SurfaceView layers of `pkg` in `dumpsys SurfaceFlinger
 * --list`: the buffer layers ("(BLAST)") where the system names them. API 36
 * lists `RequestedLayerState{<hex handle> <name>#<id> parentId=...}`; the
 * name with its handle and id is what `--latency` takes.
 */
export function sceneSurfaceLayers(list, pkg) {
  const layers = list
    .split('\n')
    .map((line) =>
      line
        .trim()
        .replace(/^RequestedLayerState\{/, '')
        .replace(/ parentId=.*$/, '')
        .replace(/\}$/, ''),
    )
    .filter(
      (name) =>
        name.replace(/^[0-9a-f]{4,8} (?=\S)/, '').startsWith('SurfaceView') &&
        name.includes(pkg + '/'),
    );
  const buffers = layers.filter((line) => line.includes('(BLAST)'));
  return buffers.length ? buffers : layers;
}

/**
 * The desired present times (ns) of the frames in `dumpsys SurfaceFlinger
 * --latency <layer>`: every row after the refresh period, without the empty
 * ones.
 */
export function latencyTimes(text) {
  const times = [];
  for (const line of text.split('\n').slice(1)) {
    const first = line.trim().split(/\s+/)[0];
    if (!/^\d+$/.test(first ?? '')) continue;
    const time = BigInt(first);
    if (time > 0n && time < PENDING) times.push(time);
  }
  return times;
}

/** The frames of a later `--latency` dump that the earlier one did not have. */
export function framesSince(before, after) {
  const last = before.reduce((max, time) => (time > max ? time : max), 0n);
  return after.filter((time) => time > last).length;
}

/** The app's "Total frames rendered" in `dumpsys gfxinfo <pkg>`, or null. */
export function gfxinfoFrames(text) {
  const match = /Total frames rendered:\s*(\d+)/.exec(text);
  return match ? Number(match[1]) : null;
}

/**
 * The scene markers in `logcat -v epoch -s SolidScene:I`: the last idle's
 * number (0 before the first) and the device time, in seconds, of the first
 * frame.
 */
export function sceneMarkers(log) {
  let idles = 0;
  let firstFrame;
  for (const line of log.split('\n')) {
    const match = new RegExp(
      `^\\s*(\\d+(?:\\.\\d+)?)\\s+\\d+\\s+\\d+\\s+\\w\\s+${SCENE_TAG}\\s*:\\s*(.*?)\\s*$`,
    ).exec(line);
    if (!match) continue;
    const idle = /^idle (\d+)$/.exec(match[2]);
    if (idle) idles = Number(idle[1]);
    else if (match[2] === 'first frame' && firstFrame === undefined)
      firstFrame = Number(match[1]);
  }
  return { idles, firstFrame };
}

/** `am start -W`'s launch state and TotalTime in ms. */
export function startTimes(output) {
  const total = /^TotalTime:\s*(\d+)/m.exec(output);
  const state = /^LaunchState:\s*(\w+)/m.exec(output);
  return {
    launchState: state ? state[1] : undefined,
    totalTimeMs: total ? Number(total[1]) : null,
  };
}

/** The result as lines of text. */
export function describeIdle(result) {
  const rate = (thread) =>
    `${thread.name} ${thread.tid}: ${thread.perSecond.toFixed(1)}/s`;
  return [
    `scene idle ${result.pass ? 'pass' : 'FAIL'}: ${result.surface}, ${result.seconds.toFixed(1)} s window, attempt ${result.attempt}`,
    `main thread: ${result.main ? `${result.main.perSecond.toFixed(1)} wakes/s` : 'not found'}`,
    `scene buffers presented: ${result.frames ?? 'unknown'}`,
    `threads at or above ${result.limit}/s: ${result.busy.length ? result.busy.map(rate).join(', ') : 'none'}`,
    ...result.reasons.map((reason) => 'fail: ' + reason),
  ].join('\n');
}

function connect(adb, serial, pkg) {
  if (!serial) throw new Error('Expected a device serial');
  if (!/^[A-Za-z0-9_.]+$/.test(pkg ?? ''))
    throw new Error('Expected an application id');
  const shell = (command) =>
    execFileSync(adb, ['-s', serial, 'shell', command], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 60000,
    });
  const pid = () =>
    Number(shell(`pidof ${pkg} || true`).trim().split(/\s+/)[0]) || 0;
  const markers = (id) =>
    sceneMarkers(
      shell(`logcat -d -v epoch --pid=${id} -s ${SCENE_TAG}:I || true`),
    );
  return { shell, pid, markers };
}

async function until(read, timeout, what) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > end) throw new Error('Timed out waiting for ' + what);
    await sleep(250);
  }
}

/**
 * Measures the running app's idle scene for `seconds` and returns the
 * verdict (see {@link idleVerdict}) with the surface type, the attempt that
 * counted and the app's pid. Throws when the app is not running or never
 * logs an idle scene within `timeout` ms.
 */
export async function measureIdle({
  adb = adbPath(),
  serial,
  pkg,
  seconds = 10,
  limit = WAKE_LIMIT,
  attempts = 3,
  timeout = 30000,
}) {
  const { shell, pid: processId, markers } = connect(adb, serial, pkg);
  const pid = processId();
  if (!pid) throw new Error(pkg + ' is not running');
  const tasks = () =>
    parseTasks(
      shell(
        `grep -H -E '^(Name|voluntary_ctxt_switches|nonvoluntary_ctxt_switches):' /proc/${pid}/task/*/status 2>/dev/null || true`,
      ),
    );
  const layers = sceneSurfaceLayers(
    shell('dumpsys SurfaceFlinger --list'),
    pkg,
  );
  const surface = layers.length ? 'surface-view' : 'texture-view';
  const presented = () =>
    surface === 'surface-view'
      ? layers.map((layer) =>
          latencyTimes(shell(`dumpsys SurfaceFlinger --latency '${layer}'`)),
        )
      : gfxinfoFrames(shell(`dumpsys gfxinfo ${pkg}`));
  // A scene that went idle has drawn: a layer without a single frame row
  // means the rows could not be read, and must not pass as "0 presented".
  const frames = (start, end) =>
    surface === 'surface-view'
      ? end.every((times) => !times.length)
        ? null
        : start.reduce((sum, times, i) => sum + framesSince(times, end[i]), 0)
      : start === null || end === null
        ? null
        : end - start;
  let idles = await until(
    () => markers(pid).idles,
    timeout,
    `${SCENE_TAG}: idle from ${pkg}`,
  );
  let result;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    // The dumps are taken outside the window: gfxinfo is a call into the app.
    const shown = presented();
    // Each sample is read somewhere inside its adb call: time the middles.
    const opening = Date.now();
    const before = tasks();
    const opened = Date.now();
    await sleep(seconds * 1000);
    const closing = Date.now();
    const after = tasks();
    const elapsed = (closing + Date.now() - opening - opened) / 2000;
    const count = frames(shown, presented());
    const now = markers(pid).idles;
    result = {
      ...idleVerdict({
        pid,
        before,
        after,
        seconds: elapsed,
        frames: count,
        limit,
      }),
      surface,
      attempt,
      pid,
    };
    const drew = now !== idles || count > 0;
    if (!drew || attempt === attempts) break;
    // The scene drew in the window: start again once it has gone idle again.
    const seen = idles;
    idles = await until(
      () => {
        const latest = markers(pid).idles;
        return latest !== seen && latest;
      },
      timeout,
      `${SCENE_TAG}: a new idle from ${pkg}`,
    ).catch(() => now);
  }
  return result;
}

/**
 * Starts the force-stopped app with `am start -W` and returns its launch
 * state, TotalTime and the ms from that command to the scene's first frame
 * (null when the app logged none within `timeout`). Recorded, not gated.
 */
export async function measureColdStart({
  adb = adbPath(),
  serial,
  pkg,
  activity = ACTIVITY,
  timeout = 60000,
}) {
  const { shell, pid, markers } = connect(adb, serial, pkg);
  shell(`am force-stop ${pkg}`);
  const output = shell(`date +%s.%N; am start -W -n ${pkg}/${activity}`);
  // parseFloat: a `date` without %N prints whole seconds and a literal %N.
  const issued = parseFloat(output);
  const started = startTimes(output);
  let firstFrame;
  try {
    const id = await until(pid, timeout, pkg + ' to run');
    firstFrame = await until(
      () => markers(id).firstFrame,
      timeout,
      `${SCENE_TAG}: first frame`,
    );
  } catch {
    firstFrame = undefined;
  }
  return {
    ...started,
    firstFrameMs:
      firstFrame === undefined || !Number.isFinite(issued)
        ? null
        : Math.round((firstFrame - issued) * 1000),
  };
}

/**
 * The `sceneIdle` row of `android-probe.mjs verify`: a cold start of the
 * probe, then the idle gate. The probe is started again afterwards for the
 * rows that follow.
 */
export async function idleCheck({ emulator, app }) {
  try {
    const cold = await measureColdStart({
      serial: emulator.serial,
      pkg: app.id,
    });
    const idle = await measureIdle({ serial: emulator.serial, pkg: app.id });
    if (!idle.pass) throw new Error(describeIdle(idle).split('\n').join('; '));
    const others = idle.busy.filter((thread) => thread.tid !== idle.pid);
    return (
      `main thread ${idle.main.perSecond.toFixed(1)} wakes/s over ${idle.seconds.toFixed(1)} s, ` +
      `0 scene buffers (${idle.surface}); ` +
      (others.length
        ? `at or above ${idle.limit}/s: ${others.map((thread) => `${thread.name} ${thread.perSecond.toFixed(1)}/s`).join(', ')}; `
        : `no thread at or above ${idle.limit}/s; `) +
      `cold start ${cold.launchState ?? '?'} TotalTime ${cold.totalTimeMs ?? '?'} ms, first scene frame ${cold.firstFrameMs ?? '?'} ms`
    );
  } finally {
    await app.restart();
  }
}

async function main(argv) {
  const option = (name) => {
    const at = argv.indexOf('--' + name);
    return at < 0 ? undefined : argv[at + 1];
  };
  const serial = option('serial');
  const pkg = option('package');
  if (!serial || !pkg) {
    console.error(
      'Usage: android-idle.mjs --serial <serial> --package <id> [--seconds 10] [--cold] [--activity <class>] [--out <file>]',
    );
    return 2;
  }
  const cold = argv.includes('--cold')
    ? await measureColdStart({
        serial,
        pkg,
        activity: option('activity') ?? ACTIVITY,
      })
    : undefined;
  if (cold)
    console.log(
      `cold start ${cold.launchState ?? '?'}: TotalTime ${cold.totalTimeMs ?? '?'} ms, first scene frame ${cold.firstFrameMs ?? '?'} ms`,
    );
  const idle = await measureIdle({
    serial,
    pkg,
    seconds: Number(option('seconds') ?? 10),
  });
  console.log(describeIdle(idle));
  const out = option('out');
  if (out) {
    mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    writeFileSync(out, JSON.stringify({ cold, idle }, null, 2) + '\n');
  }
  return idle.pass ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  main(process.argv.slice(2)).then(
    (code) => (process.exitCode = code),
    (error) => {
      console.error(error.message);
      process.exitCode = 1;
    },
  );
