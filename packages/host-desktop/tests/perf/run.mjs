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
//    load. No poster is downloaded twice (the HTTP cache), none fails, the
//    frame interval's 95th percentile stays within 1.5 periods, the
//    process's peak memory stays under POSTER_PEAK_MB (760 MB;
//    SOLID_DESKTOP_POSTER_PEAK_MB sets another), and each texture
//    holds at most the renderer's bucket for the box once the renderer asks
//    for display-size decodes (until then: the source size, which this
//    states).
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
 * The peak resident memory the wall may reach, in MB: the largest of three
 * runs, 609 MB (source-size decodes, Xvfb and Mesa's llvmpipe, whose
 * textures are in this process's memory), plus 25 %. It should come down
 * once the renderer asks for display-size decodes.
 */
const POSTER_PEAK_MB = Number(process.env.SOLID_DESKTOP_POSTER_PEAK_MB ?? 760);
const POSTER = readFileSync(path.join(here, 'fixtures/poster.jpg'));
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
const posterLine = wall.stdout
  .split('\n')
  .find((l) => l.startsWith('POSTERS '));
assert.ok(posterLine, `no result (exit ${wall.status}):\n${output(wall)}`);
const posters = JSON.parse(posterLine.slice('POSTERS '.length));
console.log(`perf: posters ${JSON.stringify(posters)}`);
assert.equal(wall.status, 0, output(wall));
assert.equal(posters.failed, 0, 'posters failed to load');
const twice = [...requests].filter(([, n]) => n > 1);
assert.deepEqual(twice, [], 'posters downloaded more than once');
assert.ok(
  posters.intervalMs.p95 <= posters.periodMs * 1.5,
  `the 95th percentile frame interval while posters load is ${posters.intervalMs.p95} ms, the period ${posters.periodMs} ms`,
);
// The renderer's bucket for a 200 x 300 box of a 1000 x 1500 source at
// scale 1: 1.25^k at or above the scale (images design 4.6).
const scale = 200 / 1000;
const bucket = 1.25 ** Math.ceil(Math.log(scale) / Math.log(1.25));
const [largestW, largestH] = posters.uploads.largest;
if (posters.decodeToSize) {
  assert.ok(
    largestW <= Math.round(1000 * bucket) &&
      largestH <= Math.round(1500 * bucket),
    `a poster texture is ${largestW} x ${largestH}, more than its bucket of ${Math.round(1000 * bucket)} x ${Math.round(1500 * bucket)}`,
  );
} else {
  assert.deepEqual(
    [largestW, largestH],
    [1000, 1500],
    'without display-size decodes the renderer uploads the source size',
  );
}
assert.ok(
  posters.peakMb <= POSTER_PEAK_MB,
  `the poster wall's peak memory is ${posters.peakMb} MB, over ${POSTER_PEAK_MB} MB`,
);
console.log(
  `perf: poster wall: ${requests.size} posters requested once each, ${posters.loaded} loaded, ${posters.uploads.count} uploads, ` +
    `textures up to ${largestW} x ${largestH} (${posters.decodeToSize ? `within the ${Math.round(1000 * bucket)} x ${Math.round(1500 * bucket)} bucket` : 'source size: the renderer does not ask for display-size decodes yet'}), ` +
    `frame interval p50 ${posters.intervalMs.p50} ms p95 ${posters.intervalMs.p95} ms (period ${posters.periodMs.toFixed(2)} ms, ${posters.over1_5} over 1.5 periods), ` +
    `peak ${posters.peakMb.toFixed(0)} MB, resident ${posters.rssMb.toFixed(0)} MB at the end`,
);
if (!keep) rmSync(out, { recursive: true, force: true });
