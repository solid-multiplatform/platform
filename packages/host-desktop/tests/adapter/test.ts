// The platform adapter on its own, in the runtime without a window: local
// files in each form the renderer asks for, the image paths, and what must
// fail. run.mjs puts the fixtures next to the bundle.
import { DesktopPlatform } from '../../src/platform';

const platform = new DesktopPlatform();
const failures: string[] = [];

function check(name: string, ok: boolean, detail?: unknown): void {
  if (!ok)
    failures.push(detail === undefined ? name : `${name}: ${String(detail)}`);
}

async function rejects(
  name: string,
  pattern: RegExp,
  action: () => Promise<unknown>,
  fields?: Record<string, unknown>,
): Promise<void> {
  try {
    await action();
    failures.push(`${name}: did not reject`);
  } catch (error) {
    check(
      name,
      pattern.test(String((error as Error).message)),
      (error as Error).message,
    );
    for (const [key, value] of Object.entries(fields ?? {})) {
      const actual = (error as unknown as Record<string, unknown>)[key];
      check(`${name}: ${key}`, actual === value, `${String(actual)}`);
    }
  }
}

/** A cancellation token as the renderer makes one. */
const loadSignal = (): { aborted: boolean; onabort: (() => void) | null } => ({
  aborted: false,
  onabort: null,
});

interface Pixels {
  width: number;
  height: number;
  data: Uint8Array;
}
const rgba = (image: Pixels, x: number, y: number): string =>
  Array.from(
    image.data.subarray(
      (y * image.width + x) * 4,
      (y * image.width + x) * 4 + 4,
    ),
  ).join();

async function run(): Promise<void> {
  // Files: a path relative to the app, an absolute path and a file: URL
  // name the same file.
  const expected = JSON.stringify({ greeting: 'héllo wörld', list: [1, 2, 3] });
  const relative = await platform.fetch('fixtures/data.json', 'json');
  check(
    'json, relative path',
    JSON.stringify(relative) === expected,
    JSON.stringify(relative),
  );
  const absolute = await platform.fetch(
    `${__solid.appDir}/fixtures/data.json`,
    'json',
  );
  check('json, absolute path', JSON.stringify(absolute) === expected);
  const url = await platform.fetch(
    `file://${__solid.appDir}/fixtures/with%20space.json`,
    'json',
  );
  check('json, file: URL with an escape', JSON.stringify(url) === expected);

  const buffer = (await platform.fetch(
    'fixtures/colours.png',
    'arraybuffer',
  )) as ArrayBuffer;
  check(
    'arraybuffer',
    buffer instanceof ArrayBuffer && buffer.byteLength === 87,
    buffer.byteLength,
  );
  const blob = (await platform.fetch('fixtures/colours.png', 'blob')) as Blob;
  check(
    'blob is a Blob',
    blob instanceof Blob && blob.size === 87 && blob.type === 'image/png',
    `${blob.size} ${blob.type}`,
  );
  const copy = await blob.arrayBuffer();
  check(
    'blob.arrayBuffer',
    copy.byteLength === 87 && new Uint8Array(copy)[1] === 0x50,
  );

  // Failures as the renderer's image contract names them: a missing file
  // as a 404.
  await rejects(
    'a missing file',
    /Cannot read .*missing\.png/,
    () => platform.fetch('fixtures/missing.png', 'blob'),
    { reason: 'http', status: 404 },
  );
  await rejects('a missing JSON file', /Cannot read/, () =>
    platform.fetch('fixtures/missing.json', 'json'),
  );
  await rejects('JSON that is not JSON', /JSON/, () =>
    platform.fetch('fixtures/colours.webp.txt', 'json'),
  );
  // http(s) URLs are loaded too (tests/host, against a local server); any
  // other scheme is refused by name.
  await rejects(
    'a scheme that is not loaded',
    /only files and http\(s\) URLs are implemented/,
    () => platform.fetch('ftp://example.com/a.png', 'blob'),
    { reason: 'unsupported' },
  );

  // Images: colours.png is 4 x 2; its fourth pixel is half-transparent red.
  const premultiplied = (await platform.createImageBitmap(
    blob,
  )) as unknown as Pixels;
  check('decode size', premultiplied.width === 4 && premultiplied.height === 2);
  check(
    'decode premultiplies by default',
    rgba(premultiplied, 3, 0) === '128,0,0,128',
    rgba(premultiplied, 3, 0),
  );
  const straight = (await platform.createImageBitmap(blob, {
    premultiplyAlpha: 'none',
  })) as unknown as Pixels;
  check(
    'decode, straight alpha',
    rgba(straight, 3, 0) === '255,0,0,128',
    rgba(straight, 3, 0),
  );
  const cropped = (await platform.createImageBitmap(blob, 1, 0, 2, 1, {
    premultiplyAlpha: 'none',
  })) as unknown as Pixels;
  check(
    'decode, cropped',
    cropped.width === 2 &&
      cropped.height === 1 &&
      rgba(cropped, 0, 0) === '0,255,0,255' &&
      rgba(cropped, 1, 0) === '0,0,255,255',
  );
  const webp = (await platform.createImageBitmap(
    (await platform.fetch('fixtures/colours.webp', 'blob')) as Blob,
  )) as unknown as Pixels;
  check('decode, WebP', rgba(webp, 2, 1) === '255,255,0,255', rgba(webp, 2, 1));
  const jpeg = (await platform.createImageBitmap(
    (await platform.fetch('fixtures/blocks.jpg', 'blob')) as Blob,
  )) as unknown as Pixels;
  check('decode, JPEG', jpeg.width === 16 && jpeg.height === 8);
  await rejects(
    'a source that is no Blob',
    /only a Blob source or an image it made is implemented/,
    () => platform.createImageBitmap({} as ImageBitmapSource),
  );
  // An image it made is a source too: the renderer decodes a JPEG tagged
  // with an orientation of 5 to 8 at its own size, then resizes that
  // image (images design 4.6, R11). It keeps its alpha unless asked, and
  // the image it came from stays open.
  const fromImage = (await platform.createImageBitmap(
    premultiplied as unknown as ImageBitmap,
    { resizeWidth: 8, resizeQuality: 'pixelated' },
  )) as unknown as Pixels;
  check(
    'an image resized',
    fromImage.width === 8 &&
      fromImage.height === 4 &&
      rgba(fromImage, 0, 0) === '255,0,0,255' &&
      rgba(fromImage, 7, 0) === '128,0,0,128' &&
      premultiplied.data.length === 32,
    `${fromImage.width} x ${fromImage.height} ${rgba(fromImage, 7, 0)}, the source ${premultiplied.data.length} bytes`,
  );
  const unmultiplied = (await platform.createImageBitmap(
    premultiplied as unknown as ImageBitmap,
    2,
    0,
    2,
    1,
    { premultiplyAlpha: 'none' },
  )) as unknown as Pixels;
  check(
    'an image cropped, straight alpha asked',
    unmultiplied.width === 2 && rgba(unmultiplied, 1, 0) === '255,0,0,128',
    rgba(unmultiplied, 1, 0),
  );
  const multiplied = (await platform.createImageBitmap(
    straight as unknown as ImageBitmap,
    { premultiplyAlpha: 'premultiply', imageOrientation: 'flipY' },
  )) as unknown as Pixels;
  check(
    'a straight image premultiplied and flipped',
    rgba(multiplied, 3, 1) === '128,0,0,128' &&
      rgba(multiplied, 2, 0) === '255,255,0,255',
    `${rgba(multiplied, 3, 1)} ${rgba(multiplied, 2, 0)}`,
  );
  // Resized from 3000 x 2000 to 300 x 200 and then to 30 x 20: the
  // quadrants stay where they were.
  const quadrantsAtSource = (await platform.createImageBitmap(
    (await platform.fetch('fixtures/quadrants.png', 'blob')) as Blob,
    { resizeWidth: 300 },
  )) as unknown as Pixels;
  const twice = (await platform.createImageBitmap(
    quadrantsAtSource as unknown as ImageBitmap,
    { resizeWidth: 30, resizeHeight: 20, resizeQuality: 'medium' },
  )) as unknown as Pixels;
  (quadrantsAtSource as unknown as ImageBitmap).close();
  check(
    'an image resized again',
    twice.width === 30 &&
      twice.height === 20 &&
      rgba(twice, 5, 5) === '255,0,0,255' &&
      rgba(twice, 25, 15) === '255,255,255,255',
    `${twice.width} x ${twice.height} ${rgba(twice, 5, 5)} ${rgba(twice, 25, 15)}`,
  );
  await rejects(
    'a closed image',
    /closed/,
    () =>
      platform.createImageBitmap(quadrantsAtSource as unknown as ImageBitmap),
    { name: 'InvalidStateError' },
  );
  await rejects(
    'bytes that are no image',
    /Cannot decode the image/,
    () => platform.createImageBitmap(new Blob([new Uint8Array(16)])),
    { reason: 'decode' },
  );

  // Decoding at a size: quadrants.png is 3000 x 2000, red, green above
  // blue, white.
  const quadrants = (await platform.fetch(
    'fixtures/quadrants.png',
    'blob',
  )) as Blob;
  const resized = (await platform.createImageBitmap(quadrants, {
    resizeWidth: 300,
  })) as unknown as Pixels;
  check(
    'resizeWidth alone keeps the proportions',
    resized.width === 300 && resized.height === 200,
    `${resized.width} x ${resized.height}`,
  );
  check(
    'a resized image keeps its content',
    rgba(resized, 70, 45) === '255,0,0,255' &&
      rgba(resized, 230, 155) === '255,255,255,255',
    `${rgba(resized, 70, 45)} ${rgba(resized, 230, 155)}`,
  );
  // The source rectangle, in source pixels, is cut first; drawn leftwards
  // it is the same rectangle.
  for (const [name, x, w] of [
    ['crop then resize', 1000, 1000],
    ['a rectangle drawn leftwards', 2000, -1000],
  ] as const) {
    const part = (await platform.createImageBitmap(quadrants, x, 0, w, 1000, {
      resizeWidth: 100,
      resizeHeight: 50,
      resizeQuality: 'medium',
      premultiplyAlpha: 'premultiply',
      colorSpaceConversion: 'none',
      imageOrientation: 'none',
    })) as unknown as Pixels;
    check(
      name,
      part.width === 100 &&
        part.height === 50 &&
        rgba(part, 20, 25) === '255,0,0,255' &&
        rgba(part, 80, 25) === '0,255,0,255',
      `${part.width} x ${part.height} ${rgba(part, 20, 25)} ${rgba(part, 80, 25)}`,
    );
  }
  // What the renderer's startup probe asks (images design 4.6): 2 x 2 to 1.
  const probe = (await platform.createImageBitmap(blob, {
    resizeWidth: 1,
    resizeHeight: 1,
  })) as unknown as Pixels;
  check('a resize to 1 x 1', probe.width === 1 && probe.height === 1);
  await rejects(
    'a resize side of 0',
    /resizeWidth is 0/,
    () => platform.createImageBitmap(blob, { resizeWidth: 0 }),
    { name: 'InvalidStateError' },
  );
  await rejects(
    'a negative resize side',
    /resizeHeight must be a number/,
    () => platform.createImageBitmap(blob, { resizeHeight: -1 }),
    { name: 'TypeError' },
  );
  await rejects(
    'a resizeQuality that is none of them',
    /resizeQuality/,
    () =>
      platform.createImageBitmap(blob, {
        resizeQuality: 'best' as ResizeQuality,
      }),
    { name: 'TypeError' },
  );
  await rejects(
    'a source rectangle with no area',
    /no area/,
    () => platform.createImageBitmap(blob, 0, 0, 0, 2),
    { name: 'RangeError' },
  );
  // flipY: the bottom row first.
  const flipped = (await platform.createImageBitmap(blob, {
    imageOrientation: 'flipY',
    premultiplyAlpha: 'none',
  })) as unknown as Pixels;
  check(
    'flipY',
    rgba(flipped, 0, 0) === '255,255,255,255' &&
      rgba(flipped, 0, 1) === '255,0,0,255',
    `${rgba(flipped, 0, 0)} ${rgba(flipped, 0, 1)}`,
  );
  // EXIF orientation 6: from the image by default, not with 'none', which
  // is what the renderer asks for.
  const tagged = (await platform.fetch(
    'fixtures/orientation-6.jpg',
    'blob',
  )) as Blob;
  const oriented = (await platform.createImageBitmap(
    tagged,
  )) as unknown as Pixels;
  const stored = (await platform.createImageBitmap(tagged, {
    imageOrientation: 'none',
  })) as unknown as Pixels;
  check(
    'EXIF orientation',
    oriented.width === 8 &&
      oriented.height === 16 &&
      stored.width === 16 &&
      stored.height === 8,
    `${oriented.width} x ${oriented.height}, ${stored.width} x ${stored.height}`,
  );
  const gif = (await platform.fetch('fixtures/two-frames.gif', 'blob')) as Blob;
  const frame = (await platform.createImageBitmap(gif)) as unknown as Pixels;
  check(
    'GIF, its first frame',
    gif.type === 'image/gif' && rgba(frame, 1, 1) === '255,0,0,255',
    `${gif.type} ${rgba(frame, 1, 1)}`,
  );

  // Cancelling (the renderer's LoadSignal): a signal aborted already stops
  // the load at once; one aborted while the image decodes stops the decode.
  const early = loadSignal();
  early.aborted = true;
  await rejects(
    'a load cancelled before it starts',
    /cancelled/,
    () => platform.fetch('fixtures/colours.png', 'blob', { signal: early }),
    { name: 'AbortError' },
  );
  const late = loadSignal();
  const big = (await platform.fetch('fixtures/solid-4096.png', 'blob', {
    signal: late,
  })) as Blob;
  check('the fetch lets go of the signal', late.onabort === null);
  let decodedAnyway = false;
  const decoding = platform.createImageBitmap(big).then(
    (image) => {
      decodedAnyway = true;
      return image;
    },
    (error: Error) => error,
  );
  check('the decode holds the signal', typeof late.onabort === 'function');
  late.onabort!();
  late.aborted = true;
  const outcome = await decoding;
  check(
    'a decode cancelled while it runs rejects with an AbortError',
    !decodedAnyway && (outcome as Error).name === 'AbortError',
    String(outcome),
  );
  await rejects(
    'a Blob of a cancelled load does not decode',
    /cancelled/,
    () => platform.createImageBitmap(big),
    { name: 'AbortError' },
  );
  // The renderer's two steps for a JPEG tagged 5 to 8: the image decoded,
  // then resized. The load's signal stops the second step too.
  const turning = loadSignal();
  const whole = await platform.createImageBitmap(
    (await platform.fetch('fixtures/orientation-6.jpg', 'blob', {
      signal: turning,
    })) as Blob,
  );
  const shrinking = platform.createImageBitmap(whole, { resizeWidth: 2 }).then(
    () => 'an image',
    (error: Error) => error.name,
  );
  check('the resize holds the signal', typeof turning.onabort === 'function');
  turning.onabort?.();
  turning.aborted = true;
  const shrunk = await shrinking;
  check('a resize cancelled with its load', shrunk === 'AbortError', shrunk);
  whole.close();
  // Nothing comes later from the cancelled decode.
  await new Promise<void>((resolve) => setTimeout(resolve, 300));
  check('no image after the cancel', !decodedAnyway);

  // The <img> path: loads its src, then is an image source with straight alpha.
  const image = platform.createImage() as unknown as Pixels & HTMLImageElement;
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('the image failed to load'));
    image.src = 'fixtures/colours.png';
  });
  check(
    'image element',
    image.width === 4 &&
      image.height === 2 &&
      rgba(image, 3, 0) === '255,0,0,128',
  );
  const broken = platform.createImage();
  const failed = await new Promise<boolean>((resolve) => {
    broken.onload = () => resolve(false);
    broken.onerror = () => resolve(true);
    broken.src = 'fixtures/missing.png';
  });
  check('image element reports a failed load', failed);

  // The Blob the renderer builds from a data URI.
  const joined = new Blob(
    [new Uint8Array([1, 2]), new Uint8Array([3]).buffer],
    { type: 'x/y' },
  );
  check(
    'Blob from parts',
    joined.size === 3 &&
      joined.type === 'x/y' &&
      new Uint8Array(await joined.arrayBuffer())[2] === 3,
  );
  try {
    new Blob(['text']);
    failures.push('Blob from text: did not throw');
  } catch (error) {
    check(
      'Blob from text',
      /only ArrayBuffer, typed array and Blob parts/.test(
        (error as Error).message,
      ),
      (error as Error).message,
    );
  }

  check('no script workers', platform.createWorker('') === null);
  check('never hidden', platform.hidden() === false);

  // The frame loop takes back the timer it armed for an animation's delay:
  // a cancelled one never runs, so it wakes nothing.
  let cancelledRan = false;
  let keptRan = false;
  const cancelled = platform.setTimeout(() => {
    cancelledRan = true;
  }, 5);
  platform.setTimeout(() => {
    keptRan = true;
  }, 5);
  platform.clearTimeout(cancelled);
  await new Promise<void>((resolve) => setTimeout(resolve, 30));
  check('a cleared timer does not run', !cancelledRan);
  check('a timer runs', keptRan);
}

run()
  .catch((error) => failures.push(`threw: ${(error as Error).stack}`))
  .then(() => {
    for (const failure of failures) console.log('FAILED', failure);
    console.log(
      'adapter:',
      failures.length === 0 ? 'ok' : `${failures.length} failed`,
    );
    __solid.exit(failures.length === 0 ? 0 : 1);
  });
