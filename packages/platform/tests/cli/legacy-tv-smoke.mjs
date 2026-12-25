// Chromium 38 speaks DevTools protocol 1.1 and predates Playwright. Serve
// the built files on loopback, check that the scene drew and press the
// starter's real plugin button.
//
//   legacy-tv-smoke.mjs <chrome> <dir> [--webgl] [--font <family>]
//
// --webgl: the build draws with WebGL (a TV build at the webOS 3 floor), so
// the GPU process is on and the check reads a screenshot. Where this Chromium
// offers no WebGL the check proves only that the bundle parsed and its host
// started the renderer, and says so. --font: the app's font file is loaded
// under that family (a Canvas 2D build).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const [, , executable, directory, ...flags] = process.argv;
const webgl = flags.includes('--webgl');
const font = flags.includes('--font')
  ? flags[flags.indexOf('--font') + 1]
  : undefined;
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
      '.ttf': 'font/ttf',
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
    // Chromium 38 lists the X server's software GL; WebGL needs it.
    ...(webgl ? ['--ignore-gpu-blacklist'] : ['--disable-gpu']),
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
    ) {
      // An uncaught error's text is generic; its value says what it was.
      const { text, parameters = [] } = message.params.message;
      errors.push(
        [text, ...parameters.slice(1).map((p) => p.description ?? p.value)].join(
          ' ',
        ),
      );
    }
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
  // The canvas's box once its 2D context shows a drawn pixel.
  const paintedCanvas = () =>
    evaluate(
      '(function(){var c=document.querySelector("canvas");if(!c||!c.width)return null;var p=c.getContext("2d");if(!p||!p.getImageData(c.width/2,c.height/2,1,1).data[3])return null;var r=c.getBoundingClientRect();return {x:r.left,y:r.top,w:r.width,h:r.height};}())',
    );
  // A WebGL canvas keeps no frame to read back: a screenshot is read
  // instead, and the canvas's box returned once it shows more than the
  // colour of its corner (the stage): the starter's buttons and text.
  const paintedWebGL = async () => {
    if (!(await evaluate('!!document.querySelector("canvas")'))) return null;
    const { data } = await send('Page.captureScreenshot');
    await evaluate(
      `(function(){window.__lit=null;var r=document.querySelector("canvas").getBoundingClientRect();var i=new Image();i.onload=function(){var s=document.createElement("canvas");s.width=i.width;s.height=i.height;var g=s.getContext("2d");g.drawImage(i,0,0);var d=g.getImageData(Math.round(r.left),Math.round(r.top),Math.round(r.width),Math.round(r.height)).data;var n=0;for(var k=0;k<d.length;k+=4)if(Math.abs(d[k]-d[0])>32||Math.abs(d[k+1]-d[1])>32||Math.abs(d[k+2]-d[2])>32)n++;window.__lit={n:n,x:r.left,y:r.top,w:r.width,h:r.height};};i.src="data:image/png;base64,${data}";}())`,
    );
    const lit = await until(() => evaluate('window.__lit'), 'the screenshot');
    return lit.n > 1000 ? lit : null;
  };
  const noContext = /Unable to create WebGL context/;
  const hasWebGL = await evaluate(
    '(function(){var c=document.createElement("canvas");return !!(c.getContext("webgl")||c.getContext("experimental-webgl"));}())',
  );
  if (webgl && !hasWebGL) {
    // The bundle ran as far as the renderer: the host asked for a context.
    await until(
      () => errors.some((error) => noContext.test(error)),
      'the host to start the WebGL renderer',
    );
    assert.deepEqual(
      errors.filter((error) => !noContext.test(error)),
      [],
    );
    console.log(
      'Chromium 38.0.2125.0 parsed the WebGL build and its host started the renderer. This Chromium offers no WebGL here: nothing was drawn or pressed.',
    );
  } else {
    await until(
      webgl ? paintedWebGL : paintedCanvas,
      webgl ? 'a painted WebGL scene' : 'a painted Canvas 2D scene',
    );
    // The plugin's button, found as browser-smoke.mjs finds it: the lowest
    // band of drawn pixels in a screenshot's column 40 stage units inside the
    // 96-unit overscan floor, once three bands (title, counter, plugin) hold
    // still. In page pixels.
    let previous;
    const button = await until(async () => {
      const { data } = await send('Page.captureScreenshot');
      await evaluate(
        `(function(){window.__bands=null;var r=document.querySelector("canvas").getBoundingClientRect();var i=new Image();i.onload=function(){var s=document.createElement("canvas");s.width=i.width;s.height=i.height;var g=s.getContext("2d");g.drawImage(i,0,0);var ratio=i.width/innerWidth;var x=Math.round((r.left+136*r.width/1920)*ratio);var top=Math.ceil(r.top*ratio);var h=Math.floor(r.height*ratio);var d=g.getImageData(x,top,1,h).data;var b=[];var start=-1;for(var y=0;y<=h;y++){var on=y<h&&(Math.abs(d[y*4]-d[0])>12||Math.abs(d[y*4+1]-d[1])>12||Math.abs(d[y*4+2]-d[2])>12);if(on){if(start<0)start=y;}else if(start>=0){b.push([start,y]);start=-1;}}var last=b[b.length-1];window.__bands={n:b.length,x:x/ratio,y:last?(top+(last[0]+last[1])/2)/ratio:null};};i.src="data:image/png;base64,${data}";}())`,
      );
      const found = await until(
        () => evaluate('window.__bands'),
        'the screenshot',
      );
      const still = found.n >= 3 && previous?.y === found.y;
      previous = found;
      return still && found;
    }, "the starter's plugin button");
    await until(async () => {
      const position = {
        x: button.x,
        y: button.y,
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
    if (font)
      // A face of that family has loaded, and text in it needs no other.
      await until(
        () =>
          evaluate(
            `(function(){var loaded=false;document.fonts.forEach(function(face){if(face.family.replace(/["']/g,'')===${JSON.stringify(font)}&&face.status==='loaded')loaded=true;});return loaded&&document.fonts.check(${JSON.stringify('20px ' + font)});}())`,
          ),
        `the ${font} font to load`,
      );
    assert.deepEqual(errors, []);
    console.log(
      `Chromium 38.0.2125.0 painted the ${webgl ? 'WebGL' : 'Canvas 2D'} scene${font ? ` in ${font}` : ''} and activated the greeting plugin.`,
    );
  }
} finally {
  socket?.close();
  browser.kill('SIGTERM');
  await exit;
  await new Promise((resolve) => app.close(resolve));
  await rm(profile, { recursive: true, force: true });
}
