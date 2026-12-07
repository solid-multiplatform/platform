// Chromium 38 speaks DevTools protocol 1.1 and predates Playwright. Serve
// the built files on loopback and press the starter's real plugin button.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const [, , executable, directory] = process.argv;
const root = path.resolve(directory);
const profile = await mkdtemp(path.join(os.tmpdir(), 'solid-tv38-'));
const app = http.createServer(async (request, response) => {
  try {
    const name = new URL(request.url, 'http://localhost').pathname;
    if (name === '/favicon.ico') {
      response.writeHead(204).end();
      return;
    }
    const file = path.resolve(
      root,
      '.' + (name === '/' ? '/index.html' : decodeURIComponent(name)),
    );
    if (!file.startsWith(root + path.sep)) throw Error('outside root');
    const type = {
      '.html': 'text/html',
      '.js': 'text/javascript',
      '.json': 'application/json',
      '.png': 'image/png',
    }[path.extname(file)];
    const bytes = await readFile(file);
    response
      .writeHead(200, { 'content-type': type ?? 'application/octet-stream' })
      .end(bytes);
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
const reserve = net.createServer();
await new Promise((resolve) => reserve.listen(0, '127.0.0.1', resolve));
const port = reserve.address().port;
await new Promise((resolve) => reserve.close(resolve));
const browser = spawn(
  executable,
  [
    '--no-sandbox',
    '--disable-gpu',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-extensions',
    '--no-first-run',
    '--window-size=1280,720',
    '--user-data-dir=' + profile,
    '--remote-debugging-port=' + port,
    'about:blank',
  ],
  { stdio: 'ignore' },
);
const exit = once(browser, 'exit');
let socket;
const errors = [];
async function until(read, label) {
  const end = Date.now() + 30000;
  do {
    if (browser.exitCode !== null || browser.signalCode !== null)
      throw Error('Chromium exited before ' + label);
    const value = await read();
    if (value) return value;
    await wait(100);
  } while (Date.now() < end);
  throw Error('Timed out waiting for ' + label + '; ' + errors.join('\n'));
}
try {
  const target = await until(async () => {
    try {
      return (
        await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()
      ).find((x) => x.type === 'page');
    } catch {
      return null;
    }
  }, 'a browser page');
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await once(socket, 'open');
  const pending = new Map();
  let next = 0;
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) pending.get(message.id)?.(message);
    if (
      message.method === 'Console.messageAdded' &&
      message.params.message.level === 'error'
    )
      errors.push(message.params.message.text);
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++next;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(Error('No reply to ' + method));
      }, 10000);
      pending.set(id, (message) => {
        pending.delete(id);
        clearTimeout(timer);
        message.error
          ? reject(Error(message.error.message))
          : resolve(message.result);
      });
      socket.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) =>
    (await send('Runtime.evaluate', { expression, returnByValue: true })).result
      ?.value;
  await send('Console.enable');
  await send('Page.navigate', {
    url: 'http://127.0.0.1:' + app.address().port + '/',
  });
  const rect = await until(
    () =>
      evaluate(
        '(function(){var c=document.querySelector("canvas");if(!c||!c.width)return null;var p=c.getContext("2d");if(!p||!p.getImageData(c.width/2,c.height/2,1,1).data[3])return null;var r=c.getBoundingClientRect();return {x:r.left,y:r.top,w:r.width,h:r.height};}())',
      ),
    'a painted Canvas 2D scene',
  );
  await until(async () => {
    const position = {
      x: rect.x + (80 * rect.w) / 1920,
      y: rect.y + (200 * rect.h) / 1080,
      button: 'left',
      clickCount: 1,
    };
    await send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      ...position,
    });
    await send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      ...position,
    });
    return (
      (await evaluate('document.documentElement.dataset.pluginResult')) ===
      'greeting'
    );
  }, 'the rendered plugin button to activate');
  assert.deepEqual(errors, []);
  console.log(
    'Chromium 38.0.2125.0 painted the legacy canvas and activated the greeting plugin.',
  );
} finally {
  socket?.close();
  browser.kill('SIGTERM');
  await exit;
  await new Promise((resolve) => app.close(resolve));
  await rm(profile, { recursive: true, force: true });
}
