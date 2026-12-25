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
// 4. `posters.tsx`, the poster wall: 200 posters (1000 x 1500 JPEGs from a
//    local server) at 200 x 300, scrolled to the end and back while they
//    load. In every run no poster is downloaded twice (the HTTP cache),
//    none fails, the JavaScript thread's CPU time and the process's peak
//    memory stay under their limits, and each texture holds at most the
//    renderer's bucket for the box once the renderer asks for display-size
//    decodes (until then: the source size, which this states). The frame
//    interval's 95th percentile stays within 1.5 periods in one run of up
//    to three: other processes that want the CPU only ever lengthen it, so
//    it is not judged (and the output says so) when none does while the
//    machine's load average is above its number of cores.
//
//   xvfb-run -a node tests/perf/run.mjs [out-dir]
//
// Linux: it reads /proc and sends signals. Needs a display for the window;
// tests/run.sh gives it a virtual one. SOLID_DESKTOP_RUNTIME names another
// runtime than this checkout's build.
import assert from 'node:assert/strict';
import path from 'node:path';
import http from 'node:http';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { spawn } from 'node:child_process';
import { availableParallelism, loadavg, tmpdir } from 'node:os';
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
function run(
  args,
  { env = {}, onLine = () => {}, timeout = 60000, app = script } = {},
) {
  return new Promise((resolve) => {
    const child = spawn(runtime, [app, ...args], {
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
const posterScript = await bundle({
  entry: path.join(here, 'posters.tsx'),
  outfile: path.join(out, 'posters.js'),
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

// 4. The poster wall.
/**
 * The peak resident memory the wall may reach, in MB: the largest measured
 * plus 25 % (Xvfb and Mesa's llvmpipe, whose textures are in this process's
 * memory): 277 MB with display-size decodes, 609 MB with source-size ones.
 */
const PEAK_MB = { box: 350, source: 760 };
/**
 * The CPU time the JavaScript thread may take per frame while the wall
 * scrolls and its posters load, in ms: twice the 1.4 to 1.6 measured.
 */
const SCRIPT_CPU_MS = 3;
// The renderer's bucket for a 200 x 300 box of a 1000 x 1500 source at
// scale 1: 1.25^k at or above the scale (images design 4.6).
const bucket = 1.25 ** Math.ceil(Math.log(200 / 1000) / Math.log(1.25));
const BOX = [Math.round(1000 * bucket), Math.round(1500 * bucket)];
const POSTER = readFileSync(path.join(here, 'fixtures/poster.jpg'));

/** One run of the wall with an empty HTTP cache, and what it measured. */
async function posterWall() {
  const requests = new Map();
  const server = http.createServer((request, response) => {
    const at = new URL(request.url, 'http://x').pathname;
    requests.set(at, (requests.get(at) ?? 0) + 1);
    if (!/^\/poster\/\d+\.jpg$/.test(at)) {
      response.writeHead(404);
      return response.end();
    }
    response.writeHead(200, {
      'content-type': 'image/jpeg',
      'cache-control': 'max-age=600',
    });
    response.end(POSTER);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const cacheHome = path.join(out, 'cache');
  rmSync(cacheHome, { recursive: true, force: true });
  let wall;
  try {
    wall = await run([`http://127.0.0.1:${server.address().port}`], {
      app: posterScript,
      env: { SOLID_DESKTOP_TEST: '1', XDG_CACHE_HOME: cacheHome },
      timeout: 120000,
    });
  } finally {
    server.closeAllConnections();
    server.close();
  }
  const text = wall.stdout.split('\n').find((l) => l.startsWith('POSTERS '));
  assert.ok(text, `no result (exit ${wall.status}):\n${output(wall)}`);
  const posters = JSON.parse(text.slice('POSTERS '.length));
  console.log(`perf: posters ${JSON.stringify(posters)}`);
  assert.equal(wall.status, 0, output(wall));
  assert.equal(posters.failed, 0, 'posters failed to load');
  assert.deepEqual(
    [...requests].filter(([, n]) => n > 1),
    [],
    'posters downloaded more than once',
  );
  const { largest } = posters.uploads;
  if (posters.decodeToSize) {
    assert.ok(
      largest[0] <= BOX[0] && largest[1] <= BOX[1],
      `a poster texture is ${largest.join(' x ')}, more than its bucket of ${BOX.join(' x ')}`,
    );
  } else {
    assert.deepEqual(
      largest,
      [1000, 1500],
      'without display-size decodes the renderer uploads the source size',
    );
  }
  assert.ok(
    posters.scriptCpuMsPerFrame <= SCRIPT_CPU_MS,
    `the JavaScript thread took ${posters.scriptCpuMsPerFrame} ms of CPU time a frame, over ${SCRIPT_CPU_MS} ms`,
  );
  const peakMb = PEAK_MB[posters.decodeToSize ? 'box' : 'source'];
  assert.ok(
    posters.peakMb <= peakMb,
    `the poster wall's peak memory is ${posters.peakMb} MB, over ${peakMb} MB`,
  );
  return { ...posters, requested: requests.size };
}

let posters;
for (let tries = 3; tries > 0; tries--) {
  const wall = await posterWall();
  if (!posters || wall.intervalMs.p95 < posters.intervalMs.p95) posters = wall;
  if (posters.intervalMs.p95 <= posters.periodMs * 1.5) break;
}
const late = posters.intervalMs.p95 > posters.periodMs * 1.5;
if (late) {
  const said = `the 95th percentile frame interval while posters load is ${posters.intervalMs.p95.toFixed(2)} ms at best, the period ${posters.periodMs.toFixed(2)} ms`;
  // More work waits than the machine has cores: the interval is theirs.
  const load = loadavg()[0];
  assert.ok(load > availableParallelism(), said);
  console.log(
    `perf: NOT JUDGED (load average ${load.toFixed(1)} on ${availableParallelism()} cores): ${said}`,
  );
}
console.log(
  `perf: poster wall: ${posters.requested} posters requested once each, ${posters.loaded} loaded, ${posters.uploads.count} uploads, ` +
    `textures up to ${posters.uploads.largest.join(' x ')} (${posters.decodeToSize ? 'its bucket' : 'source size: the renderer does not ask for display-size decodes yet'}), ` +
    `${posters.scriptCpuMsPerFrame.toFixed(2)} ms of script CPU a frame, ` +
    `frame interval p50 ${posters.intervalMs.p50.toFixed(2)} ms p95 ${posters.intervalMs.p95.toFixed(2)} ms (period ${posters.periodMs.toFixed(2)} ms, ${posters.over1_5} over 1.5 periods), ` +
    `peak ${posters.peakMb.toFixed(0)} MB, resident ${posters.rssMb.toFixed(0)} MB at the end`,
);
if (!keep) rmSync(out, { recursive: true, force: true });
