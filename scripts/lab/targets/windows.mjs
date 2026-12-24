// The Windows target: the libvirt session VM tauri-video-win11 (Windows 11,
// QXL video without GL, user networking with host port 2222 to the guest's
// OpenSSH). The app is the CI-built Windows runtime, drawing through ANGLE
// and SwiftShader DLLs copied beside it, started in the logged-in console
// session by a scheduled task (a program started over ssh lands in session
// 0, which has no desktop). Input and screenshots go through QEMU (virsh
// send-key, QMP input-send-event, virsh screenshot) and need nothing of the
// guest. Nothing is installed in the guest: files go to the user's
// %TEMP%\smp-lab only, and the task is deleted on stop.
//
// Never: virsh destroy, snapshots, changes to the domain's disks.
import path from 'node:path';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import {
  EXIT,
  exec as execTool,
  fail,
  integer,
  integers,
  must as mustRun,
  number,
  options,
  run as runSync,
  sleep,
  tail,
} from '../lib/cli.mjs';
import * as lib from '../lib/desktop.mjs';
import { toolEnv } from '../lib/env.mjs';
import { pngSize } from '../lib/png.mjs';

// virsh, ssh, gh and curl get the tools' environment, none of the device file.
const BASE = toolEnv(process.env);
const exec = (command, args, opts) =>
  execTool(command, args, { env: BASE, ...opts });
const must = (command, args, opts) =>
  mustRun(command, args, { env: BASE, ...opts });
const usage = (message) => fail(message, EXIT.usage);
const DOMAIN = process.env.LAB_WINVM_DOMAIN ?? 'tauri-video-win11';
const VIRSH = ['-c', 'qemu:///session'];
// The ssh alias in ~/.ssh/config names a user the guest does not have; the
// logged-in account accepts the workstation's key.
const SSH_USER = process.env.LAB_WINVM_USER ?? 'codex';
const SSH_HOST = process.env.LAB_WINVM_HOST ?? 'winvm';
const SSH = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-l', SSH_USER];
const GUEST_DIR = 'AppData/Local/Temp/smp-lab';
const TASK = 'smp-lab-run';
const ANGLE_FILES = [
  'libEGL.dll',
  'libGLESv2.dll',
  'vk_swiftshader.dll',
  'vk_swiftshader_icd.json',
  'vulkan-1.dll',
];
const virsh = (...args) => exec('virsh', [...VIRSH, ...args]);
const state = async () => (await virsh('domstate', DOMAIN)).stdout.trim();
/** A command in the guest's cmd.exe, over ssh. */
const guest = (command, options = {}) =>
  exec('ssh', [...SSH, SSH_HOST, command], { timeout: 60_000, ...options });
const mustGuest = async (command) => {
  const result = await guest(command);
  if (result.code !== 0) {
    throw fail(
      `guest: ${command.slice(0, 60)} failed: ${tail(result.stderr || result.stdout, 6)}`,
    );
  }
  return result.stdout;
};
/** A PowerShell script in the guest, given on standard input. */
const powershell = (script, timeout = 60_000) =>
  exec(
    'ssh',
    [...SSH, SSH_HOST, 'powershell -NoProfile -NonInteractive -Command -'],
    { timeout, input: script },
  );

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

async function requireRunning() {
  if ((await state()) !== 'running') {
    throw fail(`${DOMAIN} is not running: run "lab windows up" first`);
  }
}

/** The guest's screen in pixels, from a screenshot. */
async function screen(ctx) {
  const file = path.join(ctx.scratch, 'screen.png');
  await must('virsh', [...VIRSH, 'screenshot', DOMAIN, file]);
  return pngOrConvert(file);
}

/** virsh writes the format QEMU gives it; the lab's shots are PNG. */
async function pngOrConvert(file) {
  try {
    return pngSize(readFileSync(file));
  } catch {
    await must('magick', [file, `png:${file}`]);
    return pngSize(readFileSync(file));
  }
}

/** QMP input events through libvirt: absolute pointer, buttons, wheel. */
async function qmp(events) {
  await must('virsh', [
    ...VIRSH,
    'qemu-monitor-command',
    DOMAIN,
    JSON.stringify({
      execute: 'input-send-event',
      arguments: { events },
    }),
  ]);
}

/** Absolute position events for guest pixel (x, y) on a `size` screen. */
function moveTo(size, x, y) {
  const axis = (value, extent) =>
    Math.round((value * 32767) / Math.max(1, extent - 1));
  return [
    { type: 'abs', data: { axis: 'x', value: axis(x, size.width) } },
    { type: 'abs', data: { axis: 'y', value: axis(y, size.height) } },
  ];
}
const button = (name, down) => ({
  type: 'btn',
  data: { down, button: name },
});

async function sendKeys(chords) {
  for (const keys of chords) {
    await must('virsh', [
      ...VIRSH,
      'send-key',
      DOMAIN,
      '--codeset',
      'linux',
      '--holdtime',
      '40',
      ...keys,
    ]);
  }
}

async function appProcess() {
  const list = await guest(
    'tasklist /fi "imagename eq solid-desktop.exe" /fo csv /nh',
  );
  const line = list.stdout
    .split('\n')
    .find((l) => l.startsWith('"solid-desktop.exe"'));
  if (!line) return undefined;
  const fields = line.split('","').map((f) => f.replaceAll('"', ''));
  return { pid: Number(fields[1]), session: fields[2] };
}

async function up() {
  const started = Date.now();
  const before = await state();
  if (before === 'shut off') {
    await must('virsh', [...VIRSH, 'start', DOMAIN]);
  } else if (before !== 'running') {
    throw fail(`${DOMAIN} is "${before}": not starting it from that state`);
  }
  // Deadlines in real time: one ssh attempt can take its whole timeout.
  let ssh;
  for (const until = Date.now() + 240_000; Date.now() < until; ) {
    ssh = await guest('echo ok', { timeout: 10_000 });
    if (ssh.code === 0 && ssh.stdout.includes('ok')) break;
    await sleep(3000);
  }
  if (ssh.code !== 0) throw fail('ssh did not answer within 4 minutes');
  let session;
  for (const until = Date.now() + 120_000; Date.now() < until; ) {
    const query = await guest('query user');
    session = query.stdout
      .split('\n')
      .find((l) => /console\s+\d+\s+Active/.test(l));
    if (session) break;
    await sleep(3000);
  }
  if (!session)
    throw fail('nobody is logged in at the console: GUI apps cannot start');
  return {
    state: 'running',
    started: before === 'shut off',
    readySeconds: Number(((Date.now() - started) / 1000).toFixed(1)),
    console: 'active',
  };
}

async function down() {
  const before = await state();
  if (before === 'shut off') return { state: before, wasRunning: false };
  await guest(
    `taskkill /im solid-desktop.exe /f & schtasks /delete /tn ${TASK} /f`,
  );
  await must('virsh', [...VIRSH, 'shutdown', DOMAIN]);
  for (let waited = 0; waited < 180_000; waited += 2000) {
    if ((await state()) === 'shut off') {
      return { state: 'shut off', wasRunning: true };
    }
    await sleep(2000);
  }
  throw fail(
    `${DOMAIN} did not shut down within 3 minutes (ACPI); it was not forced`,
  );
}

async function status(ctx) {
  const domain = await state();
  const result = { domain: DOMAIN, state: domain };
  if (domain !== 'running') return result;
  result.ssh = (await guest('echo ok', { timeout: 10_000 })).code === 0;
  if (result.ssh) {
    const app = await appProcess();
    result.app = app ? { running: true, ...app } : { running: false };
  }
  result.installed = readJson(path.join(ctx.scratch, 'build.json'));
  return result;
}

/** The newest successful desktop-runtime run on main, or the one named. */
async function runtimeRun(given) {
  if (given) return given;
  const list = await must('gh', [
    'run',
    'list',
    '-R',
    'solid-multiplatform/platform',
    '--workflow',
    'desktop-runtime.yml',
    '--branch',
    'main',
    '--status',
    'success',
    '--limit',
    '1',
    '--json',
    'databaseId',
  ]);
  const id = JSON.parse(list)[0]?.databaseId;
  if (!id) throw fail('no successful desktop-runtime run on main');
  return String(id);
}

/** The pinned Playwright Chromium revision: its ANGLE is what CI uses. */
function chromiumRevision(repoRoot) {
  const store = path.join(repoRoot, 'node_modules/.pnpm');
  const core = readdirSync(store).find((d) => d.startsWith('playwright-core@'));
  if (!core) throw fail('playwright-core is not installed in this checkout');
  const browsers = readJson(
    path.join(store, core, 'node_modules/playwright-core/browsers.json'),
  );
  return browsers.browsers.find((b) => b.name === 'chromium-headless-shell')
    .revision;
}

async function build(ctx, argv) {
  const { opts: o, rest } = options(argv, {
    run: 'string',
    entry: 'string',
    assets: 'list',
  });
  const appDir = rest[0] && path.resolve(rest[0]);
  if (!appDir) throw usage('build <appDir> [--run <CI run id>]');
  const run = await runtimeRun(o.run);
  const runtimeDir = path.join(ctx.scratch, 'runtime', run);
  const runtime = path.join(runtimeDir, 'solid-desktop.exe');
  if (!existsSync(runtime)) {
    ctx.log(`downloading solid-desktop-win32-x64 from run ${run}`);
    mkdirSync(runtimeDir, { recursive: true });
    await must(
      'gh',
      [
        'run',
        'download',
        run,
        '-R',
        'solid-multiplatform/platform',
        '-n',
        'solid-desktop-win32-x64',
        '-D',
        runtimeDir,
      ],
      { timeout: 600_000 },
    );
    await must('tar', [
      '-xzf',
      path.join(runtimeDir, 'solid-desktop-win32-x64.tar.gz'),
      '-C',
      runtimeDir,
    ]);
  }
  const revision = chromiumRevision(ctx.repoRoot);
  const angle = path.join(ctx.scratch, 'angle', String(revision));
  if (!ANGLE_FILES.every((file) => existsSync(path.join(angle, file)))) {
    ctx.log(`downloading ANGLE and SwiftShader (Chromium ${revision})`);
    mkdirSync(angle, { recursive: true });
    const zip = path.join(angle, 'headless-shell.zip');
    await must(
      'curl',
      [
        '-sSfL',
        '-o',
        zip,
        `https://cdn.playwright.dev/dbazure/download/playwright/builds/chromium/${revision}/chromium-headless-shell-win64.zip`,
      ],
      { timeout: 600_000 },
    );
    await must('unzip', [
      '-q',
      '-o',
      '-j',
      zip,
      ...ANGLE_FILES.map((file) => `chrome-win/${file}`),
      '-d',
      angle,
    ]);
  }
  const app = await lib.bundleApp({
    repoRoot: ctx.repoRoot,
    appDir,
    out: path.join(ctx.scratch, 'app'),
    entry: o.entry,
    assets: o.assets,
    env: BASE,
  });
  const built = { run, runtime, angle, ...app, appDir };
  writeFileSync(
    path.join(ctx.scratch, 'build.json'),
    JSON.stringify(built, null, 2),
  );
  return built;
}

// What the scheduled task runs: ANGLE beside the runtime, SwiftShader as
// its Vulkan driver (the VM has no GPU), output to run.log.
const RUN_CMD = [
  '@echo off',
  'cd /d "%~dp0"',
  'set SDL_OPENGL_ES_DRIVER=1',
  'set SDL_EGL_LIBRARY=%~dp0libEGL.dll',
  'set ANGLE_DEFAULT_PLATFORM=swiftshader',
  'set VK_DRIVER_FILES=%~dp0vk_swiftshader_icd.json',
  'set PATH=%~dp0;%PATH%',
  'solid-desktop.exe %* > run.log 2>&1',
  'echo exit=%ERRORLEVEL% >> run.log',
  '',
].join('\r\n');

async function install(ctx) {
  await requireRunning();
  const built = readJson(path.join(ctx.scratch, 'build.json'));
  if (!built)
    throw fail('nothing built: run "lab windows build <appDir>" first');
  const runCmd = path.join(ctx.scratch, 'run.cmd');
  writeFileSync(runCmd, RUN_CMD);
  await guest(`taskkill /im solid-desktop.exe /f`);
  await mustGuest(
    `if exist "%TEMP%\\smp-lab" rmdir /s /q "%TEMP%\\smp-lab" & mkdir "%TEMP%\\smp-lab"`,
  );
  const files = [
    built.runtime,
    runCmd,
    ...ANGLE_FILES.map((file) => path.join(built.angle, file)),
  ];
  await must(
    'scp',
    [
      ...SSH.slice(0, 4),
      '-q',
      '-r',
      ...files,
      path.dirname(built.script),
      `${SSH_USER}@${SSH_HOST}:${GUEST_DIR}/`,
    ],
    { timeout: 300_000 },
  );
  return {
    guestDir: '%TEMP%\\smp-lab',
    runtime: path.basename(built.runtime),
    app: `${path.basename(path.dirname(built.script))}\\${path.basename(built.script)}`,
    run: built.run,
  };
}

async function launch(ctx, argv) {
  const { opts: o, rest } = options(argv, { arg: 'list' });
  if (rest.length) throw usage('launch [--arg value]...');
  o.arg ??= [];
  await requireRunning();
  const built = readJson(path.join(ctx.scratch, 'build.json'));
  if (!built)
    throw fail('nothing built: run "lab windows build" and "install" first');
  const script = `${path.basename(path.dirname(built.script))}\\${path.basename(built.script)}`;
  const args = [script, ...o.arg].map((a) => a.replaceAll('"', '')).join(' ');
  await guest('taskkill /im solid-desktop.exe /f');
  // A one-time task is the way into the console session. Its trigger is
  // midnight today, already past, so it never fires by itself (a future
  // time would start a second instance when it came); it runs once by
  // schtasks /run and is deleted as soon as the app is up.
  await mustGuest(
    `schtasks /create /tn ${TASK} /sc once /st 00:00 /it /f /tr "\\"%TEMP%\\smp-lab\\run.cmd\\" ${args}" && schtasks /run /tn ${TASK}`,
  );
  let app;
  for (let waited = 0; waited < 20_000 && !app; waited += 500) {
    await sleep(500);
    app = await appProcess();
  }
  await guest(`schtasks /delete /tn ${TASK} /f`);
  if (!app) {
    const log = await guest('type "%TEMP%\\smp-lab\\run.log"');
    throw fail(`the app did not start: ${tail(log.stdout)}`);
  }
  return { ...app, script };
}

async function stop() {
  await requireRunning();
  const killed = await guest('taskkill /im solid-desktop.exe /f');
  await guest(`schtasks /delete /tn ${TASK} /f`);
  return { stopped: killed.code === 0 };
}

async function shot(ctx, argv) {
  const { rest } = options(argv, {});
  await requireRunning();
  const out = path.resolve(
    rest[0] ?? path.join(ctx.scratch, `shot-${Date.now()}.png`),
  );
  mkdirSync(path.dirname(out), { recursive: true });
  await must('virsh', [...VIRSH, 'screenshot', DOMAIN, out]);
  return { path: out, ...(await pngOrConvert(out)), window: 'screen' };
}

async function key(ctx, argv) {
  const { rest } = options(argv, {});
  if (rest.length === 0) throw usage('key <name...>');
  const chords = rest.map(lib.qemuChord);
  await requireRunning();
  await sendKeys(chords);
  return { keys: chords.map((c) => c.join('+')) };
}

async function text(ctx, argv) {
  const string = options(argv, {}).rest.join(' ');
  if (!string) throw usage('text <string> (text -- --dashes types dashes)');
  const chords = [...string].map(lib.qemuKeysFor);
  await requireRunning();
  await sendKeys(chords);
  return { typed: string.length };
}

async function tap(ctx, argv) {
  const [x, y] = integers(options(argv, {}).rest, ['x', 'y']);
  await requireRunning();
  const size = await screen(ctx);
  await qmp([...moveTo(size, x, y), button('left', true)]);
  await sleep(60);
  await qmp([button('left', false)]);
  return { x, y, screen: size };
}

async function swipe(ctx, argv) {
  const [x1, y1, x2, y2, ms] = integers(
    options(argv, {}).rest,
    ['x1', 'y1', 'x2', 'y2', 'ms'],
    { ms: '300' },
  );
  await requireRunning();
  const size = await screen(ctx);
  // One virsh call takes about 20 ms: a move every 33 ms, each due at its
  // time from the press, keeps the drag close to `ms` long.
  const steps = Math.max(2, Math.round(ms / 33));
  await qmp([...moveTo(size, x1, y1), button('left', true)]);
  const pressed = Date.now();
  for (let step = 1; step <= steps; step++) {
    await sleep(Math.max(0, pressed + (ms * step) / steps - Date.now()));
    const x = Math.round(x1 + ((x2 - x1) * step) / steps);
    const y = Math.round(y1 + ((y2 - y1) * step) / steps);
    await qmp(moveTo(size, x, y));
  }
  await qmp([button('left', false)]);
  return { from: [x1, y1], to: [x2, y2], ms, tookMs: Date.now() - pressed };
}

async function wheel(ctx, argv) {
  const [x, y, dy] = integers(options(argv, {}).rest, ['x', 'y', 'dy']);
  await requireRunning();
  const size = await screen(ctx);
  await qmp(moveTo(size, x, y));
  const name = dy > 0 ? 'wheel-down' : 'wheel-up';
  for (let i = 0; i < Math.abs(dy); i++) {
    await qmp([button(name, true)]);
    await qmp([button(name, false)]);
    await sleep(40);
  }
  return { x, y, dy };
}

async function logs(ctx, argv) {
  const { opts: o } = options(argv, { tail: 'string' });
  const count = integer(o.tail ?? '200', '--tail');
  await requireRunning();
  const log = await guest('type "%TEMP%\\smp-lab\\run.log"');
  if (log.code !== 0) throw fail('no app has been launched');
  const lines = ctx.redact(log.stdout).split(/\r?\n/).filter(Boolean);
  return { lines: lines.slice(-count), total: lines.length };
}

const PROCESS_PS = `$p = Get-Process solid-desktop -ErrorAction SilentlyContinue | Select-Object -First 1
if ($p) { @{ ws = $p.WorkingSet64; private = $p.PrivateMemorySize64; cpuMs = $p.TotalProcessorTime.TotalMilliseconds; threads = $p.Threads.Count } | ConvertTo-Json -Compress }`;

async function processInfo() {
  const result = await powershell(PROCESS_PS);
  const line = result.stdout.split('\n').find((l) => l.startsWith('{'));
  if (!line) throw fail('no app is running: run "lab windows launch" first');
  return JSON.parse(line);
}

async function mem() {
  await requireRunning();
  const info = await processInfo();
  return {
    totalBytes: info.ws,
    raw: {
      workingSet: info.ws,
      privateBytes: info.private,
      threads: info.threads,
    },
  };
}

// Measured in the guest, so that ssh is not in the window: the process's
// CPU time and every thread's context switches (the raw value of the
// ContextSwitchesPersec counter is a running count) before and after.
const idlePs = (
  ms,
) => `$p = Get-Process solid-desktop -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $p) { exit 3 }
function Switches { $o = @{}; foreach ($t in Get-CimInstance Win32_PerfRawData_PerfProc_Thread -Filter "IDProcess=$($p.Id)") { $o["$($t.IDThread)"] = [int64]$t.ContextSwitchesPersec }; $o }
$cpu = $p.TotalProcessorTime.TotalMilliseconds
$before = Switches
$watch = [Diagnostics.Stopwatch]::StartNew()
Start-Sleep -Milliseconds ${ms}
$after = Switches
$elapsed = $watch.ElapsedMilliseconds
$p.Refresh()
$woken = @{}
foreach ($k in $after.Keys) { $n = $after[$k] - $(if ($before.ContainsKey($k)) { $before[$k] } else { 0 }); if ($n -gt 0) { $woken[$k] = $n } }
@{ ms = $elapsed; cpuMs = $p.TotalProcessorTime.TotalMilliseconds - $cpu; threads = $woken } | ConvertTo-Json -Compress`;

async function idle(ctx, argv) {
  const { opts: o } = options(argv, { seconds: 'string', settle: 'string' });
  const seconds = number(o.seconds ?? 5, '--seconds', 0.001);
  const settleSeconds = number(o.settle ?? 2, '--settle', 0);
  await requireRunning();
  // No frame counter here to poll for a settled scene: a fixed wait.
  await sleep(settleSeconds * 1000);
  const measured = await powershell(
    idlePs(Math.round(seconds * 1000)),
    (seconds + 60) * 1000,
  );
  const line = measured.stdout.split('\n').find((l) => l.startsWith('{'));
  if (!line) throw fail('no app is running: run "lab windows launch" first');
  const window = JSON.parse(line);
  const result = {
    seconds: Number((window.ms / 1000).toFixed(2)),
    ...lib.windowsIdleVerdict(window),
    source:
      'in the guest: process CPU time and per-thread context switches (Win32_PerfRawData_PerfProc_Thread); no frame counter',
  };
  if (!result.pass) {
    throw fail(
      `not idle: ${result.cpuMs} ms of CPU and ${result.wakeups} thread wakeups in ${result.seconds} s`,
      EXIT.failed,
      result,
    );
  }
  return result;
}

const verb = (summary, usage, run) => ({ summary, usage, run });

/** What `lab doctor` checks: libvirt and the domain, ssh, gh, downloads. */
function doctor(probe) {
  const domain = runSync(
    'virsh',
    [...VIRSH, 'dominfo', DOMAIN],
    { timeout: 10_000 },
    BASE,
  );
  return [
    probe.tool('virsh', 'every verb'),
    {
      name: 'domain',
      status: domain.code === 0 ? 'ok' : 'missing',
      detail:
        domain.code === 0
          ? `${DOMAIN} (qemu:///session)`
          : `${DOMAIN} is not defined in qemu:///session (LAB_WINVM_DOMAIN)`,
    },
    probe.tool('ssh', 'up and the guest verbs'),
    probe.tool('scp', 'install'),
    probe.tool('gh', 'build downloads the CI runtime'),
    probe.tool('curl', 'build downloads ANGLE'),
    probe.tool('unzip', 'build'),
    probe.tool('tar', 'build'),
    probe.tool('magick', 'shot converts what virsh writes', 'warn'),
  ];
}

export default {
  name: 'windows',
  device: 'windows-vm',
  doctor,
  summary: `Windows 11 VM (${DOMAIN}): CI runtime with ANGLE + SwiftShader in the console session`,
  verbs: {
    up: verb('start the VM and wait for ssh and the console session', 'up', up),
    down: verb(
      'stop the app and shut the VM down (ACPI, never forced)',
      'down',
      down,
    ),
    status: verb('VM state, ssh, app', 'status', status),
    build: verb(
      "fetch the CI Windows runtime and Chromium's ANGLE, bundle the app",
      'build <appDir> [--run <CI run id>] [--entry file] [--assets path]...',
      build,
    ),
    install: verb(
      'copy runtime, ANGLE and app into the guest %TEMP%\\smp-lab',
      'install',
      install,
    ),
    launch: verb(
      'start the app in the console session (scheduled task)',
      'launch [--arg value]...',
      launch,
    ),
    stop: verb('end the app and delete the task', 'stop', stop),
    key: verb(
      'press keys through QEMU (up down ... win+r, ctrl+a)',
      'key <name...>',
      key,
    ),
    text: verb('type through QEMU (US layout)', 'text <string>', text),
    tap: verb('click at guest screen pixels (QMP tablet)', 'tap <x> <y>', tap),
    swipe: verb(
      'drag at guest screen pixels',
      'swipe <x1> <y1> <x2> <y2> [ms]',
      swipe,
    ),
    wheel: verb(
      'turn the wheel: dy clicks down (negative up)',
      'wheel <x> <y> <dy>',
      wheel,
    ),
    shot: verb(
      'PNG of the guest screen (virsh screenshot)',
      'shot [out.png]',
      shot,
    ),
    logs: verb("the app's output", 'logs [--tail N]', logs),
    mem: verb('working set and private bytes of the app', 'mem', mem),
    idle: verb(
      'CPU time and thread wakeups of the settled app over N seconds',
      'idle --seconds N [--settle S]',
      idle,
    ),
  },
};
