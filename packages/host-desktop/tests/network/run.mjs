// The network gate: requests that cannot hang the app or connect after an
// abort, and the HTTP cache (native/src/http.rs, http_cache.rs). Bundles
// app.tsx, serves it from a local server that counts every request, runs
// each phase of it in the desktop runtime and judges what reached the
// server, what the app saw, the cache's directory and the worker threads.
//
//   xvfb-run -a node tests/network/run.mjs [out-dir]
//
// Linux: it reads /proc. Needs a display for the `cache` and `disk` phases'
// window; tests/run.sh gives it a virtual one. SOLID_DESKTOP_RUNTIME names
// another runtime than this checkout's build.
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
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
  : mkdtempSync(path.join(tmpdir(), 'solid-desktop-network-'));
const home = path.join(out, 'home');
const cacheHome = path.join(home, 'cache');
rmSync(home, { recursive: true, force: true });
mkdirSync(cacheHome, { recursive: true });

// A 1 x 1 PNG.
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

/** Requests by `METHOD /path`, and conditional ones by path. */
const counts = new Map();
const conditional = new Map();
const add = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);
const count = (key) => counts.get(key) ?? 0;
const held = new Set();
let serial = 0;
/** When each path was first asked for, and with which `Accept`. */
const arrived = new Map();
const accepts = new Map();
/** Paths whose connection closed before their body was sent. */
const cut = new Set();

function serve(request, response) {
  const at = new URL(request.url, 'http://x').pathname;
  add(counts, `${request.method} ${at}`);
  if (!arrived.has(at)) arrived.set(at, performance.now());
  accepts.set(at, request.headers.accept);
  response.on('close', () => {
    if (!response.writableFinished) cut.add(at);
  });
  if (at === '/cut') {
    const asked = new URL(request.url, 'http://x').searchParams.get('path');
    response.writeHead(200, { 'cache-control': 'no-store' });
    return response.end(cut.has(asked) ? 'yes' : 'no');
  }
  const condition = request.headers['if-none-match'];
  if (condition !== undefined) add(conditional, at);
  const send = (status, headers, body = '') => {
    response.writeHead(status, headers);
    response.end(body);
  };
  const unique = () => `${at} #${++serial}`;
  if (at.startsWith('/stall/')) {
    // The headers, then never the body.
    response.writeHead(200, { 'content-length': '100000' });
    response.flushHeaders();
    held.add(response);
    return;
  }
  if (at.startsWith('/trickle/')) {
    // A byte every 250 ms: 6 in 1.5 s, or 24 in 6 s.
    const length = at.endsWith('long') ? 24 : 6;
    response.writeHead(200, { 'content-length': String(length) });
    response.flushHeaders();
    let sent = 0;
    const timer = setInterval(() => {
      response.write('x');
      if (++sent === length) {
        clearInterval(timer);
        response.end();
      }
    }, 250);
    response.on('close', () => clearInterval(timer));
    return;
  }
  if (at === '/sink') {
    // Reads nothing and never answers: the upload stalls.
    request.pause();
    held.add(response);
    return;
  }
  if (at === '/ok' || at === '/seen')
    return send(200, { 'cache-control': 'no-store' }, 'ok');
  if (at.startsWith('/poster/'))
    return send(
      200,
      { 'content-type': 'image/png', 'cache-control': 'max-age=600' },
      PIXEL,
    );
  if (at.startsWith('/max-age/'))
    return send(200, { 'cache-control': 'max-age=600' }, unique());
  if (at.startsWith('/public/'))
    return send(200, { 'cache-control': 'public, max-age=600' }, unique());
  if (at.startsWith('/no-store/'))
    return send(200, { 'cache-control': 'no-store, max-age=600' }, unique());
  if (at.startsWith('/etag')) {
    // `/etag/*` must be revalidated each time; `/etag-fresh/*` is fresh.
    const control = at.startsWith('/etag-fresh/') ? 'max-age=600' : 'no-cache';
    if (condition === '"v1"')
      return send(304, {
        etag: '"v1"',
        'cache-control': control,
        'x-revalidated': 'yes',
      });
    return send(200, { etag: '"v1"', 'cache-control': control }, `${at} v1`);
  }
  if (at.startsWith('/stale/'))
    return send(200, { etag: '"s"', 'cache-control': 'max-age=0' }, unique());
  if (at === '/vary')
    return send(
      200,
      { 'cache-control': 'max-age=600', vary: 'X-Lang' },
      `${request.headers['x-lang']} ${unique()}`,
    );
  if (at === '/hop') return send(302, { location: '/max-age/hop-target' });
  if (at === '/moved')
    return send(301, {
      location: '/max-age/moved-target',
      'cache-control': 'max-age=600',
    });
  if (at.startsWith('/big/'))
    return send(
      200,
      { 'cache-control': 'max-age=600' },
      Buffer.alloc(100_000, at.length),
    );
  send(404, {}, 'no such path');
}

const server = http.createServer(serve);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const address = `http://127.0.0.1:${server.address().port}`;

const script = await bundle({
  entry: path.join(here, 'app.tsx'),
  outfile: path.join(out, 'network.js'),
});

/** The voluntary context switches of the runtime's worker threads. */
function workerSwitches(pid) {
  const threads = {};
  for (const task of readdirSync(`/proc/${pid}/task`)) {
    try {
      const name = readFileSync(
        `/proc/${pid}/task/${task}/comm`,
        'utf8',
      ).trim();
      if (!/^solid-(io|http|worker)$/.test(name)) continue;
      const status = readFileSync(`/proc/${pid}/task/${task}/status`, 'utf8');
      threads[`${name}/${task}`] = Number(
        /voluntary_ctxt_switches:\s+(\d+)/.exec(status)[1],
      );
    } catch {
      // The thread ended.
    }
  }
  return threads;
}

/** Runs one phase and checks it passed; returns its report. */
async function phase(name, options) {
  const { status, signal, stdout, stderr } = await start(name, options);
  const line = stdout.split('\n').find((l) => l.startsWith('NETWORK '));
  const output = `${name}: exit ${status} ${signal ?? ''}\n${stdout}${stderr}`;
  assert.ok(line, `no report from ${output}`);
  const report = JSON.parse(line.slice('NETWORK '.length));
  assert.deepEqual(report.problems, [], output);
  assert.equal(status, 0, output);
  return { report, stderr };
}

/** Runs one phase; resolves with how it ended and what it printed. */
function start(name, { headless = false, env = {}, onLine = () => {} } = {}) {
  return new Promise((resolve) => {
    const args = [...(headless ? ['--headless'] : []), script, name, address];
    const child = spawn(runtime, args, {
      cwd: out,
      env: {
        ...process.env,
        HOME: home,
        XDG_CACHE_HOME: cacheHome,
        XDG_DATA_HOME: path.join(home, 'data'),
        DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nonexistent/solid-desktop-test',
        DBUS_SYSTEM_BUS_ADDRESS: 'unix:path=/nonexistent/solid-desktop-test',
        SOLID_DESKTOP_TEST: '1',
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let pending = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 60000);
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
        }
      }
    });
    child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
    child.on('close', (status, signal) => {
      clearTimeout(timer);
      resolve({ status, signal, stdout, stderr });
    });
  });
}

const directory = (id) => path.join(cacheHome, id, 'http');
const files = (id) =>
  existsSync(directory(id))
    ? readdirSync(directory(id)).map((name) => ({
        name,
        size: statSync(path.join(directory(id), name)).size,
      }))
    : [];

try {
  // 1. Stalled bodies time out; an aborted request never connects.
  const stall = await phase('stall', {
    headless: true,
    env: { SOLID_DESKTOP_HTTP_TIMEOUTS_MS: '2000,2000,1500' },
  });
  // The aborted request could have connected only once a thread was free.
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(count('GET /seen'), 0, 'the aborted request reached the server');
  assert.equal(count('GET /ok'), 1);
  for (let i = 0; i < 6; i++) assert.equal(count(`GET /stall/${i}`), 1);
  assert.equal(
    count('GET /max-age/unconfigured'),
    2,
    'cached before configure',
  );
  assert.equal(count('GET /max-age/warm'), 1);
  console.log(
    `network: behind 6 stalled bodies a request completed in ${Math.round(stall.report.ok.ms)} ms; ` +
      `they failed with "${stall.report.stalls[0].replace(/^!/, '')}"; the aborted request never connected; ` +
      `a stored response came ${Math.round(stall.report.storedMs)} ms after they started`,
  );

  // 2. Image loads (the asset loader's requests): four at a time, behind
  // the app's own requests, 1 s an exchange here (30 s normally); one
  // cancelled while it waits never connects, one cancelled during its body
  // closes its connection.
  const assets = await phase('assets', {
    headless: true,
    env: { SOLID_DESKTOP_HTTP_TIMEOUTS_MS: '5000,5000,5000,5000,1000' },
  });
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(
    count('GET /seen-asset.png'),
    0,
    'the cancelled image load reached the server',
  );
  const stalledAt = [0, 1, 2, 3, 4, 5]
    .map((i) => arrived.get(`/stall/asset-${i}.png`))
    .sort((a, b) => a - b);
  assert.ok(
    stalledAt[4] - stalledAt[3] > 700,
    `six image loads did not run four at a time: ${stalledAt.map((t) => Math.round(t - stalledAt[0]))} ms`,
  );
  assert.equal(
    accepts.get('/stall/asset-0.png'),
    'image/webp,image/png,image/jpeg,image/gif,*/*;q=0.8',
    'an image GET names the formats the runtime decodes',
  );
  assert.equal(accepts.get('/ok'), '*/*', "the app's request keeps its Accept");
  assert.ok(cut.has('/trickle/asset-long'), 'the cancelled body was read on');
  console.log(
    `network: image loads ran four at a time (the fifth reached the server ${Math.round(stalledAt[4] - stalledAt[0])} ms after the first), ` +
      `the app's request completed in ${Math.round(assets.report.ok.ms)} ms behind them, a stalled image load failed with "${assets.report.stalls[0][0]}" after ${Math.round(assets.report.stalls[0][1])} ms, ` +
      `a 1.5 s trickle took ${Math.round(assets.report.trickle.ms)} ms through fetch, and cancelled loads never connected or closed their connection`,
  );

  // 3. One read's limit and the whole body's.
  const read = await phase('read', {
    headless: true,
    env: { SOLID_DESKTOP_HTTP_TIMEOUTS_MS: '2000,2000,3000,1000' },
  });
  const { stalledMs, shortMs, longMs, uploadMs } = read.report.read;
  assert.equal(count('POST /sink'), 1);
  console.log(
    `network: a silent body failed after ${stalledMs} ms (1 s per read), a 1.5 s trickle arrived in ${shortMs} ms, a 6 s one failed after ${longMs} ms (3 s per body), an upload the server stopped reading failed after ${uploadMs} ms (${read.report.read.upload})`,
  );

  // 4. The cache, then the warm cache at rest.
  let before;
  let after;
  const warm = await phase('cache', {
    onLine(line, child) {
      if (line !== 'IDLE') return;
      before = workerSwitches(child.pid);
      setTimeout(() => (after = workerSwitches(child.pid)), 2000);
    },
  });
  const expected = {
    'GET /poster/0.png': 1,
    'GET /poster/1.png': 1,
    'GET /poster/2.png': 1,
    'GET /poster/3.png': 1,
    // The first, then reload and no-store.
    'GET /max-age/a': 3,
    'GET /etag/a': 2,
    'GET /etag-fresh/a': 2,
    'GET /no-store/a': 2,
    'GET /max-age/miss': 0,
    'GET /stale/a': 1,
    'GET /vary': 2,
    'GET /hop': 2,
    'GET /max-age/hop-target': 1,
    'GET /moved': 1,
    'GET /max-age/moved-target': 1,
    'GET /max-age/auth': 2,
    'GET /public/auth': 1,
    'GET /max-age/inv': 2,
    'POST /max-age/inv': 1,
    'GET /etag/own': 2,
  };
  const seen = (keys) =>
    Object.fromEntries(keys.map((key) => [key, count(key)]));
  assert.deepEqual(
    seen(Object.keys(expected)),
    expected,
    'requests that reached the server',
  );
  assert.deepEqual(
    Object.fromEntries(conditional),
    { '/etag/a': 1, '/etag-fresh/a': 1, '/etag/own': 1 },
    'conditional requests',
  );
  assert.deepEqual(warm.report.assets, [
    PIXEL.length,
    PIXEL.length,
    PIXEL.length,
    PIXEL.length,
  ]);
  assert.ok(before && after, 'the app never went idle');
  const woke = Object.keys(before).filter(
    (thread) => after[thread] !== before[thread],
  );
  assert.deepEqual(
    woke,
    [],
    `worker threads woke while the app was idle: ${JSON.stringify({ before, after })}`,
  );
  assert.ok(
    Object.keys(before).some((thread) => thread.startsWith('solid-io/')),
    'no file thread to watch',
  );
  const stored = files('solid.test.network');
  assert.ok(
    stored.length >= 10 &&
      stored.every((file) => /^[0-9a-f]{16}$/.test(file.name)),
    JSON.stringify(stored),
  );
  const { idle } = warm.report;
  console.log(
    `network: ${Object.keys(expected).length} cached routes counted as expected, 3 revalidated with a 304; ` +
      `${stored.length} files on disk; idle with a warm cache ${idle.ms} ms: ${idle.frames} frames, ${idle.presents} presents, ` +
      `${idle.wakeups} wakeup, ${Object.keys(before).length} worker threads without a wakeup`,
  );

  // 5. A new process of the same app: the disk.
  const snapshot = new Map(counts);
  const delta = (key) => count(key) - (snapshot.get(key) ?? 0);
  let directoryAfterClear;
  const disk = await phase('disk', {
    onLine(line) {
      if (line === 'CLEARED') directoryAfterClear = files('solid.test.network');
    },
  });
  assert.deepEqual(
    Object.fromEntries(
      [
        'GET /poster/0.png',
        'GET /poster/3.png',
        'GET /etag/a',
        'GET /hop',
        'GET /max-age/hop-target',
        'GET /moved',
        'GET /max-age/moved-target',
        'GET /max-age/a',
      ].map((key) => [key, delta(key)]),
    ),
    {
      'GET /poster/0.png': 0,
      'GET /poster/3.png': 0,
      // Revalidated, as it must be each time.
      'GET /etag/a': 1,
      'GET /hop': 1,
      'GET /max-age/hop-target': 0,
      'GET /moved': 0,
      'GET /max-age/moved-target': 0,
      // Once, after the cache was cleared.
      'GET /max-age/a': 1,
    },
    'requests of the second process',
  );
  assert.equal(
    disk.report.maxAge,
    warm.report.maxAge,
    'the stored body changed',
  );
  assert.equal(disk.report.etag, warm.report.etag);
  assert.equal(conditional.get('/etag/a'), 2);
  assert.deepEqual(directoryAfterClear, [], 'files left after clear');
  assert.deepEqual(disk.report.cleared.memory, { bytes: 0, entries: 0 });
  assert.deepEqual(disk.report.cleared.disk, { bytes: 0, entries: 0 });
  console.log(
    'network: a second process got the posters, a redirect target and a 301 from the disk, revalidated a no-cache response, and clearHttpCache() emptied the directory',
  );

  // 6. The disk's budget.
  const budget = await phase('budget', { headless: true });
  const left = files('solid.test.budget');
  const total = left.reduce((sum, file) => sum + file.size, 0);
  const { kept } = budget.report;
  assert.ok(total <= 1_000_000, `${total} bytes on disk, over the 1 MB budget`);
  assert.equal(left.length, kept.length, JSON.stringify({ left, kept }));
  assert.ok(kept.length >= 8, `only ${kept.length} kept`);
  // The newest, in order.
  assert.deepEqual(
    kept,
    Array.from({ length: kept.length }, (_, i) => 30 - kept.length + i),
  );
  for (let i = 0; i < 30; i++) assert.equal(count(`GET /big/${i}`), 1);
  assert.deepEqual(budget.report.stats.disk, {
    bytes: total,
    entries: left.length,
  });
  console.log(
    `network: 3 MB of 100 KB responses into a 1 MB disk tier left ${left.length} files, ${total} bytes, the newest (${kept[0]}-${kept.at(-1)})`,
  );
} finally {
  for (const response of held) response.destroy();
  server.closeAllConnections();
  server.close();
  if (!keep) rmSync(out, { recursive: true, force: true });
}
