// The pacing, idle and stats gate. Bundles app.tsx and runs it in the
// desktop runtime:
//
// 1. `gate`: the app judges its own animation (median interval within
//    0.5 ms of the display's period, at least 175 frames in 3 s), the
//    window out of sight (no frames, no presents, at most one wakeup; the
//    frames back within two periods), a display change and the settled
//    scene (no frames, no presents, at most one wakeup in 2 s).
// 2. With SOLID_DESKTOP_STATS=1, SIGUSR1 during the animation prints one
//    SOLID_STATS line whose median interval is within 1 ms of the period,
//    and the exit prints one more. The lab reads that line.
// 3. Without the variable no `solid-stats` thread exists and no line is
//    printed.
//
//   xvfb-run -a node tests/perf/run.mjs [out-dir]
//
// Linux: it reads /proc and sends signals. Needs a display for the window;
// tests/run.sh gives it a virtual one. SOLID_DESKTOP_RUNTIME names another
// runtime than this checkout's build.
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { bundle, defaultRuntime } from '../../cli/bundle.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const runtime = process.env.SOLID_DESKTOP_RUNTIME ?? defaultRuntime;
const keep = process.argv[2] !== undefined;
const out = keep
  ? path.resolve(process.argv[2])
  : mkdtempSync(path.join(tmpdir(), 'solid-desktop-perf-'));
mkdirSync(out, { recursive: true });

// Not the user's session: SDL and the host ask the buses for services.
const NO_BUS = {
  DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nonexistent/solid-desktop-test',
  DBUS_SYSTEM_BUS_ADDRESS: 'unix:path=/nonexistent/solid-desktop-test',
};

/** The names of the process's threads. */
const threads = (pid) =>
  readdirSync(`/proc/${pid}/task`).map((task) => {
    try {
      return readFileSync(`/proc/${pid}/task/${task}/comm`, 'utf8').trim();
    } catch {
      return '';
    }
  });

/**
 * Runs the app; `onLine(line, child)` hears each line of its output as it
 * comes. Resolves with everything it printed and how it ended.
 */
function run(args, { env = {}, onLine = () => {}, timeout = 60000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(runtime, [script, ...args], {
      env: { ...process.env, ...NO_BUS, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let pending = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      stdout += chunk;
      pending += chunk;
      for (let end; (end = pending.indexOf('\n')) !== -1; ) {
        const line = pending.slice(0, end);
        pending = pending.slice(end + 1);
        try {
          onLine(line, child);
        } catch (error) {
          stderr += `driver: ${error.stack}\n`;
          child.kill('SIGKILL');
        }
      }
    });
    child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
    child.on('close', (status, signal) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, status, signal });
    });
  });
}

const script = await bundle({
  entry: path.join(here, 'app.tsx'),
  outfile: path.join(out, 'perf.js'),
});
const output = (result) => `${result.stdout}${result.stderr}`;

// 1. The gate the app judges.
const gated = await run(['gate'], { env: { SOLID_DESKTOP_TEST: '1' } });
const line = gated.stdout.split('\n').find((l) => l.startsWith('PERF '));
assert.ok(line, `no result (exit ${gated.status}):\n${output(gated)}`);
const perf = JSON.parse(line.slice(5));
console.log(`perf: ${JSON.stringify(perf)}`);
assert.deepEqual(perf.problems, [], 'the pacing and idle gate found problems');
assert.equal(gated.status, 0, output(gated));

// 2. SOLID_STATS on SIGUSR1 and at exit.
let statsThreads;
const withStats = await run(['stats', '3000'], {
  env: { SOLID_DESKTOP_STATS: '1' },
  onLine(text, child) {
    if (text !== 'ANIMATING') return;
    statsThreads = threads(child.pid).filter((name) => name === 'solid-stats');
    child.kill('SIGUSR1');
  },
});
assert.equal(
  withStats.status,
  0,
  `exit ${withStats.status} ${withStats.signal ?? ''}\n${output(withStats)}`,
);
assert.deepEqual(
  statsThreads,
  ['solid-stats'],
  'the stats thread is not there',
);
const lines = withStats.stdout
  .split('\n')
  .filter((l) => l.startsWith('SOLID_STATS '))
  .map((l) => JSON.parse(l.slice('SOLID_STATS '.length)));
assert.equal(
  lines.length,
  2,
  `expected one line on SIGUSR1 and one at exit:\n${withStats.stdout}`,
);
const [asked, exited] = lines;
for (const key of [
  'ms',
  'wakeups',
  'frames',
  'presents',
  'missed',
  'periodMs',
]) {
  assert.equal(typeof asked[key], 'number', `SOLID_STATS has no ${key}`);
}
assert.ok(asked.frames > 0, `no frames in ${JSON.stringify(asked)}`);
assert.ok(
  Math.abs(asked.intervalMs.p50 - asked.periodMs) <= 1,
  `the median interval is ${asked.intervalMs.p50} ms, the period ${asked.periodMs} ms`,
);
console.log(`perf: SIGUSR1 ${JSON.stringify(asked)}`);
console.log(`perf: at exit ${JSON.stringify(exited)}`);

// 3. Without the variable: no thread, no line.
let plainThreads;
const plain = await run(['stats', '1500'], {
  onLine(text, child) {
    if (text === 'ANIMATING') plainThreads = threads(child.pid);
  },
});
assert.equal(plain.status, 0, output(plain));
assert.ok(plainThreads !== undefined, 'the app never animated');
assert.ok(!plainThreads.includes('solid-stats'), `threads: ${plainThreads}`);
assert.ok(!plain.stdout.includes('SOLID_STATS'), plain.stdout);

const { pacing, away, idle } = perf;
console.log(
  `perf: ${pacing.frames} frames in ${pacing.spanMs} ms, median interval ${pacing.medianMs.toFixed(2)} ms ` +
    `against a period of ${pacing.periodMs.toFixed(2)} ms (vsync ${pacing.vsync}), ${pacing.over1_5} over 1.5 periods`,
);
for (const [name, entry] of Object.entries(away)) {
  console.log(
    `perf: ${name} for ${entry.ms} ms: ${entry.frames} frames, ${entry.presents} presents, ${entry.wakeups} wakeups; back in ${entry.resumedMs} ms`,
  );
}
console.log(
  `perf: idle for ${idle.ms} ms: ${idle.wakeups} wakeups, ${idle.frames} frames, ${idle.presents} presents`,
);
console.log('perf: without SOLID_DESKTOP_STATS no stats thread and no line');
if (!keep) rmSync(out, { recursive: true, force: true });
