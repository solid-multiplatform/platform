// The window test: the window's size in layout units at every display scale,
// the app's initial and minimum size (resources/app.json and the flags),
// cursor shapes, the close request an app may refuse and the quit it may
// not, Back from the mouse and the keyboard, and the system's reduced-motion
// setting. Each case runs app.tsx in the runtime on an X server of its own,
// so that each can have its own screen size and display scale.
//
//   node tests/window/run.mjs
//
// X11 only (Xvfb and xdotool); under another video driver it says so and
// skips. The reduced-motion cases need dbus-daemon and Python's GLib
// bindings for the stand-in portal on a bus of the test's own; without them
// they skip, unless SOLID_DESKTOP_REQUIRE_DBUS=1 (CI) makes that a failure.
// Nothing here reaches the user's session: every display and bus is the
// test's.
//
// The motion cases read the setting as an app does, through the `preferences`
// service that `startApp` binds to `wantsReducedMotion()`.
// feature-matrix verifies on desktop-linux: preferences
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { bundle, defaultRuntime } from '../../cli/bundle.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const has = (program) =>
  spawnSync('sh', ['-c', `command -v ${program}`]).status === 0;

if ((process.env.SOLID_DESKTOP_VIDEO_DRIVER ?? 'x11') !== 'x11') {
  console.log(
    `window: SKIPPED, not verified here: it runs on X servers of its own, and the driver is ${process.env.SOLID_DESKTOP_VIDEO_DRIVER}`,
  );
  process.exit(0);
}
for (const program of ['Xvfb', 'xdotool']) {
  assert.ok(has(program), `window: ${program} is not installed`);
}
// Newer Xvfb gives its RandR output a size of its own unless told, and SDL
// takes a display's bounds from RandR.
const crtcs = spawnSync('Xvfb', ['-help'], {
  encoding: 'utf8',
}).stderr.includes('-crtcs');

const NOWHERE = 'unix:path=/nonexistent/solid-desktop-test';
// A short path: a socket's is limited to about a hundred bytes.
const out = mkdtempSync(path.join(tmpdir(), 'solid-window-'));
const environment = { ...process.env };
for (const name of ['WAYLAND_DISPLAY', 'DISPLAY', 'DBUS_SESSION_BUS_ADDRESS'])
  delete environment[name];
Object.assign(environment, {
  HOME: out,
  XDG_RUNTIME_DIR: out,
  SDL_VIDEODRIVER: 'x11',
  LIBGL_ALWAYS_SOFTWARE: '1',
  SOLID_DESKTOP_TEST: '1',
  DBUS_SESSION_BUS_ADDRESS: NOWHERE,
  DBUS_SYSTEM_BUS_ADDRESS: NOWHERE,
});

const started = [];
const running = (child) => child.exitCode === null && child.signalCode === null;
process.on('exit', () => {
  for (const child of started) if (running(child)) child.kill('SIGKILL');
});
const stopped = (child) =>
  new Promise((resolve) => {
    if (!running(child)) return resolve();
    child.once('close', resolve);
    child.kill();
  });

/** An X server with a screen of `size` (`WxH`); resolves with its display. */
function xserver(size) {
  const args = [
    '-displayfd',
    '3',
    '-screen',
    '0',
    `${size}x24`,
    '-nolisten',
    'tcp',
  ];
  if (crtcs) args.push('-crtcs', `1@${size}`);
  const child = spawn('Xvfb', args, {
    stdio: ['ignore', 'ignore', 'pipe', 'pipe'],
  });
  started.push(child);
  return new Promise((resolve, reject) => {
    let text = '';
    const timer = setTimeout(
      () => reject(new Error('Xvfb did not start')),
      20000,
    );
    child.stdio[3].setEncoding('utf8').on('data', (chunk) => {
      text += chunk;
      if (text.includes('\n')) {
        clearTimeout(timer);
        resolve({ child, display: `:${text.trim()}` });
      }
    });
    child.on('exit', (code) => reject(new Error(`Xvfb exited with ${code}`)));
  });
}

/** Starts a program and resolves with the first line it prints. */
function start(program, args, extra = {}) {
  const child = spawn(program, args, {
    env: { ...environment, ...extra },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  started.push(child);
  const lines = [];
  return new Promise((resolve, reject) => {
    let text = '';
    const timer = setTimeout(
      () => reject(new Error(`${program} printed no line in 30 s`)),
      30000,
    );
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      text += chunk;
      const parts = text.split('\n');
      text = parts.pop();
      lines.push(...parts);
      if (lines.length > 0) {
        clearTimeout(timer);
        resolve({ child, lines });
      }
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`${program} exited with ${code}`));
    });
  });
}

const script = await bundle({
  entry: path.join(here, 'app.tsx'),
  outfile: path.join(out, 'window.js'),
});
const appJson = path.join(out, 'app.json');

/**
 * Runs one case of app.tsx on an X server of its own. Resolves with what it
 * printed, its report and how it ended.
 */
async function run(
  name,
  {
    screen = '1280x720',
    factor = '1',
    flags = [],
    args = [],
    env = {},
    onStep,
  } = {},
) {
  const x = await xserver(screen);
  try {
    const child = spawn(
      defaultRuntime,
      [...flags, script, '--', name, ...args],
      {
        env: {
          ...environment,
          DISPLAY: x.display,
          SDL_VIDEO_X11_SCALING_FACTOR: factor,
          ...env,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    started.push(child);
    let stdout = '';
    let stderr = '';
    let partial = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 60000);
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      stdout += chunk;
      partial += chunk;
      const lines = partial.split('\n');
      partial = lines.pop();
      for (const line of lines) {
        if (!line.startsWith('STEP ')) continue;
        try {
          onStep?.(line.slice(5), x.display);
        } catch (error) {
          stderr += `driver: ${error.message}\n`;
          child.kill('SIGKILL');
        }
      }
    });
    child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
    const status = await new Promise((resolve) =>
      child.on('close', (code, signal) => resolve(code ?? signal)),
    );
    clearTimeout(timer);
    const line = stdout.split('\n').find((l) => l.startsWith('WINDOW '));
    assert.ok(line, `${name}: no result (exit ${status}):\n${stdout}${stderr}`);
    const report = JSON.parse(line.slice(7));
    assert.deepEqual(report.failures, [], `${name}: ${stderr}`);
    // Only the renderer's note that it runs no image worker is expected.
    const errors = stderr
      .split('\n')
      .filter(
        (l) => l !== '' && !l.startsWith('[SolidTV] Image worker count is 0'),
      );
    return { report, stdout, errors, status };
  } finally {
    await stopped(x.child);
  }
}

const xdo = (display, ...args) =>
  spawnSync('xdotool', args, {
    encoding: 'utf8',
    env: { ...environment, DISPLAY: display },
  }).stdout.trim();

try {
  // 1. The window opens at the app's layout size at every display scale:
  //    before this, 1280 x 720 window coordinates were pixels on X11, so
  //    the layout was 853 x 480 at 150 % and 640 x 360 at 200 %.
  for (const [factor, screen, pixels] of [
    ['1', '1280x720', [1280, 720]],
    ['1.5', '1920x1080', [1920, 1080]],
    ['2', '2560x1440', [2560, 1440]],
  ]) {
    const { report, errors, status } = await run('size', { factor, screen });
    assert.deepEqual(
      report.start,
      {
        width: 1280,
        height: 720,
        scale: Number(factor),
        pixelWidth: pixels[0],
        pixelHeight: pixels[1],
      },
      `scale ${factor}`,
    );
    assert.equal(status, 0);
    assert.deepEqual(errors, []);
  }
  console.log(
    'window: 1280 x 720 layout units at scales 1, 1.5 and 2 (1280 x 720, 1920 x 1080 and 2560 x 1440 pixels)',
  );

  // 2. Too large for its screen: fitted to it, its proportions kept.
  {
    const { report } = await run('size', { factor: '2', screen: '1280x720' });
    assert.deepEqual(report.start, {
      width: 640,
      height: 360,
      scale: 2,
      pixelWidth: 1280,
      pixelHeight: 720,
    });
  }
  console.log(
    'window: at 200 % on a 1280 x 720 screen the window fits the screen (640 x 360 units)',
  );

  // 3. The app's own size and minimum, from resources/app.json and from the
  //    flags, which win over it.
  const sized = {
    titleBar: 'native',
    window: { width: 1000, height: 600, minWidth: 640, minHeight: 400 },
  };
  for (const [source, json, flags, factor, screen] of [
    ['app.json', sized, [], '1', '1280x720'],
    [
      'flags',
      { window: { width: 900, height: 500, minWidth: 100, minHeight: 100 } },
      ['--window-size=1000x600', '--min-window-size=640x400'],
      '1',
      '1280x720',
    ],
    ['app.json at 150 %', sized, [], '1.5', '1920x1080'],
  ]) {
    writeFileSync(appJson, JSON.stringify(json));
    const { report } = await run('size', {
      factor,
      screen,
      flags,
      args: ['shrink'],
    });
    const scale = Number(factor);
    assert.deepEqual(
      [
        report.start.width,
        report.start.height,
        report.start.pixelWidth,
        report.start.pixelHeight,
      ],
      [1000, 600, 1000 * scale, 600 * scale],
      source,
    );
    // setSize(300, 200) asks for less than the minimum: it stops there.
    assert.deepEqual(
      [report.shrunk.width, report.shrunk.height],
      [640, 400],
      `${source}: ${JSON.stringify(report.shrunk)}`,
    );
  }
  // The app sets and removes its minimum while it runs, in layout units at
  // 150 %.
  {
    const { report } = await run('size', {
      factor: '1.5',
      screen: '1920x1080',
      args: ['setmin'],
    });
    assert.deepEqual(report.setMinimum, [
      [500, 300],
      [300, 200],
    ]);
  }
  // The minimum follows the display's scale: at 200 % it is twice the
  // pixels, so the layout still cannot go below 640 x 400.
  {
    writeFileSync(appJson, JSON.stringify(sized));
    const { report } = await run('size', {
      screen: '2560x1440',
      args: ['rescale'],
    });
    assert.deepEqual(report.rescaled, {
      width: 640,
      height: 400,
      pixelWidth: 1280,
      pixelHeight: 800,
    });
  }
  rmSync(appJson);
  // A size larger than any screen is fitted to it with its proportions
  // kept: a square stays square.
  {
    const { report } = await run('size', {
      flags: ['--window-size=65535x65535'],
    });
    assert.deepEqual(
      [report.start.width, report.start.height],
      [720, 720],
      JSON.stringify(report.start),
    );
  }
  // Sizes the runtime cannot take are refused before anything opens.
  for (const flag of [
    '--window-size=0x600',
    '--window-size=1280x0',
    '--window-size=65536x720',
    '--window-size=1280',
    '--min-window-size=-1x0',
  ]) {
    const refused = spawnSync(defaultRuntime, [flag, script], {
      env: environment,
      encoding: 'utf8',
    });
    assert.equal(refused.status, 2, `${flag}: ${refused.stderr}`);
    assert.match(refused.stderr, /is not a size such as 1280x720/, flag);
  }
  console.log(
    'window: 1000 x 600 with a 640 x 400 minimum from app.json and from the flags (which win), at 100 % and 150 %, and in layout units after the scale changed; a huge size fitted to the screen; bad sizes refused',
  );

  // 4. Cursors.
  {
    const { report } = await run('cursor');
    assert.deepEqual(report.shapes, ['text', 'pointer', 'default']);
    assert.equal(report.sameShapeCalls, 0, 'moving within a node called SDL');
    assert.equal(report.idle.cursorCalls, 0);
    assert.equal(report.idle.frames, 0);
    assert.ok(report.idle.wakeups <= 1, `idle: ${report.idle.wakeups} wakeups`);
    console.log(
      `window: the cursor is text, pointer, then default across the scene; settled 2 s: ${report.idle.wakeups} wakeup, no cursor call`,
    );
  }

  // 5. Back.
  {
    const { report } = await run('back');
    // The host's memory history starts at the empty path, as Roku's does.
    assert.deepEqual(report.paths, [
      '',
      '/detail',
      '', // the mouse's back button
      '/detail',
      '', // Alt+Left
      '/detail',
      '/detail', // Escape is not Back
      '/detail', // nor a plain Left
    ]);
    // Back focuses the card that was focused, though `restore` moved it
    // from second to last.
    assert.deepEqual(report.focused, [
      'b',
      'detail',
      'b',
      'detail',
      'b',
      'detail',
      'detail',
      'detail',
    ]);
    assert.deepEqual(report.order, ['c', 'a', 'b']);
    // Alt+Left held down with five repeats goes back once, and three
    // presses of the back button there leave the app where it is.
    assert.deepEqual(report.held, ['/more', '/detail', '']);
    console.log(
      'window: the mouse back button and Alt+Left go back and focus the same card after a reorder; Escape and Left do not',
    );
  }

  // 6. Closing: refused by the app, from the test's event and from the
  //    window manager's request; then accepted. Quit cannot be refused.
  {
    const { report, stdout, status, errors } = await run('close', {
      onStep(step, display) {
        assert.equal(step, 'wm-close');
        const id = xdo(
          display,
          'search',
          '--name',
          '^Solid window test$',
        ).split('\n')[0];
        assert.ok(id, 'no window to close');
        const sent = spawnSync(
          'python3',
          ['-I', path.join(here, 'close-window.py'), id],
          {
            encoding: 'utf8',
            env: { ...environment, DISPLAY: display },
          },
        );
        assert.equal(sent.status, 0, sent.stderr);
      },
    });
    assert.equal(report.refused, 1);
    assert.equal(
      report.refusedReal,
      2,
      'the real close request did not reach the listener, or ended the app',
    );
    assert.ok(
      stdout.split('\n').includes('DISPOSED'),
      'an accepted close did not dispose of the app',
    );
    assert.equal(status, 0);
    assert.deepEqual(errors, []);
    const quit = await run('quit');
    assert.equal(quit.report.refused, 1);
    assert.ok(
      quit.stdout.split('\n').includes('DISPOSED'),
      'quit did not dispose of the app',
    );
    assert.equal(quit.status, 0);
    console.log(
      'window: a close listener keeps the window open against the test event and the window manager; accepting ends the app; quit ends it regardless',
    );
  }

  // 7. Reduced motion, from a stand-in for the desktop portal.
  const bus =
    has('dbus-daemon') &&
    spawnSync('python3', ['-c', 'from gi.repository import Gio, GLib'])
      .status === 0;
  if (!bus) {
    if (process.env.SOLID_DESKTOP_REQUIRE_DBUS === '1') {
      throw new Error('reduced motion needs dbus-daemon and python3-gi');
    }
    console.log(
      'window: reduced motion SKIPPED, not verified here: no dbus-daemon or python3-gi',
    );
  } else {
    // No session bus at all: not reduced, and nothing on standard error.
    {
      const { report, errors } = await run('motion');
      assert.deepEqual(report.reducedMotion, [false]);
      assert.deepEqual(errors, []);
      assert.ok(report.idleWakeups <= 1, `idle: ${report.idleWakeups} wakeups`);
    }
    writeFileSync(
      path.join(out, 'session.conf'),
      `<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN"
 "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig>
  <type>session</type>
  <listen>unix:dir=${out}</listen>
  <policy context="default">
    <allow send_destination="*" eavesdrop="true"/>
    <allow eavesdrop="true"/>
    <allow own="*"/>
  </policy>
</busconfig>
`,
    );
    const daemon = await start('dbus-daemon', [
      `--config-file=${path.join(out, 'session.conf')}`,
      '--nofork',
      '--print-address',
    ]);
    const address = daemon.lines[0];
    const onBus = { DBUS_SESSION_BUS_ADDRESS: address };
    // A bus without a portal: not reduced, nothing on standard error.
    {
      const { report, errors } = await run('motion', { env: onBus });
      assert.deepEqual(report.reducedMotion, [false]);
      assert.deepEqual(errors, []);
    }
    // The app's first frame has the setting (asked as the window opened);
    // a portal that answers only after the app started (`slow`) is asked
    // again and followed when it answers.
    for (const kind of ['gnome', 'kde', 'appearance', 'old', 'slow']) {
      const portal = await start(
        'python3',
        [path.join(here, 'portal-stub.py'), kind],
        onBus,
      );
      assert.equal(portal.lines[0], 'READY');
      const flip = kind === 'gnome';
      const late = kind === 'slow';
      const { report, errors } = await run('motion', {
        env: onBus,
        args: flip ? ['flip'] : late ? ['late'] : [],
        onStep(step) {
          assert.equal(step, 'flip');
          portal.child.kill('SIGUSR1');
        },
      });
      assert.deepEqual(
        report.reducedMotion,
        flip ? [true, false] : late ? [false, true] : [true],
        kind,
      );
      // An animation started while it was on landed at once.
      assert.deepEqual(report.animation, [300, 'stopped'], kind);
      assert.deepEqual(errors, [], kind);
      assert.ok(
        report.idleWakeups <= 1,
        `${kind} idle: ${report.idleWakeups} wakeups`,
      );
      if (kind === 'old') {
        // Version 1 has no ReadOne: the runtime asked Read instead.
        assert.ok(
          portal.lines.includes(
            'Read org.gnome.desktop.interface enable-animations',
          ),
          portal.lines.join('\n'),
        );
      }
      await stopped(portal.child);
    }
    await stopped(daemon.child);
    console.log(
      "window: reduced motion from the portal (GNOME, KDE, the appearance key, a version 1 portal) in the app's first frame, followed when a slow portal answers late, an animation landing at once while it is on, read again when the window gains focus; not reduced without a portal or a bus; idle afterwards",
    );
  }
  console.log('window tests passed');
} finally {
  for (const child of started) if (running(child)) child.kill('SIGKILL');
  rmSync(out, { recursive: true, force: true });
}
