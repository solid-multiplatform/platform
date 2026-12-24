// The desktop and Windows targets' logic that needs no display or VM.
//
//   node --test scripts/lab/tests/desktop.test.mjs
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import * as lib from '../lib/desktop.mjs';

test('options: values, lists, flags, positionals and --', () => {
  const parsed = lib.options(
    [
      'a',
      '--size',
      '800x600',
      '--arg=x',
      '--arg',
      'y',
      '--root',
      '-3',
      '--',
      '--z',
    ],
    { values: ['size'], lists: ['arg'] },
  );
  assert.deepEqual(parsed, {
    _: ['a', '-3', '--z'],
    size: '800x600',
    arg: ['x', 'y'],
    root: true,
  });
  assert.throws(() => lib.options(['--size'], { values: ['size'] }), {
    exitCode: 2,
  });
});

test('parseSize and integer reject what is not a size or a number', () => {
  assert.deepEqual(lib.parseSize('1920x1080'), { width: 1920, height: 1080 });
  for (const bad of ['1920', '10x10', '1920x1080x2', 'axb']) {
    assert.throws(() => lib.parseSize(bad), { exitCode: 2 });
  }
  assert.equal(lib.integer('-4', 'dy'), -4);
  assert.throws(() => lib.integer('4.5', 'x'), /x must be a whole number/);
  assert.throws(() => lib.integer(undefined, 'y'), { exitCode: 2 });
});

test('integers needs every positional without a default; seconds is positive', () => {
  assert.deepEqual(
    lib.integers(['1', '2', '3', '4'], ['x1', 'y1', 'x2', 'y2', 'ms'], {
      ms: '300',
    }),
    [1, 2, 3, 4, 300],
  );
  // swipe 1 2 3: y2 is missing, not NaN.
  assert.throws(() => lib.integers(['1', '2', '3'], ['x1', 'y1', 'x2', 'y2']), {
    exitCode: 2,
    message: /y2 must be a whole number/,
  });
  assert.equal(lib.seconds(undefined, 'seconds', 5), 5);
  assert.equal(lib.seconds('0.5', 'seconds', 5), 0.5);
  for (const bad of ['abc', '0', '-1', 'Infinity']) {
    assert.throws(() => lib.seconds(bad, 'seconds', 5), { exitCode: 2 });
  }
});

test('idleVerdict fails a loop that wakes without drawing', () => {
  const window = { presents: 0, frames: 0, wakeups: 0 };
  assert.equal(lib.idleVerdict(window).pass, true);
  // One wake is allowed, as in the host's own idle tests.
  assert.equal(lib.idleVerdict({ ...window, wakeups: 1 }).pass, true);
  // A 200 ms interval that never draws: 15 wakeups in 3 s.
  assert.equal(lib.idleVerdict({ ...window, wakeups: 15 }).pass, false);
  assert.equal(lib.idleVerdict({ ...window, frames: 1 }).pass, false);
  assert.equal(lib.idleVerdict({ ...window, presents: 1 }).pass, false);
  assert.deepEqual(lib.idleVerdict(window).baseline, {
    framesDrawn: 0,
    framesRun: 0,
    wakeupsAtMost: 1,
  });
});

test('lockOwner reads the X server pid from its lock file', () => {
  const files = { '/tmp/.X91-lock': '     12345\n', '/tmp/.X92-lock': 'junk' };
  const read = (file) => {
    if (!(file in files)) throw new Error('ENOENT');
    return files[file];
  };
  assert.equal(lib.lockOwner(91, read), 12345);
  assert.equal(lib.lockOwner(92, read), undefined);
  assert.equal(lib.lockOwner(93, read), undefined);
});

test('key names: the focus manager reads Escape as Back on a keyboard', () => {
  assert.deepEqual(
    ['up', 'select', 'back', 'Tab', 'ctrl+a', 'F5'].map(lib.xkey),
    ['Up', 'Return', 'Escape', 'Tab', 'ctrl+a', 'F5'],
  );
  assert.deepEqual(lib.qemuChord('back'), ['KEY_ESC']);
  assert.deepEqual(lib.qemuChord('win+r'), ['KEY_LEFTMETA', 'KEY_R']);
  assert.deepEqual(lib.qemuChord('KEY_F11'), ['KEY_F11']);
  assert.throws(() => lib.qemuChord('nope'), { exitCode: 2 });
});

test('qemuKeysFor types a US layout, shift where it needs one', () => {
  const typed = [...'aZ4 !"\\\n'].map(lib.qemuKeysFor);
  assert.deepEqual(typed, [
    ['KEY_A'],
    ['KEY_LEFTSHIFT', 'KEY_Z'],
    ['KEY_4'],
    ['KEY_SPACE'],
    ['KEY_LEFTSHIFT', 'KEY_1'],
    ['KEY_LEFTSHIFT', 'KEY_APOSTROPHE'],
    ['KEY_BACKSLASH'],
    ['KEY_ENTER'],
  ]);
  assert.throws(() => lib.qemuKeysFor('é'), /US layout/);
});

test('dragArgs: press, one move per 16 ms ending at the target, release', () => {
  const args = lib.dragArgs('7', 0, 0, 100, 50, 64);
  assert.deepEqual(args.slice(0, 7), [
    'mousemove',
    '--window',
    '7',
    '0',
    '0',
    'mousedown',
    '1',
  ]);
  const moves = args.filter((a) => a === 'mousemove').length - 1;
  assert.equal(moves, 4);
  assert.deepEqual(args.slice(-9), [
    'sleep',
    '0.016',
    'mousemove',
    '--window',
    '7',
    '100',
    '50',
    'mouseup',
    '1',
  ]);
});

test('wheelArgs: X buttons 5/4 down/up and 7/6 right/left', () => {
  assert.deepEqual(lib.wheelArgs('7', 10, 20, -2, 3), [
    'mousemove',
    '--window',
    '7',
    '10',
    '20',
    'click',
    '--repeat',
    '2',
    '--delay',
    '40',
    '4',
    'click',
    '--repeat',
    '3',
    '--delay',
    '40',
    '7',
  ]);
});

const LINE =
  'SOLID_STATS {"ms":5040.0,"wakeups":579,"frames":289,"presents":289,"missed":2,"periodMs":16.67,"intervalMs":{"count":288,"p50":17.5,"p90":17.7,"p99":17.77,"max":34.1},"workMs":{"count":289,"p50":1.6,"p90":4.5,"p99":6.2,"max":7.47}}';

test('lastStats finds the newest SOLID_STATS line among app output', () => {
  const text = `hello\n${LINE.replace('5040.0', '1.0')}\nworld\n${LINE}\n`;
  assert.equal(lib.lastStats(text).ms, 5040);
  assert.equal(lib.lastStats('no stats\n'), undefined);
});

test('perfResult: frames are presents, frame time is the interval', () => {
  const result = lib.perfResult(lib.lastStats(LINE));
  assert.equal(result.seconds, 5.04);
  assert.equal(result.frames, 289);
  assert.equal(result.fps, 57.3);
  assert.deepEqual(result.frameTimeMs, {
    p50: 17.5,
    p90: 17.7,
    p99: 17.77,
    max: 34.1,
  });
  assert.equal(result.missedFrames, 2);
  const still = lib.perfResult({
    ms: 1000,
    wakeups: 0,
    frames: 0,
    presents: 0,
    missed: 0,
    periodMs: 16.67,
    intervalMs: { count: 0 },
    workMs: { count: 0 },
  });
  assert.equal(still.frameTimeMs, null);
  assert.equal(still.fps, 0);
});

test('pngSize reads the header and refuses what is not a PNG', () => {
  const header = Buffer.alloc(24);
  Buffer.from('89504e470d0a1a0a', 'hex').copy(header);
  header.writeUInt32BE(1280, 16);
  header.writeUInt32BE(720, 20);
  assert.deepEqual(lib.pngSize(header), { width: 1280, height: 720 });
  assert.equal(lib.pngSize(Buffer.from('P6\n1280 720\n')), undefined);
});

test('freeDisplay skips displays with a lock or a socket', () => {
  const taken = new Set(['/tmp/.X90-lock', '/tmp/.X11-unix/X91']);
  assert.equal(
    lib.freeDisplay(90, 99, (file) => taken.has(file)),
    92,
  );
  assert.throws(() => lib.freeDisplay(90, 91, (file) => taken.has(file)));
});

test('threadSwitches and wokenThreads read /proc and leave the stats thread out', () => {
  const proc = mkdtempSync(path.join(tmpdir(), 'lab-proc-'));
  const thread = (tid, name, switches) => {
    mkdirSync(path.join(proc, '42/task', tid), { recursive: true });
    writeFileSync(
      path.join(proc, '42/task', tid, 'status'),
      `Name:\t${name}\nState:\tS\nvoluntary_ctxt_switches:\t${switches}\n`,
    );
  };
  try {
    thread('42', 'solid-desktop', 10);
    thread('43', 'solid-stats', 1);
    thread('44', 'llvmpipe-0', 5);
    const before = lib.threadSwitches(42, proc);
    thread('42', 'solid-desktop', 12);
    thread('43', 'solid-stats', 3);
    thread('45', 'decode', 1);
    const after = lib.threadSwitches(42, proc);
    assert.deepEqual(lib.wokenThreads(before, after), [
      ['solid-desktop 42', 2],
      ['decode 45', 1],
    ]);
  } finally {
    rmSync(proc, { recursive: true, force: true });
  }
});

test('memoryOf reads kB fields as bytes', () => {
  assert.deepEqual(
    lib.memoryOf('VmHWM:\t  300 kB\nVmRSS:\t  200 kB\nRssAnon:\t 100 kB\n'),
    { VmRSS: 204800, VmHWM: 307200, RssAnon: 102400 },
  );
});

test("displayEnvironment removes the owner's display and buses", () => {
  const env = lib.displayEnvironment(
    {
      PATH: '/bin',
      DISPLAY: ':0',
      WAYLAND_DISPLAY: 'wayland-1',
      DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus',
      XAUTHORITY: '/home/u/.Xauthority',
      GTK_IM_MODULE: 'ibus',
      HOME: '/home/u',
    },
    93,
    { HOME: '/var/tmp/lab/home' },
  );
  assert.equal(env.DISPLAY, ':93');
  assert.equal(env.WAYLAND_DISPLAY, undefined);
  assert.equal(env.XAUTHORITY, undefined);
  assert.equal(env.GTK_IM_MODULE, undefined);
  assert.match(env.DBUS_SESSION_BUS_ADDRESS, /nonexistent/);
  assert.equal(env.SDL_VIDEODRIVER, 'x11');
  assert.equal(env.LIBGL_ALWAYS_SOFTWARE, '1');
  assert.equal(env.HOME, '/var/tmp/lab/home');
  assert.equal(env.PATH, '/bin');
});

test("desktopBuildScript reads the app's build:desktop command", () => {
  assert.deepEqual(
    lib.desktopBuildScript(
      'node ../../packages/host-desktop/cli/index.mjs build src/main.desktop.tsx --out dist/desktop --assets ../../packages/platform/bench/public/fonts',
    ),
    {
      entry: 'src/main.desktop.tsx',
      assets: ['../../packages/platform/bench/public/fonts'],
      bytecode: false,
    },
  );
  assert.equal(lib.desktopBuildScript('vite build'), undefined);
  assert.equal(lib.desktopBuildScript(undefined), undefined);
});

test('exec reports a missing program as 127 and passes input', async () => {
  assert.equal((await lib.exec('/nonexistent/program', [])).code, 127);
  const echoed = await lib.exec('cat', [], { input: 'through stdin' });
  assert.deepEqual([echoed.code, echoed.stdout], [0, 'through stdin']);
  await assert.rejects(lib.must('sh', ['-c', 'echo bad >&2; exit 3']), /bad/);
});

test('overflow lists visible boxed nodes outside the viewport, by side', () => {
  const nodes = [
    {
      id: 'a',
      type: 'frame',
      x: 0,
      y: 0,
      width: 300,
      height: 200,
      visible: true,
    },
    {
      id: 'b',
      type: 'slider',
      text: 'Volume',
      x: 230,
      y: 50,
      width: 160,
      height: 40,
      visible: true,
    },
    {
      id: 'c',
      type: 'button',
      x: -5,
      y: 190,
      width: 20,
      height: 20,
      visible: true,
    },
    {
      id: 'd',
      type: 'button',
      x: 400,
      y: 0,
      width: 10,
      height: 10,
      visible: false,
    },
    { id: 'e', type: 'button', x: 0, y: 0, width: 0, height: 0, visible: true },
    { id: 'f', type: 'application', visible: true },
  ];
  assert.deepEqual(lib.overflow(nodes, { width: 300, height: 200 }), [
    {
      id: 'b',
      type: 'slider',
      text: 'Volume',
      x: 230,
      y: 50,
      width: 160,
      height: 40,
      outside: { left: 0, top: 0, right: 90, bottom: 0 },
    },
    {
      id: 'c',
      type: 'button',
      x: -5,
      y: 190,
      width: 20,
      height: 20,
      outside: { left: 5, top: 0, right: 0, bottom: 10 },
    },
  ]);
});
