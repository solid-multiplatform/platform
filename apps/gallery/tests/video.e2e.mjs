// The gallery's Watch screen in a real browser, from the built bundle: the
// one `<Video>` plays with sound, is seen through the scene, and enters and
// leaves picture-in-picture through the app's own buttons.
//
//   node tests/video.e2e.mjs [dist/web]
//
// Not checked: playback while the page is in the background. A browser
// driven by Playwright never reports a page hidden (headless shell, new
// headless and headed under Xvfb were tried, with tabs and with a minimized
// window), so there is nothing to observe.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const root = path.resolve(process.argv[2] ?? 'dist/web');
const contentTypes = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.png': 'image/png',
  '.webm': 'video/webm',
};
const server = createServer(async (request, response) => {
  const name = new URL(request.url, 'http://localhost').pathname;
  const file = path.resolve(root, '.' + (name === '/' ? '/index.html' : name));
  if (!file.startsWith(root + path.sep)) return response.writeHead(404).end();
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
const origin = 'http://127.0.0.1:' + server.address().port;
console.log(`serving ${root} at ${origin}`);

const browser = await chromium.launch({
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const errors = [];
let failed = false;
try {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
  });
  const page = await context.newPage();
  page.on('pageerror', (error) => errors.push(String(error)));

  /**
   * Activates a scene button as a person with a keyboard does: focus on its
   * element in the ARIA mirror, then a real Enter. A real key is a user's
   * gesture, which sound and picture-in-picture both need. The mirror
   * rebuilds an element when its node changes, which can take the focus
   * away between the two steps, so the press is repeated until `done`.
   */
  const press = async (name, done) => {
    for (let attempt = 0; ; attempt++) {
      const button = page.getByRole('button', { name, exact: true });
      await button.waitFor({ state: 'attached', timeout: 10000 });
      await button.focus();
      await page.keyboard.press('Enter');
      const end = Date.now() + 4000;
      while (Date.now() < end) {
        if (await done()) return;
        await page.waitForTimeout(100);
      }
      if (attempt === 2) throw new Error('pressing ' + name + ' did nothing');
    }
  };
  const has = (name) => async () =>
    (await page.getByRole('button', { name, exact: true }).count()) > 0;
  const video = () =>
    page.evaluate(() => {
      const element = document.querySelector('video');
      if (!element) return null;
      const box = element.getBoundingClientRect();
      return {
        time: element.currentTime,
        paused: element.paused,
        muted: element.muted,
        width: element.videoWidth,
        pip: document.pictureInPictureElement === element,
        box: { x: box.x, y: box.y, width: box.width, height: box.height },
      };
    });
  const until = async (check, what, ms = 10000) => {
    const end = Date.now() + ms;
    for (;;) {
      const value = await check();
      if (value) return value;
      if (Date.now() > end) throw new Error('never: ' + what);
      await page.waitForTimeout(100);
    }
  };

  await page.goto(origin);
  await page.locator('canvas').first().waitFor();
  // The library has a Play button of its own: the Watch screen is there
  // when a control that only it has is, once the engine has loaded.
  await press('Watch', has('Picture in picture'));

  // Play, with sound: the press is the gesture a browser asks for.
  await press('Play', has('Pause'));
  const playing = await until(async () => {
    const now = await video();
    return now && !now.paused && now.time > 0.5 ? now : null;
  }, 'the clip playing');
  assert.equal(playing.muted, false, 'plays with sound');
  assert.equal(playing.width, 640, 'the clip is the one decoded');
  console.log(`ok  plays: ${playing.time.toFixed(2)} s in, with sound`);

  // Seen through the scene. The clip is light across its middle and the
  // app's background is nearly black, so a light pixel in the middle of the
  // video's box is the clip. The scene's canvas covers the whole page.
  const shot = await page.screenshot();
  const centre = {
    x: Math.round(playing.box.x + playing.box.width / 2),
    y: Math.round(playing.box.y + playing.box.height / 2),
  };
  const reader = await context.newPage();
  const pixels = await reader.evaluate(
    async ({ data, points }) => {
      const image = new Image();
      image.src = 'data:image/png;base64,' + data;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0);
      return points.map(({ x, y }) => [
        ...context.getImageData(x, y, 1, 1).data,
      ]);
    },
    {
      data: shot.toString('base64'),
      points: [centre, { x: 1270, y: 10 }],
    },
  );
  await reader.close();
  await page.bringToFront();
  const light = ([r, g, b]) => (r + g + b) / 3;
  assert.ok(
    light(pixels[0]) > 120,
    `the clip shows through the scene: ${pixels[0]}`,
  );
  assert.ok(light(pixels[1]) < 40, `the scene around it: ${pixels[1]}`);
  console.log(`ok  seen through the scene: ${pixels[0].slice(0, 3)}`);

  // Picture-in-picture and back, through the app's own button.
  await press('Picture in picture', async () => (await video()).pip);
  await press('Back to the page', async () => !(await video()).pip);
  await until(has('Picture in picture'), 'the button back');
  console.log('ok  picture-in-picture: entered and left');

  assert.deepEqual(errors, [], 'page errors');
  await context.close();
} catch (error) {
  failed = true;
  console.error(error);
  if (errors.length) console.error('page errors:', errors);
} finally {
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
