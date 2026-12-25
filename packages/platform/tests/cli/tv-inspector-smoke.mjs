// The web-inspector client behind `logs` and `screenshot` for Tizen and
// webOS (cli/tv-inspector.mjs), against a real DevTools endpoint: a Chromium
// started with --remote-debugging-port on a page that logs, as a TV's
// inspector serves a developer-mode app.
//
//   tv-inspector-smoke.mjs [<chrome>] [--client <tv-inspector.mjs>]
//
// Without <chrome> it runs Playwright's Chromium headless (the protocol of
// current TV engines: Runtime.consoleAPICalled). With the path of an old
// Chromium (chromium38.sh --inspector: Chromium 38, protocol 1.1, the engine
// of webOS 3) it runs that one under the X display the caller provides,
// where the console arrives as Console.messageAdded. --client tests another
// copy of the client, such as the one in the packed package.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const at = args.indexOf('--client');
const client = at < 0 ? undefined : args.splice(at, 2)[1];
/** @type {import('../../cli/types.d.ts').TVInspectorModule} */
const { logs, screenshot } = await import(
  client
    ? pathToFileURL(path.resolve(client)).href
    : '../../cli/tv-inspector.mjs'
);
const appId = 'com.example.smoke';
const old = args[0];
const executable =
  old ?? (await import('playwright')).chromium.executablePath();

// The app's page: a line at start, a line after the client has connected,
// and an uncaught error. ES5, so Chromium 38 runs it.
const page = `<!doctype html><title>smoke</title>
<body style="background:#204080">
<script>
console.log('boot', 1);
setInterval(function () { console.log('hello-tv', { n: 2 }); }, 200);
setTimeout(function () { throw new Error('smoke-error'); }, 400);
</script>`;
const app = http.createServer((request, response) => {
  if (request.url?.startsWith('/' + appId + '/index.html'))
    response.writeHead(200, { 'content-type': 'text/html' }).end(page);
  else response.writeHead(404).end();
});
await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
const reserve = net.createServer();
await new Promise((resolve) => reserve.listen(0, '127.0.0.1', resolve));
const port = /** @type {net.AddressInfo} */ (reserve.address()).port;
await new Promise((resolve) => reserve.close(resolve));
const profile = await mkdtemp(path.join(os.tmpdir(), 'solid-inspector-'));
const url = `http://127.0.0.1:${/** @type {net.AddressInfo} */ (app.address()).port}/${appId}/index.html`;
const browser = spawn(
  executable,
  [
    ...(old ? ['--disable-gpu'] : ['--headless=new']),
    '--no-sandbox',
    '--no-first-run',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-extensions',
    '--window-size=640,360',
    '--user-data-dir=' + profile,
    '--remote-debugging-port=' + port,
    url,
  ],
  { stdio: 'ignore' },
);
const origin = `http://127.0.0.1:${port}`;
try {
  // The endpoint lists the page once it has loaded.
  const end = Date.now() + 30_000;
  for (;;) {
    assert.ok(browser.exitCode === null, 'Chromium exited');
    assert.ok(Date.now() < end, 'no page on the inspector');
    const pages = await fetch(origin + '/json/list')
      .then((r) => r.json())
      .catch(() => []);
    if (pages.some((p) => String(p.url).includes(appId))) break;
    await wait(100);
  }

  const lines = [];
  // Stopped once both lines have arrived, or after 20 s.
  const stop = new AbortController();
  const limit = setTimeout(() => stop.abort('timeout'), 20_000);
  // As on webOS, the page is found by the app's id.
  const ended = await logs(origin, {
    appId,
    appOnly: false,
    out(line) {
      lines.push(line);
      if (
        lines.some((l) => /^log +hello-tv/.test(l)) &&
        lines.some((l) => /smoke-error/.test(l))
      )
        stop.abort('seen');
    },
    signal: stop.signal,
  });
  clearTimeout(limit);
  assert.equal(ended, 'stopped');
  const hello = lines.find((l) => /^log +hello-tv/.test(l));
  assert.ok(hello, 'no hello-tv line in:\n' + lines.join('\n'));
  // Every argument of the call, an object by its preview.
  assert.equal(hello.replace(/ +/, ' '), 'log hello-tv {n: 2}');
  assert.ok(
    lines.some((l) => /^error +.*smoke-error/.test(l)),
    'no uncaught error in:\n' + lines.join('\n'),
  );
  console.log(lines.join('\n'));

  const png = Buffer.from(
    await screenshot(origin, {
      appId,
      appOnly: false,
      signal: new AbortController().signal,
    }),
  );
  assert.equal(
    png.subarray(0, 8).toString('hex'),
    '89504e470d0a1a0a',
    'not a PNG',
  );
  // An image of the page, not an empty one.
  assert.ok(png.length > 100, `PNG of ${png.length} bytes`);
  console.log(`screenshot: a PNG of ${png.length} bytes`);
  console.log(
    `tv-inspector smoke passed on ${old ? 'Chromium 38' : 'Chromium'}`,
  );
} finally {
  browser.kill();
  app.close();
  await new Promise((resolve) => browser.once('exit', resolve));
  await rm(profile, { recursive: true, force: true });
}
