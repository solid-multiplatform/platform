// The showreel in a real browser on real WebGL, as the CLI builds it
// (`solid-platform build web` and `build tizen` first):
//
//   (a) at every core profile (CORE_PROFILES in
//       packages/platform/tests/verify/profiles.ts: the web build at
//       phone-se, phone, phone-landscape, tablet and desktop-odd, the touch
//       ones with touch, and the Tizen build at tv-720, tv-1080 and tv-4k),
//       `?automation=1&tour=smoke` visits every route sample and every lab
//       and audits each for overflow with real MSDF text: no finding and no
//       unmeasured text. The tour ends with APP_DONE ok, no failed case
//       (pending routes are listed apart), no page error, no "Shader type"
//       warning and no request the server could not answer; after every
//       route settles (each APP_SHOT) no animation frame runs for two
//       seconds; on /lab/diagnostics every poster width reads "loaded";
//   (b) on the web build at 1280x720 a real keyboard and mouse walk the
//       Input lab, and the ARIA mirror names the focused control at every
//       keyboard step: no focus ring until a key, then one, and none after
//       a click; the pointer cursor over a control; a right-click opens the
//       context menu, ArrowDown and Enter choose, Escape closes; the wheel
//       scrolls the virtual list; a drag selects the paragraph and
//       Control+C copies it; then no animation frame for two seconds;
//   (c) the window resized from 1280x720 to 390x844 without a reload: the
//       expanded rail becomes the tab bar and focus stays where it was;
//   (d) `?probe=1` answers with one document that has every service this
//       browser installs, none of them failed. It is the device probe's
//       path in a browser, not evidence that a service behaves.
//
//   node apps/showreel/tests/web.e2e.mjs [chromium|firefox|webkit]
//
// Click points come from the app's snapshot (`__showreel.snapshot()`), never
// from constants. A Tizen bundle runs here in a desktop browser: evidence
// that it starts, tours and lays out on the TV host, not evidence from a
// television.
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
const repo = path.resolve(app, '../..');

// The core profiles, read from the verify tool's table so the two cannot
// drift: a TV profile runs the Tizen build, any other the web build.
const profileTable = await readFile(
  path.join(repo, 'packages/platform/tests/verify/profiles.ts'),
  'utf8',
);
const CORE = [
  ...profileTable.matchAll(
    /\{ id: '([\w-]+)', width: (\d+), height: (\d+),.*input: '(\w+)', family: '(\w+)'.*core: true \}/g,
  ),
].map(([, id, width, height, input, family]) => ({
  id,
  target: family === 'tv' ? 'tizen' : 'web',
  viewport: { width: Number(width), height: Number(height) },
  hasTouch: input === 'touch',
}));
assert.equal(CORE.length, 8, 'eight core profiles in profiles.ts');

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

/**
 * A fresh context and page (the service worker the build registers has
 * cached nothing from an earlier one). Before the app starts, every
 * animation frame is counted, and from each APP_SHOT (the route has
 * settled) the frames of the next two seconds, measured in the page so the
 * console's latency does not matter.
 */
async function newPage(browser, { viewport, hasTouch = false }) {
  const context = await browser.newContext({
    viewport,
    hasTouch,
    // What a person grants with one click, so Control+C can be read back.
    // Playwright grants these in Chromium only; Firefox reads its own
    // clipboard, and WebKit grants nobody (the copy is not read there).
    ...(engine === 'chromium'
      ? { permissions: ['clipboard-read', 'clipboard-write'] }
      : {}),
  });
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
  return { context, page, errors, lines, missing };
}

/** (a) The smoke tour, with its audits, at one core profile. */
async function tour(browser, { id, target, viewport, hasTouch }) {
  const where = `${target} ${id} ${viewport.width}x${viewport.height}`;
  const server = await serve(path.join(app, 'targets', target, 'dist'));
  const { context, page, errors, lines, missing } = await newPage(browser, {
    viewport,
    hasTouch,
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
    // One audit per route, each clean, every bounded text measured: the
    // tour's own expect step says so too, this keeps the numbers.
    const audits = messages
      .filter((m) => m.kind === 'APP_RESULT' && /\/audit$/.test(m.step))
      .map((m) => m.data);
    assert.equal(audits.length, shots.length, `${where}: an audit per route`);
    for (const audit of audits) {
      assert.deepEqual(audit.findings, [], `${where}: ${audit.route}`);
      assert.equal(audit.textUnmeasured, 0, `${where}: ${audit.route} text`);
      assert.ok(audit.visited > 0, `${where}: ${audit.route} walked nothing`);
    }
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
    const visited = audits.reduce((sum, audit) => sum + audit.visited, 0);
    console.log(
      `ok  ${where}: APP_DONE ok, ${audits.length} routes audited ` +
        `(${visited} nodes, 0 findings, 0 unmeasured texts) and quiet for ` +
        `${QUIET_MS} ms, pending ${done.pending.length}, ` +
        `art ${labels.map((l) => l.id.split('.')[2]).join('/')} loaded`,
    );
  } finally {
    await context.close();
    await server.close();
  }
}

// The walk's reads of the page: the ARIA mirror and the cursor the host
// applied are the browser's; positions are the app's snapshot.

/** The accessible name of what the browser has focused: the mirror's item. */
const focusedName = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    return el && el !== document.body
      ? `${el.getAttribute('role')}:${el.getAttribute('aria-label')}`
      : null;
  });

async function expectFocus(page, expected, what) {
  let name;
  for (let attempt = 0; attempt < 100; attempt++) {
    name = await focusedName(page);
    if (name === expected) return;
    await sleep(50);
  }
  assert.fail(`${what}: focus is on ${name}, expected ${expected}`);
}

/** The ARIA status lines the scene mirrors. */
const statuses = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[role="status"]')].map((el) =>
      el.getAttribute('aria-label'),
    ),
  );

async function expectStatus(page, expected, what) {
  let lines;
  for (let attempt = 0; attempt < 100; attempt++) {
    lines = await statuses(page);
    if (lines.some((line) => expected.test(line ?? ''))) return;
    await sleep(50);
  }
  assert.fail(
    `${what}: status is ${JSON.stringify(lines)}, expected ${expected}`,
  );
}

/** The focus-visibility policy, as the Input lab states it. */
const expectRing = (page, shown, what) =>
  expectStatus(page, new RegExp(`^Focus ring: ${shown}$`), what);

/** The cursor the host applied to the page, as the pointer moved. */
async function expectCursor(page, expected, what) {
  let style;
  for (let attempt = 0; attempt < 100; attempt++) {
    style = await page.evaluate(() => document.documentElement.style.cursor);
    if (style === expected) return;
    await sleep(50);
  }
  assert.fail(`${what}: the cursor is ${style}, expected ${expected}`);
}

const frames = (page) => page.evaluate(() => window.__frames);

/** Waits until no frame has run for half a second. */
async function settle(page, where) {
  let last = await frames(page);
  let quiet = 0;
  for (let attempt = 0; attempt < 100 && quiet < 5; attempt++) {
    await sleep(100);
    const now = await frames(page);
    quiet = now === last ? quiet + 1 : 0;
    last = now;
  }
  assert.equal(quiet, 5, `${where}: the scene never settled`);
}

/** Waits for the scene to settle, then requires two seconds without a frame. */
async function expectIdle(page, where) {
  await settle(page, where);
  const before = await frames(page);
  // The count is the app's: it drew to get here, so zero would mean the
  // instrumentation sees nothing and the check below proves nothing.
  assert.ok(before > 0, `${where}: no frame was ever counted`);
  await sleep(2000);
  const after = await frames(page);
  assert.equal(
    after - before,
    0,
    `${where}: ${after - before} frames ran in 2 s of idle`,
  );
}

const snapshot = (page) =>
  page.evaluate(() => globalThis.__showreel.snapshot());
const appState = (page) => page.evaluate(() => globalThis.__showreel.state());

/**
 * Where a node is on the page, from the snapshot (root units, which the
 * web host draws one to a CSS pixel from the canvas's corner), once it is
 * on screen.
 */
async function boxOf(page, id) {
  let node;
  for (let attempt = 0; attempt < 100; attempt++) {
    node = (await snapshot(page)).find((n) => n.id === id);
    if (node?.visible) break;
    await sleep(50);
  }
  assert.ok(node?.visible, `${id} is not on screen: ${JSON.stringify(node)}`);
  const canvas = await page.evaluate(() => {
    const box = document.querySelector('canvas').getBoundingClientRect();
    return { x: box.x, y: box.y };
  });
  const [x, y, width, height] = node.rect;
  return { x: canvas.x + x, y: canvas.y + y, width, height };
}
const centre = (box) => ({
  x: box.x + box.width / 2,
  y: box.y + box.height / 2,
});

/** The list's scroll offset, from the state dump. */
const listOffset = async (page) =>
  (await appState(page)).scroll.find((s) => s.id === 'input.list')?.y;

/** (b) Keys and pointer on the Input lab; then two seconds of idle. */
async function walk(browser) {
  const where = 'web 1280x720 /lab/input';
  const server = await serve(path.join(app, 'targets', 'web', 'dist'));
  const { context, page, errors } = await newPage(browser, {
    viewport: { width: 1280, height: 720 },
  });
  try {
    await page.goto(`${server.origin}/?automation=1&route=%2Flab%2Finput`);
    await page
      .getByRole('button', { name: 'Play', exact: true })
      .waitFor({ state: 'attached', timeout: 30_000 });

    // Focus exists from launch, but a desktop draws no ring until a key.
    await expectFocus(
      page,
      'button:Play',
      'the lab opens on its first control',
    );
    await expectRing(page, 'hidden', 'before any key');
    await page.keyboard.press('ArrowRight');
    await expectFocus(page, 'button:Trailer', 'Right');
    await expectRing(page, 'visible', 'a key drew the ring');
    assert.equal((await appState(page)).focus.visible, true, 'state: ring');
    await page.keyboard.press('ArrowRight');
    await expectFocus(page, 'button:My List', 'Right again');
    await page.keyboard.press('Enter');
    await expectStatus(page, /^Last: My List$/, 'Enter on My List');
    await page.keyboard.press('ArrowDown');
    await expectFocus(page, 'button:Actions', 'Down to the menu control');
    // Enter opens the context menu on its first item; Enter chooses it and
    // focus returns to the control.
    await page.keyboard.press('Enter');
    await expectFocus(page, 'menuitem:Copy name', 'Enter opens the menu');
    await page.keyboard.press('Enter');
    await expectFocus(page, 'button:Actions', 'the menu restores focus');
    await expectStatus(page, /^Last: context: Copy name$/, 'menu by keys');
    await page.keyboard.press('ArrowDown');
    await expectFocus(page, 'button:Row 1', 'Down into the list');
    await page.keyboard.press('ArrowDown');
    await expectFocus(page, 'button:Row 2', 'Down the list');
    await expectStatus(page, /^Row 2 of 200$/, 'the list follows focus');
    await page.keyboard.press('ArrowUp');
    await expectFocus(page, 'button:Row 1', 'Up the list');
    await page.keyboard.press('ArrowUp');
    await expectFocus(page, 'button:Actions', 'Up out of the list');

    // The pointer: the hand over a control, and a click focuses it without
    // drawing the ring (as `:focus-visible` does).
    const play = centre(await boxOf(page, 'input.play'));
    await page.mouse.move(play.x, play.y);
    await expectCursor(page, 'pointer', 'hovering Play');
    await page.mouse.click(play.x, play.y);
    await expectFocus(page, 'button:Play', 'a click on Play');
    await expectRing(page, 'hidden', 'a click hid the ring');
    await expectStatus(page, /^Last: Play$/, 'the click pressed Play');

    // A secondary click opens the context menu at the pointer (it does not
    // move focus): ArrowDown and Enter choose, and focus goes back to Play.
    const actions = centre(await boxOf(page, 'input.context'));
    await page.mouse.click(actions.x, actions.y, { button: 'right' });
    await expectFocus(page, 'menuitem:Copy name', 'a right-click opens it');
    await page.keyboard.press('ArrowDown');
    await expectFocus(page, 'menuitem:Rename', 'Down in the menu');
    await page.keyboard.press('Enter');
    await expectStatus(page, /^Last: context: Rename$/, 'Enter chose Rename');
    await expectFocus(page, 'button:Play', 'the menu restores focus');
    // Escape closes it.
    await page.mouse.click(actions.x, actions.y, { button: 'right' });
    await expectFocus(page, 'menuitem:Copy name', 'the menu opens again');
    await page.keyboard.press('Escape');
    await expectFocus(page, 'button:Play', 'Escape closes the menu');
    assert.equal(
      await page.getByRole('menuitem').count(),
      0,
      'a menu item is left after Escape',
    );

    // The wheel over the list scrolls it without a key.
    const list = centre(await boxOf(page, 'input.list'));
    const before = await listOffset(page);
    assert.equal(typeof before, 'number', 'the state dump has the list');
    await page.mouse.move(list.x, list.y);
    await page.mouse.wheel(0, 240);
    let offset = before;
    for (let attempt = 0; attempt < 100 && offset === before; attempt++) {
      await sleep(50);
      offset = await listOffset(page);
    }
    assert.ok(
      offset > before,
      `the wheel did not scroll the list (offset ${before} -> ${offset})`,
    );

    // The paragraph: the I-beam over it, a drag selects it, and Control+C
    // copies the selection through the clipboard service.
    const paragraph = await boxOf(page, 'input.paragraph');
    const line = paragraph.y + paragraph.height / 2;
    await page.mouse.move(paragraph.x + 1, line);
    await expectCursor(page, 'text', 'hovering selectable text');
    await page.mouse.down();
    await page.mouse.move(paragraph.x + paragraph.width + 8, line, {
      steps: 10,
    });
    await page.mouse.up();
    await expectStatus(page, /^Last: selected \d+ characters$/, 'the drag');
    await page.keyboard.press('Control+c');
    // WebKit grants the clipboard to nobody in an unattended run, so the
    // copy is read back where the read is allowed; the selection itself is
    // verified above.
    if (engine !== 'webkit') {
      let copied = '';
      for (let attempt = 0; attempt < 40 && copied === ''; attempt++) {
        copied = await page.evaluate(() => navigator.clipboard.readText());
        if (copied === '') await sleep(50);
      }
      assert.match(copied, /^Drag across me/, 'the paragraph was copied');
    }

    await expectIdle(page, where);
    assert.deepEqual(errors, [], `${where}: page errors`);
    console.log(
      `ok  ${where}: keys move focus and the ARIA mirror names it, the ring ` +
        `follows the modality, pointer cursor, context menu by right-click ` +
        `and keys, wheel offset ${before} -> ${offset}, drag-select and copy, ` +
        `no frame in 2 s`,
    );
  } finally {
    await context.close();
    await server.close();
  }
}

/** (c) The window narrowed to a phone: rail to tab bar, focus kept. */
async function resize(browser) {
  const where = 'web 1280x720 -> 390x844';
  const server = await serve(path.join(app, 'targets', 'web', 'dist'));
  const { context, page, errors } = await newPage(browser, {
    viewport: { width: 1280, height: 720 },
  });
  const nav = async () => (await boxOf(page, 'nav')).width;
  try {
    await page.goto(`${server.origin}/?automation=1&route=%2Flab%2Finput`);
    await page
      .getByRole('button', { name: 'Play', exact: true })
      .waitFor({ state: 'attached', timeout: 30_000 });
    await page.keyboard.press('ArrowRight');
    await expectFocus(page, 'button:Trailer', 'Right');
    const focused = (await appState(page)).focus.id;
    assert.equal(focused, 'input.trailer', 'the dump names the focus');
    // Expanded: the rail with labels down the leading edge.
    const rail = await boxOf(page, 'nav');
    assert.ok(
      rail.x === 0 && rail.height === 720 && rail.width > 80,
      `an expanded rail at 1280: ${JSON.stringify(rail)}`,
    );

    await page.setViewportSize({ width: 390, height: 844 });
    let width = await nav();
    for (let attempt = 0; attempt < 100 && width !== 390; attempt++) {
      await sleep(50);
      width = await nav();
    }
    const bar = await boxOf(page, 'nav');
    assert.ok(
      bar.x === 0 && bar.width === 390 && bar.y + bar.height === 844,
      `a tab bar across the bottom at 390: ${JSON.stringify(bar)}`,
    );
    await expectFocus(page, 'button:Trailer', 'focus survives the resize');
    assert.equal((await appState(page)).focus.id, focused, 'the dump agrees');
    await expectIdle(page, where);
    assert.deepEqual(errors, [], `${where}: page errors`);
    console.log(
      `ok  ${where}: rail ${rail.width} wide -> tab bar ${bar.height} high, ` +
        `focus kept on ${focused}`,
    );
  } finally {
    await context.close();
    await server.close();
  }
}

/** (d) The services probe answers, for every service installed here. */
async function probe(browser) {
  const where = 'web ?probe=1';
  const server = await serve(path.join(app, 'targets', 'web', 'dist'));
  const { context, page, errors, lines } = await newPage(browser, {
    viewport: { width: 1280, height: 720 },
  });
  try {
    await page.goto(`${server.origin}/?probe=1&run=ci`);
    // Longer than one probe may take (PROBE_LIMIT_MS in labs/services/run.ts).
    const until = Date.now() + 30_000;
    let answers = [];
    while (answers.length === 0 && Date.now() < until) {
      await sleep(100);
      answers = readLines(lines).filter((m) => m.step === 'probe');
    }
    assert.equal(answers.length, 1, `${where}: one answer`);
    const [{ ok, run, reason, data }] = answers;
    assert.equal(run, 'ci', `${where}: run id`);
    assert.equal(ok, true, `${where}: ${reason}`);
    assert.equal(data.target, 'web', `${where}: target`);
    assert.ok(data.installedServices.length > 0, `${where}: no services`);
    const outcomes = Object.entries(data.services);
    assert.deepEqual(
      data.installedServices.filter((name) => !(name in data.services)),
      [],
      `${where}: installed, and not probed`,
    );
    // A browser may refuse (`denied`: the clipboard, a wake lock).
    assert.deepEqual(
      outcomes.filter(([, outcome]) => outcome.status === 'failed'),
      [],
      `${where}: failed`,
    );
    assert.deepEqual(errors, [], `${where}: page errors`);
    const count = (status) =>
      outcomes.filter(([, outcome]) => outcome.status === status).length;
    console.log(
      `ok  ${where}: ${outcomes.length} services, ` +
        ['ok', 'denied', 'unverified', 'unavailable']
          .map((status) => `${count(status)} ${status}`)
          .join(', '),
    );
  } finally {
    await context.close();
    await server.close();
  }
}

let browser;
try {
  // Chromium's headless build has no GPU: WebGL runs on SwiftShader.
  // Firefox's software launch is shared with vitest.webgl.config.ts (it
  // needs an X display: `xvfb-run -a`). WebKit draws in software itself.
  browser = await engines[engine].launch(
    engine === 'chromium'
      ? { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] }
      : engine === 'firefox'
        ? firefoxLaunch()
        : {},
  );
  await walk(browser);
  await resize(browser);
  await probe(browser);
  for (const run of CORE) await tour(browser, run);
} finally {
  await browser?.close();
}
