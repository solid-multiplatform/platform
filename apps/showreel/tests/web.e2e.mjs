// The showreel's smoke tour in a real browser on real WebGL, as the CLI
// builds it (`solid-platform build web` and `build tizen` first):
//
//   (a) the web build at 390x844 and 1280x720 and the Tizen build at
//       1920x1080, each opened with `?automation=1&tour=smoke&run=ci`, end
//       with APP_DONE ok, no failed case (pending routes are listed apart),
//       no page error and no "Shader type" warning, and no request the
//       server could not answer;
//   (b) after every route settles (each APP_SHOT), no animation frame runs
//       for two seconds;
//   (c) on /lab/diagnostics every poster width reads "loaded": the media the
//       CLI staged is served where the app asks for it.
//
//   node apps/showreel/tests/web.e2e.mjs [chromium|firefox|webkit]
//
// A Tizen bundle runs here in a desktop browser: evidence that it starts and
// tours on the TV host, not evidence from a television.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { chromium, firefox, webkit } from 'playwright';
import { firefoxLaunch } from '../../../packages/platform/tests/webgl/firefox-launch.mjs';

const engine = process.argv[2] ?? process.env.SHOWREEL_BROWSER ?? 'chromium';
const engines = { chromium, firefox, webkit };
if (!engines[engine])
  throw new Error(
    `unknown engine ${engine}; expected chromium, firefox or webkit`,
  );

const app = path.resolve(import.meta.dirname, '..');
const RUNS = [
  { target: 'web', viewport: { width: 390, height: 844 } },
  { target: 'web', viewport: { width: 1280, height: 720 } },
  { target: 'tizen', viewport: { width: 1920, height: 1080 } },
];
// Longer than the quiet window, so the tour does not move on while it is
// measured.
const QUIET_MS = 2000;
const HOLD_MS = 2500;
const TOUR_LIMIT_MS = 180_000;

const contentTypes = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
};

async function serve(root) {
  const server = createServer(async (request, response) => {
    const name = new URL(request.url, 'http://localhost').pathname;
    const file = path.resolve(
      root,
      '.' + (name === '/' ? '/index.html' : decodeURIComponent(name)),
    );
    if (!file.startsWith(root + path.sep)) {
      response.writeHead(404).end();
      return;
    }
    try {
      const data = await readFile(file);
      response
        .writeHead(200, {
          'Content-Type':
            contentTypes[path.extname(file)] || 'application/octet-stream',
        })
        .end(data);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    origin: 'http://127.0.0.1:' + server.address().port,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

// What a reader of the line protocol does (src/automation/protocol.ts):
// whole lines as sent, APP_PART chunks joined by id.
function readLines(lines) {
  const out = [];
  const parts = new Map();
  for (const line of lines) {
    if (line.startsWith('APP_PART ')) {
      const rest = line.slice('APP_PART '.length);
      const end = rest.indexOf('} ');
      const head = JSON.parse(rest.slice(0, end + 1));
      const chunks = parts.get(head.id) ?? new Array(head.n);
      chunks[head.i - 1] = rest.slice(end + 2);
      parts.set(head.id, chunks);
      if (chunks.filter((chunk) => chunk !== undefined).length === head.n) {
        out.push(chunks.join(''));
        parts.delete(head.id);
      }
    } else if (/^APP_(EVENT|RESULT|SHOT|DONE) /.test(line)) out.push(line);
  }
  return out.map((line) => {
    const space = line.indexOf(' ');
    return { kind: line.slice(0, space), ...JSON.parse(line.slice(space + 1)) };
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function tour(browser, { target, viewport }) {
  const where = `${target} ${viewport.width}x${viewport.height}`;
  const server = await serve(path.join(app, 'targets', target, 'dist'));
  // A fresh context per run: the service worker the build registers has
  // cached nothing from an earlier one.
  const context = await browser.newContext({ viewport });
  // Before the app starts: count every animation frame, and from each
  // APP_SHOT (the route has settled) count the frames of the next two
  // seconds, measured in the page so the console's latency does not matter.
  await context.addInitScript((quietMs) => {
    window.__frames = 0;
    window.__quiet = [];
    const request = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback) =>
      request((time) => {
        window.__frames++;
        callback(time);
      });
    const log = console.log.bind(console);
    console.log = (...args) => {
      const line = args[0];
      if (typeof line === 'string' && line.startsWith('APP_SHOT ')) {
        const name = JSON.parse(line.slice('APP_SHOT '.length)).name;
        const start = window.__frames;
        setTimeout(
          () => window.__quiet.push({ name, frames: window.__frames - start }),
          quietMs,
        );
      }
      log(...args);
    };
  }, QUIET_MS);
  const page = await context.newPage();
  const errors = [];
  const lines = [];
  const missing = [];
  page.on('pageerror', (error) => errors.push(error.stack ?? String(error)));
  page.on('console', (message) => {
    const text = message.text();
    lines.push(text);
    // A shape whose shader the host did not register draws nothing.
    if (/Shader type .* is not registered/.test(text)) errors.push(text);
  });
  page.on('response', (response) => {
    if (response.status() >= 400)
      missing.push(response.status() + ' ' + response.url());
  });

  try {
    await page.goto(
      `${server.origin}/?automation=1&tour=smoke&run=ci&shotHoldMs=${HOLD_MS}`,
    );
    const started = Date.now();
    let messages = readLines(lines);
    while (!messages.some((m) => m.kind === 'APP_DONE')) {
      if (Date.now() - started > TOUR_LIMIT_MS)
        throw new Error(
          `${where}: no APP_DONE after ${TOUR_LIMIT_MS} ms; last lines:\n` +
            lines.slice(-20).join('\n'),
        );
      await sleep(250);
      messages = readLines(lines);
    }
    // The last shot's quiet window ends after APP_DONE.
    await sleep(QUIET_MS + 200);

    const done = messages.find((m) => m.kind === 'APP_DONE');
    assert.equal(done.run, 'ci', `${where}: run id`);
    assert.equal(done.tour, 'smoke', `${where}: tour`);
    const failedSteps = messages
      .filter((m) => m.kind === 'APP_RESULT' && !m.ok)
      .map((m) => `${m.step}: ${m.reason}`);
    assert.deepEqual(done.failed, [], `${where}: failed cases`);
    assert.deepEqual(failedSteps, [], `${where}: failed steps`);
    assert.equal(done.ok, true, `${where}: APP_DONE ok`);

    const shots = messages
      .filter((m) => m.kind === 'APP_SHOT')
      .map((m) => m.name);
    assert.ok(shots.length > 0, `${where}: no APP_SHOT`);
    // The counter sees the renderer's frames at all, or a quiet window
    // proves nothing.
    assert.ok(
      (await page.evaluate(() => window.__frames)) > 0,
      `${where}: no animation frame counted`,
    );
    const quiet = await page.evaluate(() => window.__quiet);
    assert.deepEqual(
      quiet.map((q) => q.name),
      shots,
      `${where}: a quiet window per shot`,
    );
    const busy = quiet.filter((q) => q.frames !== 0);
    assert.deepEqual(busy, [], `${where}: frames after a route settled`);

    // The lab that shows the staged media: every width loads. An image is
    // requested only near the screen, so each card is focused (the route
    // scrolls to it) before its label is read, as a person would scroll.
    const run = (command) =>
      page.evaluate((c) => globalThis.__showreel.run(c), command);
    const go = await run({ op: 'go', route: '/lab/diagnostics' });
    assert.equal(go.ok, true, `${where}: go /lab/diagnostics: ${go.reason}`);
    const read = () =>
      page.evaluate(() =>
        globalThis.__showreel
          .snapshot()
          .filter((node) => /^diagnostics\.art\.\d+$/.test(node.id))
          .map((node) => ({ id: node.id, text: node.text })),
      );
    let labels = await read();
    assert.ok(labels.length > 0, `${where}: no diagnostics.art labels`);
    for (const { id } of labels) {
      const focus = await run({ op: 'focus', id: id + '.card' });
      assert.equal(
        focus.ok,
        true,
        `${where}: focus ${id}.card: ${focus.reason}`,
      );
      const until = Date.now() + 15_000;
      while (
        (await read()).find((label) => label.id === id)?.text === 'loading' &&
        Date.now() < until
      )
        await sleep(200);
    }
    labels = await read();
    assert.deepEqual(
      labels.filter((label) => label.text !== 'loaded'),
      [],
      `${where}: art that did not load`,
    );

    assert.deepEqual(errors, [], `${where}: page errors`);
    assert.deepEqual(missing, [], `${where}: requests that failed`);
    console.log(
      `ok  ${where}: APP_DONE ok, ${shots.length} routes quiet for ${QUIET_MS} ms, ` +
        `pending ${done.pending.length}, art ${labels.map((l) => l.id.split('.')[2]).join('/')} loaded`,
    );
  } finally {
    await context.close();
    await server.close();
  }
}

let browser;
try {
  // Chromium's headless build has no GPU: WebGL runs on SwiftShader.
  browser = await engines[engine].launch(
    engine === 'chromium'
      ? { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] }
      : engine === 'firefox'
        ? firefoxLaunch()
        : {},
  );
  for (const run of RUNS) await tour(browser, run);
} finally {
  await browser?.close();
}
