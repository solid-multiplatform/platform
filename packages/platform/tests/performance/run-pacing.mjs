// Measures Roku frame pacing on a physical device through the existing
// developer installer and console (no `rk dev`/`rk sideload`): builds
// tests/roku-device/pacing-app.tsx, installs it, relaunches it with launch
// parameters for one fixed workload, records a Perfetto trace while it runs,
// and analyses the render-thread slices in the measured window.
//
//   node tests/performance/run-pacing.mjs --case steady --seconds 60 \
//     --out /path/to/roku-pacing/steady [--max-dropped 0] [--min-fps 59]
//   node tests/performance/run-pacing.mjs --case idle --out /path/to/idle
//
// The case is `steady`, `animation`, `block` or `idle`; `--seconds` defaults to
// 60 (20 for `idle`). Results go to <out>-pacing.json (raw markers + the
// analyses) and <out>-pacing.txt (the readable report). Without --out, only
// the report is printed. The app that was on screen before is restored
// afterwards, also on failure. Never prints the device address, serial or
// credentials.
//
// THE REAL SOURCE IS PERFETTO (default). The firmware records `render` and
// `swapBuffers` slices on `RenderThr:Main`. The gate is presented frames: a
// swap-to-swap interval over 1.5 refresh periods drops frames
// (`--max-dropped N`), and the frame rate (`--min-fps F`); render+swap is
// reported for information. The `idle` case always gates on the slices in its
// window (about none) and on the renderer's `idle` events (none). While
// tracing, the app runs no probe of its own. `--proxy` disables tracing and
// measures only the JavaScript-thread proxy, for comparison. If the endpoint
// refuses or no trace processor is found, the runner says so and falls back.
import { execFileSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  activeApp,
  deviceInfo,
  keypress,
  launch,
  readConsole,
  rokuDevice,
  sideload,
} from '../../cli/roku-device.mjs';
import { analyzePacing, formatPacingReport } from './analyze-roku-pacing.mjs';
import {
  analyzePerfetto,
  findTraceProcessor,
  formatPerfettoReport,
  pacingGate,
} from './analyze-roku-perfetto.mjs';
import {
  CASES,
  DEFAULT_SECONDS,
  IDLE_SECONDS,
} from '../roku-device/pacing-cases.mjs';

/**
 * The measured window is the app's START wall time plus its seconds, less this
 * at each end: the START and SUMMARY lines are the app's own work.
 */
const WINDOW_MARGIN_MS = 100;

const project = fileURLToPath(new URL('../../examples/roku/', import.meta.url));
const out = path.join(project, 'dist-pacing');
const zip = path.join(out, 'pacing.zip');
const args = process.argv.slice(2);
const flag = (name) => {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args[at + 1];
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const requested = flag('--case') ?? 'steady';
if (!CASES.includes(requested)) {
  console.error(`--case must be one of ${CASES.join(', ')}; got ${requested}`);
  process.exit(2);
}
const defaultSeconds = requested === 'idle' ? IDLE_SECONDS : DEFAULT_SECONDS;
const seconds = Math.max(
  1,
  Number(flag('--seconds') ?? defaultSeconds) || defaultSeconds,
);
const target = flag('--out');
if (args.includes('--max-over-budget')) {
  console.error(
    '--max-over-budget is gone: render+swap is padded to the vsync. Gate on --max-dropped N and --min-fps F.',
  );
  process.exit(2);
}
const maxDropped =
  flag('--max-dropped') === undefined
    ? undefined
    : Number(flag('--max-dropped'));
const minFps =
  flag('--min-fps') === undefined ? undefined : Number(flag('--min-fps'));
const keep = args.includes('--keep');
const channel = flag('--channel') ?? 'dev';
const proxyOnly = args.includes('--proxy');

const device = rokuDevice();
const info = await deviceInfo(device);
if (!info.developerEnabled)
  throw new Error('Developer mode is off on this Roku.');
console.log(
  `Roku ${info.model}, OS ${info.softwareVersion}, ${info.uiResolution}`,
);
console.log(
  proxyOnly
    ? `Workload ${requested} for ${seconds}s (JavaScript-thread proxy only)`
    : `Workload ${requested} for ${seconds}s (Perfetto render+swap; proxy alongside)`,
);

// ---- build and install ------------------------------------------------------

rmSync(out, { recursive: true, force: true });
execFileSync(
  path.join(project, 'node_modules/.bin/rk'),
  [
    'build',
    '--local',
    '--no-drop-console',
    '--no-source-map',
    '--out-dir',
    out,
    '--config',
    'pacing.roku-config.ts',
  ],
  { cwd: project, stdio: ['ignore', 'ignore', 'inherit'] },
);
if (!existsSync(path.join(out, 'pkg-dir/manifest')))
  throw new Error('The Roku build produced no package directory.');
execFileSync(
  'python3',
  [
    '-c',
    'import sys,zipfile,pathlib\n' +
      'root=pathlib.Path(sys.argv[1])\n' +
      'with zipfile.ZipFile(sys.argv[2],"w",zipfile.ZIP_DEFLATED) as z:\n' +
      '    [z.write(f,f.relative_to(root)) for f in sorted(root.rglob("*")) if f.is_file()]',
    path.join(out, 'pkg-dir'),
    zip,
  ],
  { stdio: 'inherit' },
);

// ---- Perfetto: enable, capture, and find the trace processor ----------------

async function enablePerfetto() {
  try {
    const response = await fetch(
      `http://${device.ip}:8060/perfetto/enable/${encodeURIComponent(channel)}`,
      { method: 'POST', signal: AbortSignal.timeout(10_000) },
    );
    const body = (await response.text())
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 240);
    return { ok: response.ok, status: response.status, body };
  } catch (error) {
    return { ok: false, status: 0, body: String(error.message ?? error) };
  }
}

/** Stream the device's trace WebSocket to a file until `stop()`. */
async function captureTrace(file) {
  mkdirSync(path.dirname(file), { recursive: true });
  const fd = openSync(file, 'w');
  let bytes = 0;
  const socket = new WebSocket(`ws://${device.ip}:8060/perfetto-session`);
  socket.binaryType = 'arraybuffer';
  let opened = false;
  socket.onmessage = (event) => {
    const data =
      event.data instanceof ArrayBuffer
        ? Buffer.from(event.data)
        : Buffer.from(String(event.data));
    writeSync(fd, data);
    bytes += data.length;
  };
  try {
    await new Promise((resolve, reject) => {
      socket.onopen = () => {
        opened = true;
        resolve();
      };
      socket.onerror = () => reject(new Error('Perfetto WebSocket error'));
      setTimeout(
        () => reject(new Error('Perfetto WebSocket connect timeout')),
        5000,
      );
    });
  } catch (error) {
    try {
      socket.close();
    } catch {
      // Ignore: the socket never opened.
    }
    closeSync(fd);
    rmSync(file, { force: true });
    throw error;
  }
  return {
    bytes: () => bytes,
    async stop() {
      await new Promise((resolve) => {
        const done = () => resolve();
        socket.onclose = done;
        try {
          socket.close();
        } catch {
          done();
        }
        setTimeout(done, 1500);
      });
      closeSync(fd);
      return { bytes, opened };
    },
  };
}

let processor = null;
let capture = null;
let traceFile = null;
let perfettoStatus = null;
if (!proxyOnly) {
  processor = findTraceProcessor(flag('--processor'));
  if (!processor)
    console.log(
      'Perfetto: no trace_processor_shell found (pass --processor <path>); falling back to the proxy.',
    );
  else console.log(`Perfetto: ${processor.version} at ${processor.path}`);
}

/**
 * Enable tracing once the channel is installed and running, then open the
 * trace stream. Installing over a tracing channel resets it, so this must
 * happen after `sideload` and before the parameterized relaunch.
 */
async function startPerfetto() {
  if (!processor) return;
  perfettoStatus = await enablePerfetto();
  console.log(
    `Perfetto enable ${perfettoStatus.ok ? 'ok' : 'refused'} status=${perfettoStatus.status} body=${perfettoStatus.body}`,
  );
  if (!perfettoStatus.ok) {
    console.log('Perfetto: falling back to the proxy.');
    return;
  }
  traceFile =
    flag('--trace') ??
    path.join(
      os.homedir(),
      '.cache/smp-perfetto/traces',
      `roku-${requested}-${new Date().toISOString().replace(/[:.]/g, '-')}.perfetto-trace`,
    );
  try {
    capture = await captureTrace(traceFile);
    console.log('Perfetto: recording started');
  } catch (error) {
    console.log(
      `Perfetto: capture failed (${error.message}); falling back to the proxy.`,
    );
    traceFile = null;
  }
}

// ---- read the console while the app runs ------------------------------------

const markers = [];
let fresh = false;
const previous = await activeApp(device);
const reading = readConsole(
  device,
  (line) => {
    // On connecting, the console replays the previous app's lines; discard
    // the first 1.5 s (the same rule the other runners use).
    if (!fresh) return false;
    const at = line.indexOf('PACING ');
    if (at === -1) return false;
    const text = line.slice(at + 'PACING '.length);
    markers.push(text);
    console.log('MARK ' + text);
    return text.startsWith('DONE');
  },
  (seconds + 90) * 1000,
);

let traceBytes = 0;
try {
  await sleep(1500);
  fresh = true;
  await sideload(device, zip);
  // The installer launches once without parameters; give that launch time to
  // reach the app, then enable tracing and open the stream.
  for (let i = 0; i < 40; i++) {
    if (markers.some((text) => text.startsWith('NO_PARAMS'))) break;
    await sleep(250);
  }
  // Leave the channel so the tracing configuration is read by a fresh
  // process when it launches below. Enabling with the app already running
  // records nothing.
  await keypress(device, 'Home').catch(() => {});
  await sleep(1000);
  if (!proxyOnly) await startPerfetto();
  // Relaunch with the case; the trace is recording from here, and the app
  // runs no probe of its own while it is.
  await launch(device, 'dev', {
    contentId: 'pacing',
    case: requested,
    seconds: String(seconds),
    trace: capture ? '1' : '0',
  });
  await reading.done;
} finally {
  reading.stop();
  if (capture) {
    const stopped = await capture.stop().catch(() => ({ bytes: 0 }));
    traceBytes = stopped.bytes;
    capture = null;
    if (traceBytes === 0) traceFile = null;
  }
  // The home screen's id is not stable ("Roku", then a number on the same
  // TV), so relaunch the recorded id and fall back to Home if the dev channel
  // is still in front. Any other id is an installed channel.
  if (!keep && previous && previous !== 'dev') {
    await launch(device, previous).catch(() => {});
    await sleep(1500);
    const now = await activeApp(device).catch(() => undefined);
    if (now === 'dev') await keypress(device, 'Home').catch(() => {});
  }
}

// ---- parse the markers ------------------------------------------------------

const frames = [];
const idle = [];
const blocks = [];
const events = [];
const samples = [];
let start = null;
let rawSummary = null;

for (const text of markers) {
  const space = text.indexOf(' ');
  const kind = space === -1 ? text : text.slice(0, space);
  const body = space === -1 ? undefined : text.slice(space + 1);
  let value;
  try {
    value = body === undefined ? undefined : JSON.parse(body);
  } catch {
    continue;
  }
  if (kind === 'START') start = value;
  else if (kind === 'SAMPLE') {
    samples.push(value);
    for (const frame of value.frames ?? []) frames.push(frame);
    for (const at of value.idle ?? []) idle.push(at);
  } else if (kind === 'BLOCK') blocks.push(value);
  else if (kind === 'EVENT') events.push(value);
  else if (kind === 'SUMMARY') rawSummary = value;
}

// A BUILD of the app may report its deliberate blocks only in the summary.
// Prefer the dedicated markers but never lose the block span.
if (blocks.length === 0 && Array.isArray(rawSummary?.blocks))
  blocks.push(...rawSummary.blocks);

if (!start) {
  console.error(
    'The app never reported a START marker (did it launch with parameters?).',
  );
  process.exit(2);
}
// The app runs its probe only without a trace, and never in the idle case.
const probed = start.probe !== false;
if (probed && samples.length === 0) {
  console.error('The app reported no SAMPLE markers.');
  process.exit(2);
}

const analysis = probed
  ? analyzePacing({
      case: requested,
      frames,
      idle,
      blocks,
      durationMs: rawSummary?.durationMs,
    })
  : null;
const proxyReport = analysis
  ? formatPacingReport(analysis)
  : 'Proxy: not measured (the app runs no probe while tracing or in the idle case).';

// ---- analyse the real trace -------------------------------------------------

let perfetto = null;
if (traceFile && processor) {
  try {
    perfetto = analyzePerfetto({
      processor: processor.path,
      trace: traceFile,
      caseName: requested,
      window: Number.isFinite(start.wall)
        ? {
            fromWallMs: start.wall + WINDOW_MARGIN_MS,
            toWallMs: start.wall + seconds * 1000 - WINDOW_MARGIN_MS,
          }
        : undefined,
      idle: requested === 'idle',
    });
    perfetto.traceFile = traceFile;
    perfetto.traceBytes = traceBytes;
  } catch (error) {
    console.error('Perfetto analysis failed: ' + error.message);
    perfetto = null;
  }
}

const perfettoReport = perfetto ? formatPerfettoReport(perfetto) : null;
const report = [
  perfettoReport ?? 'Perfetto: not recorded (proxy only).',
  proxyReport,
].join('\n\n');

if (target) {
  const base = path.resolve(target).replace(/\.(txt|json)$/i, '');
  mkdirSync(path.dirname(base), { recursive: true });
  writeFileSync(
    base + '-pacing.json',
    JSON.stringify(
      {
        case: requested,
        seconds,
        start,
        rawSummary,
        frames,
        idle,
        blocks,
        events,
        samples,
        analysis,
        perfetto,
        perfettoStatus,
        traceFile,
        traceBytes,
      },
      null,
      2,
    ) + '\n',
  );
  writeFileSync(base + '-pacing.txt', report + '\n');
  if (perfetto)
    writeFileSync(
      base + '-perfetto.json',
      JSON.stringify(perfetto, null, 2) + '\n',
    );
  console.log('Results: ' + base + '-pacing.json');
  if (traceFile) console.log('Trace: ' + traceFile);
}

console.log(report);
console.log(JSON.stringify({ perfetto, proxy: analysis }));

const failures = [];
if (perfetto) {
  const gate = pacingGate(perfetto.swaps, { maxDropped, minFps });
  for (const failure of gate.failures) failures.push('Perfetto: ' + failure);
  if (perfetto.idleWindow && !perfetto.idleWindow.pass)
    failures.push(
      'Perfetto idle window: ' +
        (perfetto.idleWindow.skipped ??
          `${perfetto.idleWindow.over.join(', ')} over ${perfetto.idleWindow.limitPerSlice}`),
    );
} else if (analysis && maxDropped !== undefined) {
  if (!(analysis.missedFramesEstimate <= maxDropped))
    failures.push(
      `JS-thread proxy: ${analysis.missedFramesEstimate} missed frames, limit ${maxDropped}`,
    );
}
if (requested === 'idle' && !(rawSummary?.idle === 0))
  failures.push(
    `the renderer emitted ${rawSummary?.idle ?? 'an unknown number of'} idle events in a still window`,
  );
if (failures.length > 0) {
  for (const failure of failures)
    console.error('Gate failed (' + failure + ').');
  process.exit(1);
}
