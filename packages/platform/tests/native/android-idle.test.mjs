import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  framesSince,
  gfxinfoFrames,
  idleVerdict,
  latencyTimes,
  measureColdStart,
  measureIdle,
  parseTasks,
  sceneMarkers,
  sceneSurfaceLayers,
  startTimes,
} from '../native-device/android-idle.mjs';
import { countingVariant } from '../native-device/android-starter.mjs';

const PKG = 'dev.solidapp.aprobetv';
const PID = 4321;

/** `grep -H` over /proc/<pid>/task/*\/status, as adb prints it (CRLF included). */
function proc(threads) {
  return threads
    .flatMap(([tid, name, voluntary, nonvoluntary]) => [
      `/proc/${PID}/task/${tid}/status:Name:\t${name}`,
      `/proc/${PID}/task/${tid}/status:voluntary_ctxt_switches:\t${voluntary}`,
      `/proc/${PID}/task/${tid}/status:nonvoluntary_ctxt_switches:\t${nonvoluntary}`,
    ])
    .join('\r\n');
}

// Recorded shape of a NativeScript TV app's threads at the start of a window.
const START = [
  [4321, 'lidapp.aprobetv', 15234, 2210],
  [4330, 'Signal Catcher', 3, 0],
  [4335, 'HeapTaskDaemon', 41, 9],
  [4342, 'binder:4321_2', 310, 4],
  [4377, 'nsc-webgl', 8800, 120],
  [4390, 'RenderThread', 95, 7],
];
/** The window's end: `wakes` added to each thread, by name. */
const end = (wakes) =>
  START.map(([tid, name, voluntary, nonvoluntary]) => [
    tid,
    name,
    voluntary + (wakes[name] ?? 0),
    nonvoluntary,
  ]);

test('thread samples parse names and both kinds of context switch', () => {
  const tasks = parseTasks(proc(START));
  assert.equal(tasks.size, 6);
  assert.deepEqual(tasks.get(4321), {
    name: 'lidapp.aprobetv',
    switches: 17444,
  });
  assert.deepEqual(tasks.get(4342), { name: 'binder:4321_2', switches: 314 });
  assert.equal(parseTasks('grep: /proc/1/task/2/status: No such file').size, 0);
});

test('the chain left running fails: the main thread wakes every vsync', () => {
  const verdict = idleVerdict({
    pid: PID,
    before: parseTasks(proc(START)),
    after: parseTasks(proc(end({ 'lidapp.aprobetv': 600 }))),
    seconds: 10,
    frames: 0,
  });
  assert.equal(verdict.pass, false);
  assert.equal(verdict.main.perSecond, 60);
  assert.deepEqual(
    verdict.busy.map((thread) => thread.name),
    ['lidapp.aprobetv'],
  );
  assert.match(verdict.reasons[0], /main thread woke 60\.0 times a second/);
});

test('an idle scene passes and still lists any other busy thread', () => {
  const verdict = idleVerdict({
    pid: PID,
    before: parseTasks(proc(START)),
    after: parseTasks(
      proc(
        end({ 'lidapp.aprobetv': 3, HeapTaskDaemon: 1, 'binder:4321_2': 25 }),
      ),
    ),
    seconds: 10,
    frames: 0,
  });
  assert.equal(verdict.pass, true);
  assert.equal(verdict.main.perSecond, 0.3);
  assert.deepEqual(verdict.busy, [
    { tid: 4342, name: 'binder:4321_2', wakes: 25, perSecond: 2.5 },
  ]);
  assert.deepEqual(verdict.reasons, []);
});

test('the limit is strict, frames fail, and so do unknowns', () => {
  const before = parseTasks(proc(START));
  const at = idleVerdict({
    pid: PID,
    before,
    after: parseTasks(proc(end({ 'lidapp.aprobetv': 20 }))),
    seconds: 10,
    frames: 0,
  });
  assert.equal(at.pass, false, '2 wakes a second is not under 2');
  const drawn = idleVerdict({
    pid: PID,
    before,
    after: before,
    seconds: 10,
    frames: 3,
  });
  assert.deepEqual(drawn.reasons, ['3 scene buffers presented while idle']);
  const unread = idleVerdict({
    pid: PID,
    before,
    after: before,
    seconds: 10,
    frames: null,
  });
  assert.equal(unread.pass, false);
  const gone = idleVerdict({
    pid: 99,
    before,
    after: before,
    seconds: 10,
    frames: 0,
  });
  assert.deepEqual(gone.reasons, ['no main thread (pid 99)']);
});

const LIST = [
  'ScreenDecorOverlay#71',
  `${PKG}/com.tns.NativeScriptActivity#3455`,
  `SurfaceView[${PKG}/com.tns.NativeScriptActivity]#3456`,
  `SurfaceView[${PKG}/com.tns.NativeScriptActivity](BLAST)#3457`,
  `Background for SurfaceView[${PKG}/com.tns.NativeScriptActivity]#3458`,
  'SurfaceView[com.other.app/com.other.Main](BLAST)#99',
].join('\n');

/** `dumpsys SurfaceFlinger --latency <layer>`: the refresh period, then frame rows, empty rows last. */
const latency = (rows) =>
  [
    '16666666',
    ...rows.map((ns) =>
      ns === 0
        ? '0\t0\t0'
        : `${ns}\t${ns === 1066666666 ? '9223372036854775807' : ns + 500000}\t${ns - 100000}`,
    ),
  ].join('\n');

test("the scene's SurfaceView buffer layer and its new frames", () => {
  assert.deepEqual(sceneSurfaceLayers(LIST, PKG), [
    `SurfaceView[${PKG}/com.tns.NativeScriptActivity](BLAST)#3457`,
  ]);
  assert.deepEqual(
    sceneSurfaceLayers(
      `SurfaceView - ${PKG}/com.tns.NativeScriptActivity#0`,
      PKG,
    ),
    [`SurfaceView - ${PKG}/com.tns.NativeScriptActivity#0`],
  );
  assert.deepEqual(sceneSurfaceLayers('Wallpaper#2', PKG), []);
  // API 36: the handle and id stay in the name `--latency` takes.
  const api36 = [
    `RequestedLayerState{fceec04 SurfaceView[${PKG}/com.tns.NativeScriptActivity](BLAST)#3182 parentId=3181}`,
    `RequestedLayerState{fceec04 SurfaceView[${PKG}/com.tns.NativeScriptActivity]#3181 parentId=3180 relativeParentId=3177 z=-1}`,
    `RequestedLayerState{Background for fceec04 SurfaceView[${PKG}/com.tns.NativeScriptActivity]#3183 parentId=3181 relativeParentId=3177 z=-2147483648}`,
    `RequestedLayerState{53424f3 ${PKG}/com.tns.NativeScriptActivity#3176 parentId=3169}`,
  ].join('\n');
  assert.deepEqual(sceneSurfaceLayers(api36, PKG), [
    `fceec04 SurfaceView[${PKG}/com.tns.NativeScriptActivity](BLAST)#3182`,
  ]);
  const before = latencyTimes(latency([1000000000, 1016666666, 0, 0]));
  assert.deepEqual(before, [1000000000n, 1016666666n]);
  assert.equal(framesSince(before, before), 0);
  // A frame whose present fence is pending still counts.
  const after = latencyTimes(
    latency([1000000000, 1016666666, 1050000000, 1066666666]),
  );
  assert.equal(framesSince(before, after), 2);
  assert.equal(framesSince([], after), 4);
});

test('gfxinfo frame totals, scene markers and start times', () => {
  assert.equal(
    gfxinfoFrames(
      `Applications Graphics Acceleration Info:\nUptime: 1 Realtime: 1\n\n** Graphics info for pid ${PID} [${PKG}] **\n\nStats since: 120000000000ns\nTotal frames rendered: 57\nJanky frames: 3 (5.26%)\n`,
    ),
    57,
  );
  assert.equal(gfxinfoFrames('No process found for: x'), null);
  assert.deepEqual(
    sceneMarkers(
      [
        '--------- beginning of main',
        `  1766580000.123  ${PID}  ${PID} I SolidScene: first frame`,
        `  1766580000.456  ${PID}  ${PID} I SolidScene: idle 1`,
        `  1766580003.789  ${PID}  ${PID} I SolidScene: idle 2\r`,
      ].join('\n'),
    ),
    { idles: 2, firstFrame: 1766580000.123 },
  );
  assert.deepEqual(sceneMarkers(''), { idles: 0, firstFrame: undefined });
  assert.deepEqual(
    startTimes(
      `Starting: Intent { cmp=${PKG}/com.tns.NativeScriptActivity }\nStatus: ok\nLaunchState: COLD\nActivity: ${PKG}/com.tns.NativeScriptActivity\nTotalTime: 1234\nWaitTime: 1240\nComplete\n`,
    ),
    { launchState: 'COLD', totalTimeMs: 1234 },
  );
});

/**
 * An adb that answers each shell command from a script: the nth call of a
 * command gets the nth answer (the last one after that).
 */
function fakeAdb(t, answers) {
  const directory = mkdtempSync(path.join(tmpdir(), 'android-idle-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const state = path.join(directory, 'state.json');
  writeFileSync(state, JSON.stringify({ answers, calls: {}, log: [] }));
  const adb = path.join(directory, 'adb');
  writeFileSync(
    adb,
    `#!${process.execPath}
const fs = require('fs');
const state = JSON.parse(fs.readFileSync(${JSON.stringify(state)}, 'utf8'));
const command = process.argv[5];
state.log.push(command);
const key = Object.keys(state.answers).find((k) => command.includes(k));
if (key === undefined) { fs.writeFileSync(${JSON.stringify(state)}, JSON.stringify(state)); process.stderr.write('unexpected: ' + command); process.exit(1); }
const n = state.calls[key] ?? 0;
state.calls[key] = n + 1;
fs.writeFileSync(${JSON.stringify(state)}, JSON.stringify(state));
const list = state.answers[key];
process.stdout.write(list[Math.min(n, list.length - 1)]);
`,
  );
  chmodSync(adb, 0o755);
  return {
    adb,
    log: () => JSON.parse(readFileSync(state, 'utf8')).log,
  };
}

const marker = (n) =>
  `  1766580000.456  ${PID}  ${PID} I SolidScene: idle ${n}`;

test('measureIdle waits for the idle marker and gates a SurfaceView scene', async (t) => {
  const fake = fakeAdb(t, {
    pidof: [`${PID}\n`],
    '--list': [LIST],
    '--latency': [latency([1000000000, 1016666666, 0])],
    // The window is 50 ms here: no wake at all keeps the rate under the limit.
    'grep -H': [proc(START), proc(end({ HeapTaskDaemon: 1 }))],
    logcat: ['', marker(1)],
  });
  const result = await measureIdle({
    adb: fake.adb,
    serial: 'emulator-5602',
    pkg: PKG,
    seconds: 0.05,
  });
  assert.equal(result.pass, true, result.reasons.join('; '));
  assert.equal(result.surface, 'surface-view');
  assert.equal(result.frames, 0);
  assert.equal(result.attempt, 1);
  assert.equal(result.main.wakes, 0);
  const log = fake.log();
  assert.ok(
    log.includes(
      `dumpsys SurfaceFlinger --latency 'SurfaceView[${PKG}/com.tns.NativeScriptActivity](BLAST)#3457'`,
    ),
  );
  assert.ok(
    log.some((command) =>
      command.startsWith(
        `grep -H -E '^(Name|voluntary_ctxt_switches|nonvoluntary_ctxt_switches):' /proc/${PID}/task/*/status`,
      ),
    ),
  );
  // The window opened only after the second log read found the marker.
  const reads = log.flatMap((command, i) =>
    command.startsWith('logcat') ? [i] : [],
  );
  assert.ok(log.findIndex((command) => command.startsWith('grep')) > reads[1]);
});

test('a window the scene drew in is measured again after its next idle', async (t) => {
  const fake = fakeAdb(t, {
    pidof: [`${PID}\n`],
    '--list': [LIST],
    '--latency': [
      latency([1000000000, 0]),
      latency([1000000000, 1016666666, 0]),
      latency([1000000000, 1016666666, 0]),
    ],
    'grep -H': [
      proc(START),
      proc(end({ 'lidapp.aprobetv': 40 })),
      proc(START),
      proc(end({})),
    ],
    logcat: [marker(1), marker(2)],
  });
  const result = await measureIdle({
    adb: fake.adb,
    serial: 'emulator-5602',
    pkg: PKG,
    seconds: 0.05,
  });
  assert.equal(result.attempt, 2);
  assert.equal(result.frames, 0);
  assert.equal(result.pass, true, result.reasons.join('; '));
});

test('a TextureView scene is counted in gfxinfo, and unreadable rows fail', async (t) => {
  const gfx = (n) =>
    `** Graphics info for pid ${PID} [${PKG}] **\nTotal frames rendered: ${n}\n`;
  const texture = fakeAdb(t, {
    pidof: [`${PID}\n`],
    '--list': ['Wallpaper#2'],
    gfxinfo: [gfx(57), gfx(57)],
    'grep -H': [proc(START), proc(end({}))],
    logcat: [marker(1)],
  });
  const idle = await measureIdle({
    adb: texture.adb,
    serial: 'emulator-5600',
    pkg: PKG,
    seconds: 0.05,
  });
  assert.equal(idle.surface, 'texture-view');
  assert.equal(idle.pass, true);
  const unreadable = fakeAdb(t, {
    pidof: [`${PID}\n`],
    '--list': [LIST],
    '--latency': ['16666666\n'],
    'grep -H': [proc(START), proc(end({}))],
    logcat: [marker(1)],
  });
  const blind = await measureIdle({
    adb: unreadable.adb,
    serial: 'emulator-5602',
    pkg: PKG,
    seconds: 0.05,
    attempts: 1,
  });
  assert.equal(blind.frames, null);
  assert.equal(blind.pass, false);
});

test('a cold start records TotalTime and the time to the first scene frame', async (t) => {
  const fake = fakeAdb(t, {
    'force-stop': [''],
    'date +%s.%N': [
      `1766580000.000000000\nStarting: Intent { cmp=${PKG}/com.tns.NativeScriptActivity }\nStatus: ok\nLaunchState: COLD\nTotalTime: 812\nWaitTime: 815\nComplete\n`,
    ],
    pidof: ['', `${PID}\n`],
    logcat: [`  1766580001.250  ${PID}  ${PID} I SolidScene: first frame`],
  });
  const cold = await measureColdStart({
    adb: fake.adb,
    serial: 'emulator-5602',
    pkg: PKG,
  });
  assert.deepEqual(cold, {
    launchState: 'COLD',
    totalTimeMs: 812,
    firstFrameMs: 1250,
  });
  assert.ok(
    fake
      .log()
      .includes(
        `date +%s.%N; am start -W -n ${PKG}/com.tns.NativeScriptActivity`,
      ),
  );
});

test("the starter's counting variant logs the marker the gate waits for", () => {
  const template = readFileSync(
    new URL('../../cli/templates/app/app.tsx', import.meta.url),
    'utf8',
  );
  const variant = countingVariant(template);
  assert.ok(
    variant.startsWith(
      "import { getRenderer } from '@solid-multiplatform/platform';\n",
    ),
  );
  assert.match(
    variant,
    /getRenderer\(\)\.on\('idle', \(\) =>\n\s+android\.util\.Log\.i\('SolidScene', 'idle ' \+ \+\+idles\),/,
  );
  const logged = `  1766580000.456  ${PID}  ${PID} I SolidScene: ${'idle ' + 3}`;
  assert.equal(sceneMarkers(logged).idles, 3);
});
