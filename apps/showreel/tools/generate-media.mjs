// Makes Showreel's bundled media (design 8.2) and checks it.
//
//   node tools/generate-media.mjs           draw every picture, encode the clips, check
//   node tools/generate-media.mjs --check   check what is committed; exit 1 on a problem
//
// Drawing: Playwright's Chromium (the app's dev dependency) loads
// tools/art/art.js and draws each picture of src/data/art.ts at each of its
// widths on an OffscreenCanvas (JPEG at quality 0.8, or PNG with alpha). The
// clips are 8 s at 640x360 drawn by the same module and encoded by ffmpeg
// (the commands are in assets/media/README.md). The outputs are committed;
// a build never runs this, and nothing checks encoder bytes, only what the
// manifest promises: every file there with its dimensions, every key colour
// at luminance 0.12-0.25, and the folder within its budget.
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { crc32, deflateSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const app = path.resolve(here, '..');
export const mediaDir = path.join(app, 'assets/media');

/** Art and clips together (design 8.2): 2.5 MiB. */
export const BUDGET_BYTES = 2.5 * 1024 * 1024;
export const KEY_LUMINANCE = [0.12, 0.25];
export const CLIP = { width: 640, height: 360, fps: 24, seconds: 8 };

/** The pixel size of a PNG (IHDR) or a JPEG (its SOF marker). */
export function imageSize(bytes) {
  if (bytes.length > 24 && bytes.toString('latin1', 1, 4) === 'PNG')
    return {
      format: 'png',
      width: bytes.readUInt32BE(16),
      height: bytes.readUInt32BE(20),
    };
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let at = 2;
    while (at + 9 < bytes.length) {
      if (bytes[at] !== 0xff) return undefined;
      const marker = bytes[at + 1];
      // SOF0-SOF15, except DHT (C4), JPG (C8) and DAC (CC).
      if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc
      )
        return {
          format: 'jpg',
          height: bytes.readUInt16BE(at + 5),
          width: bytes.readUInt16BE(at + 7),
        };
      at += 2 + bytes.readUInt16BE(at + 2);
    }
  }
  return undefined;
}

const channel = (c) => {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
};

/** WCAG relative luminance of 0xRRGGBBAA. */
export function luminance(rgba) {
  return (
    0.2126 * channel((rgba >>> 24) & 255) +
    0.7152 * channel((rgba >>> 16) & 255) +
    0.0722 * channel((rgba >>> 8) & 255)
  );
}

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/** Each row filtered as PNG does, by the filter with the smallest sum. */
function filterRows(pixels, width, height, bpp) {
  const stride = width * bpp;
  const out = Buffer.alloc((stride + 1) * height);
  const row = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const at = y * stride;
    let best = 0;
    let bestSum = Infinity;
    let bestRow;
    for (let filter = 0; filter < 5; filter++) {
      let sum = 0;
      for (let x = 0; x < stride; x++) {
        const raw = pixels[at + x];
        const a = x >= bpp ? pixels[at + x - bpp] : 0;
        const b = y > 0 ? pixels[at + x - stride] : 0;
        const c = x >= bpp && y > 0 ? pixels[at + x - stride - bpp] : 0;
        let predicted = 0;
        if (filter === 1) predicted = a;
        else if (filter === 2) predicted = b;
        else if (filter === 3) predicted = (a + b) >> 1;
        else if (filter === 4) {
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          predicted = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        }
        const value = (raw - predicted) & 255;
        row[x] = value;
        sum += value < 128 ? value : 256 - value;
      }
      if (sum < bestSum) {
        bestSum = sum;
        best = filter;
        bestRow = Buffer.from(row);
      }
    }
    out[y * (stride + 1)] = best;
    bestRow.copy(out, y * (stride + 1) + 1);
  }
  return out;
}

/**
 * RGBA pixels as the smallest PNG this makes: indexed with transparency
 * when the picture has at most 256 colours (a numeral in one colour over
 * nothing), else RGBA; rows filtered, deflated at level 9.
 */
export function encodePng(width, height, rgba) {
  const colours = new Map();
  for (let i = 0; i < rgba.length && colours.size <= 256; i += 4) {
    const value = rgba.readUInt32BE(i);
    if (!colours.has(value)) colours.set(value, colours.size);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  const parts = [];
  let pixels;
  let bpp;
  if (colours.size <= 256) {
    header[9] = 3;
    const plte = Buffer.alloc(colours.size * 3);
    const trns = Buffer.alloc(colours.size);
    for (const [value, index] of colours) {
      plte[index * 3] = value >>> 24;
      plte[index * 3 + 1] = (value >>> 16) & 255;
      plte[index * 3 + 2] = (value >>> 8) & 255;
      trns[index] = value & 255;
    }
    pixels = Buffer.alloc(width * height);
    for (let i = 0; i < pixels.length; i++)
      pixels[i] = colours.get(rgba.readUInt32BE(i * 4));
    bpp = 1;
    parts.push(chunk('PLTE', plte), chunk('tRNS', trns));
  } else {
    header[9] = 6;
    pixels = rgba;
    bpp = 4;
  }
  const data = deflateSync(filterRows(pixels, width, height, bpp), {
    level: 9,
    memLevel: 9,
  });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    ...parts,
    chunk('IDAT', data),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function filesUnder(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name));
}

/**
 * What the committed media promises, checked: the manifest's every picture
 * at every width with its real dimensions, no file it does not list, key
 * luminance in range, both clips, and the folder within its budget.
 */
export function checkMedia(dir = mediaDir) {
  const problems = [];
  const manifestFile = path.join(dir, 'art.json');
  if (!existsSync(manifestFile))
    return { files: 0, bytes: 0, problems: ['no art.json in ' + dir] };
  const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
  if (manifest.v !== 1) problems.push('art.json: v is not 1');
  const listed = new Set();
  for (const [id, entry] of Object.entries(manifest.art ?? {})) {
    const lum = luminance(entry.key);
    if (!(lum >= KEY_LUMINANCE[0] && lum <= KEY_LUMINANCE[1]))
      problems.push(
        `${id}: key luminance ${lum.toFixed(3)} is outside 0.12-0.25`,
      );
    for (const width of entry.widths) {
      const name = `art/${id}-${width}.${entry.format}`;
      listed.add(name);
      const file = path.join(dir, name);
      if (!existsSync(file)) {
        problems.push(`${name}: missing`);
        continue;
      }
      const size = imageSize(readFileSync(file));
      const height = Math.round(width / entry.aspect);
      if (
        size === undefined ||
        size.format !== entry.format ||
        size.width !== width ||
        size.height !== height
      )
        problems.push(
          `${name}: is ${size ? `${size.format} ${size.width}x${size.height}` : 'not an image'}, expected ${entry.format} ${width}x${height}`,
        );
    }
  }
  const artDir = path.join(dir, 'art');
  if (existsSync(artDir))
    for (const file of filesUnder(artDir)) {
      const name = path.relative(dir, file).split(path.sep).join('/');
      if (!listed.has(name)) problems.push(`${name}: not in art.json`);
    }
  for (const clip of ['clip.webm', 'clip.mp4'])
    if (!existsSync(path.join(dir, clip))) problems.push(`${clip}: missing`);
  const all = filesUnder(dir);
  const bytes = all.reduce((sum, file) => sum + statSync(file).size, 0);
  if (bytes > BUDGET_BYTES)
    problems.push(
      `assets/media is ${bytes} bytes, over its budget of ${BUDGET_BYTES}`,
    );
  return { files: all.length, bytes, problems };
}

function report({ files, bytes, problems }) {
  console.log(
    `assets/media: ${files} files, ${bytes} bytes (budget ${BUDGET_BYTES})`,
  );
  for (const problem of problems) console.error('  ' + problem);
  return problems.length === 0;
}

/** The ffmpeg arguments of each clip, as assets/media/README.md records them. */
export function clipCommands(frames, out) {
  const { fps, seconds } = CLIP;
  // A soft two-tone pluck on every second, for a listener and for A/V sync.
  const tone =
    '0.14*sin(2*PI*220*t)*exp(-4*mod(t,1))+0.07*sin(2*PI*330*t)*exp(-4*mod(t,1))';
  const input = [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-framerate',
    String(fps),
    '-i',
    path.join(frames, '%04d.png'),
    '-f',
    'lavfi',
    '-i',
    `aevalsrc=exprs='${tone}|${tone}':s=48000:d=${seconds}`,
    '-t',
    String(seconds),
  ];
  return {
    'clip.webm': [
      ...input,
      ...['-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '44', '-row-mt', '1'],
      ...['-deadline', 'good', '-cpu-used', '2', '-pix_fmt', 'yuv420p'],
      ...['-c:a', 'libopus', '-b:a', '48k', path.join(out, 'clip.webm')],
    ],
    'clip.mp4': [
      ...input,
      ...['-c:v', 'libx264', '-profile:v', 'main', '-level', '3.1'],
      ...['-preset', 'slow', '-crf', '32', '-pix_fmt', 'yuv420p'],
      ...['-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart'],
      path.join(out, 'clip.mp4'),
    ],
  };
}

async function generate() {
  const { artSpecs, artPath, paletteOf } = await import(
    pathToFileURL(path.join(app, 'src/data/art.ts')).href
  );
  const { chromium } = await import('playwright');
  const raleway = path.resolve(
    app,
    '../../packages/platform/tests/roku-device/fonts/Raleway-ExtraBold.ttf',
  );
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const served = {
      '/': ['text/html', Buffer.from('<!doctype html><title>art</title>')],
      '/art.js': [
        'text/javascript',
        readFileSync(path.join(here, 'art/art.js')),
      ],
      '/raleway.ttf': ['font/ttf', readFileSync(raleway)],
    };
    await page.route('http://art.local/**', (route) => {
      const found = served[new URL(route.request().url()).pathname];
      return found
        ? route.fulfill({ contentType: found[0], body: found[1] })
        : route.fulfill({ status: 404 });
    });
    await page.goto('http://art.local/');
    // The module, kept on the page: the functions below run in the browser.
    await page.addScriptTag({
      type: 'module',
      content:
        "import * as art from '/art.js';\n" +
        "await art.loadFont('/raleway.ttf');\n" +
        'globalThis.art = art;\n',
    });
    await page.waitForFunction(() => globalThis.art !== undefined);

    rmSync(path.join(mediaDir, 'art'), { recursive: true, force: true });
    const manifest = { v: 1, art: {} };
    for (const spec of artSpecs()) {
      for (const width of spec.widths) {
        const data = await page.evaluate(
          ([spec, width]) => globalThis.art.render(spec, width),
          [spec, width],
        );
        const file = path.join(mediaDir, artPath(spec, width));
        mkdirSync(path.dirname(file), { recursive: true });
        const bytes = Buffer.from(data, 'base64');
        writeFileSync(
          file,
          spec.format === 'png'
            ? encodePng(width, Math.round(width / spec.aspect), bytes)
            : bytes,
        );
      }
      manifest.art[spec.id] = {
        kind: spec.kind,
        aspect: spec.aspect,
        widths: spec.widths,
        format: spec.format,
        key: spec.key,
        ink: spec.ink,
      };
    }
    writeFileSync(
      path.join(mediaDir, 'art.json'),
      JSON.stringify(manifest, null, 1) + '\n',
    );

    // The clip's frames, then both encodings of them.
    const frames = mkdtempSync(path.join(tmpdir(), 'showreel-clip-'));
    try {
      const palette = paletteOf('backdrop', 0);
      const count = CLIP.fps * CLIP.seconds;
      for (let i = 0; i < count; i++) {
        const data = await page.evaluate(
          ([palette, i, c]) =>
            globalThis.art.renderClipFrame(
              palette,
              i,
              c.fps,
              c.seconds,
              c.width,
              c.height,
            ),
          [palette, i, CLIP],
        );
        writeFileSync(
          path.join(frames, String(i + 1).padStart(4, '0') + '.png'),
          encodePng(CLIP.width, CLIP.height, Buffer.from(data, 'base64')),
        );
      }
      for (const [name, args] of Object.entries(
        clipCommands(frames, mediaDir),
      )) {
        const run = spawnSync('ffmpeg', args, { stdio: 'inherit' });
        if (run.status !== 0) throw new Error(`ffmpeg failed for ${name}`);
      }
    } finally {
      rmSync(frames, { recursive: true, force: true });
    }
  } finally {
    await browser.close();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const check = process.argv.includes('--check');
  if (!check) await generate();
  process.exit(report(checkMedia()) ? 0 : 1);
}
