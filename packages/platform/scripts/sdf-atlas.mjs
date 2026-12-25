#!/usr/bin/env node
/**
 * Add glyphs to an MSDF atlas (an msdf-bmfont-xml .msdf.json and .msdf.png
 * pair) from the font's TTF, so text in those characters draws instead of
 * falling back to a space.
 *
 * WebGL text draws only the glyphs its atlas holds. The atlases this
 * repository ships were made from an ASCII charset; this script adds the
 * rest of the default charset below (Latin-1, Latin Extended-A and the
 * punctuation apps use) without touching what is there: every existing
 * glyph entry, its pixels and the kerning stay byte-identical, the new
 * glyphs are packed below them and the atlas grows in height (one page:
 * the renderer binds one atlas texture per font). Generated atlases are
 * committed, as scripts/icons.mjs's PNGs are.
 *
 * A new glyph is a single-channel SDF (R = G = B, A = 255), which the
 * renderer's SDF shader draws with the same program and distance range as
 * the MSDF glyphs (the median of three equal channels is the channel):
 *
 * - the TTF's cmap says which code points the font has (the renderer's
 *   build-time font reader, roku/font-file.ts); the others are skipped,
 *   since Chromium would draw them from a system font;
 * - headless Chromium rasterizes each glyph from the TTF (FontFace, canvas
 *   fillText) at 8x the atlas size;
 * - the ink box and the signed distances (webgl/src/core/text/glyphSdf.ts,
 *   the renderer's own module) are taken at 8x and sampled down to the
 *   atlas, at its distance range, with a padding of half the range, as
 *   msdf-bmfont-xml lays its glyphs out: xadvance is the TTF's advance at
 *   `info.size`, xoffset and yoffset place the padded ink box from the pen
 *   and the line top (`common.base` to the baseline);
 * - no kerning pairs are added for the new glyphs.
 *
 * Generation first regenerates a few ASCII glyphs and refuses to go on when
 * their metrics differ from the atlas's by more than a pixel: the TTF is not
 * the font the atlas was made from. `--verify` does only that and prints the
 * deviations.
 *
 *   corepack pnpm build    # the renderer's dist: glyphSdf and the font reader
 *   node packages/platform/scripts/sdf-atlas.mjs \
 *     --font path/Font.ttf --atlas path/Font.msdf.json [--charset LIST] [--verify]
 *
 * LIST is comma-separated code points and ranges, U+00A0-U+017F,U+20AC.
 * Needs Playwright's Chromium (`npx playwright install chromium`).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * The default charset: Latin-1 Supplement and Latin Extended-A, general
 * punctuation (dashes, quotes, bullets, the ellipsis, per mille, angle
 * quotes), the euro and trade mark signs, the arrows, the check and the
 * cross. Only the code points the font maps are added.
 */
export const DEFAULT_CHARSET =
  'U+00A0-U+017F,U+2010-U+2027,U+2030-U+203A,U+20AC,U+2122,U+2190-U+2193,U+2713,U+2715';

/** Glyphs regenerated to check that a TTF is the atlas's font: A g . , */
export const SAMPLES = [0x41, 0x67, 0x2e, 0x2c];

/** The raster's scale over the atlas: distances are taken at 8x. */
const SCALE = 8;

/** Code points of a charset LIST (see the header). */
export function parseCharset(list) {
  const codes = [];
  for (const part of list.split(',')) {
    const m = /^\s*U\+([0-9a-f]+)(?:\s*-\s*U\+([0-9a-f]+))?\s*$/i.exec(part);
    if (m === null) throw new Error(`charset: cannot read "${part}"`);
    const from = parseInt(m[1], 16);
    const to = m[2] === undefined ? from : parseInt(m[2], 16);
    for (let c = from; c <= to; c++) codes.push(c);
  }
  return codes;
}

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

/**
 * An 8-bit RGB or RGBA, non-interlaced PNG as RGBA pixels: { width, height,
 * data }. Anything else throws: the atlases are written as 8-bit RGBA.
 */
export function readPng(bytes) {
  if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error('not a PNG');
  let at = 8;
  let header;
  const idat = [];
  while (at < bytes.length) {
    const length = bytes.readUInt32BE(at);
    const type = bytes.toString('latin1', at + 4, at + 8);
    const body = bytes.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') {
      header = {
        width: body.readUInt32BE(0),
        height: body.readUInt32BE(4),
        depth: body[8],
        color: body[9],
        interlace: body[12],
      };
    } else if (type === 'IDAT') {
      idat.push(body);
    } else if (type === 'IEND') {
      break;
    }
    at += 12 + length;
  }
  const { width, height, depth, color, interlace } = header;
  if (depth !== 8 || (color !== 6 && color !== 2) || interlace !== 0) {
    throw new Error(
      `PNG: only 8-bit RGB or RGBA, non-interlaced (depth ${depth}, colour type ${color}, interlace ${interlace})`,
    );
  }
  const channels = color === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const rows = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? rows[out + x - channels] : 0;
      const b = y > 0 ? rows[out - stride + x] : 0;
      const c = x >= channels && y > 0 ? rows[out - stride + x - channels] : 0;
      let value = line[x];
      if (filter === 1) value += a;
      else if (filter === 2) value += b;
      else if (filter === 3) value += (a + b) >> 1;
      else if (filter === 4) value += paeth(a, b, c);
      else if (filter !== 0) throw new Error(`PNG: filter ${filter}`);
      rows[out + x] = value & 0xff;
    }
  }
  if (channels === 4) return { width, height, data: rows };
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0, j = 0; i < rows.length; i += 3, j += 4) {
    data[j] = rows[i];
    data[j + 1] = rows[i + 1];
    data[j + 2] = rows[i + 2];
    data[j + 3] = 255;
  }
  return { width, height, data };
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

function chunk(type, body) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  const typed = Buffer.concat([Buffer.from(type, 'latin1'), body]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(typed));
  return Buffer.concat([length, typed, crc]);
}

/**
 * RGBA pixels as an 8-bit RGBA, non-interlaced PNG; each row takes the
 * filter whose bytes sum smallest (as signed), the usual heuristic.
 */
export function writePng({ width, height, data }) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  const candidate = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    let best = Infinity;
    for (let filter = 0; filter <= 4; filter++) {
      let sum = 0;
      for (let x = 0; x < stride; x++) {
        const a = x >= 4 ? data[row + x - 4] : 0;
        const b = y > 0 ? data[row - stride + x] : 0;
        const c = x >= 4 && y > 0 ? data[row - stride + x - 4] : 0;
        let predicted = 0;
        if (filter === 1) predicted = a;
        else if (filter === 2) predicted = b;
        else if (filter === 3) predicted = (a + b) >> 1;
        else if (filter === 4) predicted = paeth(a, b, c);
        const value = (data[row + x] - predicted) & 0xff;
        candidate[x] = value;
        sum += value < 128 ? value : 256 - value;
      }
      if (sum < best) {
        best = sum;
        raw[y * (stride + 1)] = filter;
        candidate.copy(raw, y * (stride + 1) + 1);
      }
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    PNG_SIGNATURE,
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Six decimals, as msdf-bmfont-xml writes advances. */
const round6 = (value) => Math.round(value * 1e6) / 1e6;

/**
 * Rasterize code points of `fontBytes` in headless Chromium at `size` px:
 * per code point, null when it draws no ink, else the ink's crop with a
 * margin, its alpha row major and its top left from the pen at the
 * baseline, in raster pixels.
 */
async function rasterize(fontBytes, codes, size, margin) {
  let chromium;
  try {
    ({ chromium } = await import('playwright'));
  } catch {
    throw new Error(
      'Playwright is needed to rasterize glyphs: run this from the workspace (packages/platform resolves it)',
    );
  }
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent('<!doctype html><title>sdf-atlas</title>');
    await page.evaluate(async (b64) => {
      const bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
      const face = new FontFace('SdfAtlasFace', bytes);
      await face.load();
      document.fonts.add(face);
    }, Buffer.from(fontBytes).toString('base64'));
    const out = new Map();
    for (const code of codes) {
      const glyph = await page.evaluate(
        ({ code, size, margin }) => {
          // Four ems square, the pen 1.5 ems in and 2.5 ems down: room for
          // any mark above or tail below.
          const W = 4 * size;
          const H = 4 * size;
          const penX = Math.round(1.5 * size);
          const penY = Math.round(2.5 * size);
          let canvas = globalThis.sdfAtlasCanvas;
          if (canvas === undefined) {
            canvas = document.createElement('canvas');
            canvas.width = W;
            canvas.height = H;
            globalThis.sdfAtlasCanvas = canvas;
          }
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          ctx.clearRect(0, 0, W, H);
          ctx.font = `${size}px SdfAtlasFace`;
          if (!document.fonts.check(ctx.font)) {
            throw new Error('the font did not load');
          }
          ctx.fillStyle = '#ffffff';
          ctx.textBaseline = 'alphabetic';
          ctx.textAlign = 'left';
          ctx.fillText(String.fromCodePoint(code), penX, penY);
          const data = ctx.getImageData(0, 0, W, H).data;
          let x0 = W;
          let y0 = H;
          let x1 = -1;
          let y1 = -1;
          for (let y = 0; y < H; y++) {
            for (let x = 0; x < W; x++) {
              if (data[(y * W + x) * 4 + 3] !== 0) {
                if (x < x0) x0 = x;
                if (x > x1) x1 = x;
                if (y < y0) y0 = y;
                if (y > y1) y1 = y;
              }
            }
          }
          if (x1 < 0) return null;
          const left = x0 - margin;
          const top = y0 - margin;
          const width = x1 + 1 + margin - left;
          const height = y1 + 1 + margin - top;
          if (left < 0 || top < 0 || left + width > W || top + height > H) {
            throw new Error(`U+${code.toString(16)} leaves the raster`);
          }
          let bin = '';
          for (let y = top; y < top + height; y++) {
            for (let x = left; x < left + width; x++) {
              bin += String.fromCharCode(data[(y * W + x) * 4 + 3]);
            }
          }
          return {
            left: left - penX,
            top: top - penY,
            width,
            height,
            alpha: btoa(bin),
          };
        },
        { code, size, margin },
      );
      out.set(
        code,
        glyph === null
          ? null
          : {
              ...glyph,
              alpha: new Uint8Array(Buffer.from(glyph.alpha, 'base64')),
            },
      );
    }
    return out;
  } finally {
    await browser.close();
  }
}

/**
 * The ink box of a raster crop in raster pixels from the pen, to a fraction
 * of a pixel: the outermost columns and rows with ink, less the part of
 * them their coverage leaves empty.
 */
function inkBox(raster) {
  const { width, height, alpha } = raster;
  const column = (x) => {
    let max = 0;
    for (let y = 0; y < height; y++) max = Math.max(max, alpha[y * width + x]);
    return max / 255;
  };
  const row = (y) => {
    let max = 0;
    for (let x = 0; x < width; x++) max = Math.max(max, alpha[y * width + x]);
    return max / 255;
  };
  let x0 = 0;
  while (column(x0) === 0) x0++;
  let x1 = width - 1;
  while (column(x1) === 0) x1--;
  let y0 = 0;
  while (row(y0) === 0) y0++;
  let y1 = height - 1;
  while (row(y1) === 0) y1--;
  return {
    left: raster.left + x0 + 1 - column(x0),
    right: raster.left + x1 + column(x1),
    top: raster.top + y0 + 1 - row(y0),
    bottom: raster.top + y1 + row(y1),
  };
}

/**
 * A glyph's atlas entry (without its place) and its pixels: the cell is
 * the ink box, rounded as msdf-bmfont-xml rounds it, padded by `pad` on
 * every side; its pixels are the distances at 8x, the four samples around
 * each atlas pixel's centre averaged.
 */
function makeGlyph(code, index, raster, advance, atlas, glyphSdf) {
  const base = atlas.common.base;
  const range = atlas.distanceField.distanceRange;
  const pad = range >> 1;
  const entry = {
    id: code,
    index,
    char: String.fromCodePoint(code),
    width: 0,
    height: 0,
    xoffset: -pad,
    yoffset: round6(base - pad),
    xadvance: round6(advance),
    chnl: 15,
    x: 0,
    y: 0,
    page: 0,
  };
  if (raster === null) return { entry, pixels: null };
  const ink = inkBox(raster);
  const x1 = ink.left / SCALE;
  const x2 = ink.right / SCALE;
  const y1 = ink.top / SCALE;
  const y2 = ink.bottom / SCALE;
  const cellX = Math.round(x1) - pad;
  const cellY = Math.round(y1) - pad;
  const width = Math.round(x2 - x1) + 2 * pad;
  const height = Math.round(y2 - y1) + 2 * pad;
  entry.width = width;
  entry.height = height;
  entry.xoffset = cellX;
  entry.yoffset = round6(base + cellY);
  // The cell at 8x, from the crop (outside it, no ink).
  const W = width * SCALE;
  const H = height * SCALE;
  const alpha = new Uint8Array(W * H);
  const dx = cellX * SCALE - raster.left;
  const dy = cellY * SCALE - raster.top;
  for (let y = 0; y < H; y++) {
    const sy = y + dy;
    if (sy < 0 || sy >= raster.height) continue;
    for (let x = 0; x < W; x++) {
      const sx = x + dx;
      if (sx < 0 || sx >= raster.width) continue;
      alpha[y * W + x] = raster.alpha[sy * raster.width + sx];
    }
  }
  const distances = glyphSdf.signedDistances(alpha, W, H);
  const pixels = new Uint8Array(width * height * 4);
  const half = SCALE / 2;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * SCALE + half - 1) * W + x * SCALE + half - 1;
      const d =
        (distances[i] +
          distances[i + 1] +
          distances[i + W] +
          distances[i + W + 1]) /
        4 /
        SCALE;
      const byte = glyphSdf.sdfByte(d, range);
      const o = (y * width + x) * 4;
      pixels[o] = byte;
      pixels[o + 1] = byte;
      pixels[o + 2] = byte;
      pixels[o + 3] = 255;
    }
  }
  return { entry, pixels };
}

/**
 * Shelf-pack `glyphs` (tallest first) into rows `width` wide from `top`
 * down; sets each entry's x and y and returns the bottom.
 */
function pack(glyphs, width, top) {
  const order = glyphs
    .filter((g) => g.pixels !== null)
    .sort((a, b) => b.entry.height - a.entry.height || a.entry.id - b.entry.id);
  let x = 0;
  let y = top;
  let shelf = 0;
  for (const { entry } of order) {
    if (entry.width > width)
      throw new Error(`U+${entry.id.toString(16)} is wider than the atlas`);
    if (x + entry.width > width) {
      x = 0;
      y += shelf;
      shelf = 0;
    }
    entry.x = x;
    entry.y = y;
    x += entry.width;
    shelf = Math.max(shelf, entry.height);
  }
  return y + shelf;
}

const METRICS = ['xadvance', 'xoffset', 'yoffset', 'width', 'height'];

/**
 * Regenerate the sample glyphs and compare them with the atlas's: the
 * largest deviation per metric, in atlas pixels, and for a sample whose
 * cell matches, how far its field is from the shipped glyph's (the median
 * of the MSDF's channels, as the shader reads both), over the pixels where
 * neither is clamped.
 */
function compareSamples(atlas, png, made) {
  const range = atlas.distanceField.distanceRange;
  const decode = (byte) => (byte / 255 - 0.5) * range;
  const worst = Object.fromEntries(METRICS.map((m) => [m, 0]));
  const lines = [];
  for (const { entry, pixels } of made) {
    const shipped = atlas.chars.find((c) => c.id === entry.id);
    if (shipped === undefined) continue;
    const deltas = METRICS.map((m) => {
      const delta = Math.abs(entry[m] - shipped[m]);
      worst[m] = Math.max(worst[m], delta);
      return `${m} ${shipped[m]} -> ${entry[m]}`;
    });
    let field = '';
    if (
      pixels !== null &&
      ['xoffset', 'yoffset', 'width', 'height'].every(
        (m) => Math.abs(entry[m] - shipped[m]) < 1e-6,
      )
    ) {
      let sum = 0;
      let max = 0;
      let n = 0;
      for (let y = 0; y < entry.height; y++) {
        for (let x = 0; x < entry.width; x++) {
          const o = ((shipped.y + y) * png.width + shipped.x + x) * 4;
          const [r, g, b] = [png.data[o], png.data[o + 1], png.data[o + 2]];
          const median = Math.max(Math.min(r, g), Math.min(Math.max(r, g), b));
          const mine = pixels[(y * entry.width + x) * 4];
          if (Math.min(median, mine) === 0 || Math.max(median, mine) === 255)
            continue;
          const delta = Math.abs(decode(mine) - decode(median));
          sum += delta;
          max = Math.max(max, delta);
          n++;
        }
      }
      field = `; field vs MSDF median: mean ${(sum / n).toFixed(3)} px, max ${max.toFixed(3)} px`;
    }
    lines.push(`  ${JSON.stringify(entry.char)}: ${deltas.join(', ')}${field}`);
  }
  return { worst, largest: Math.max(...Object.values(worst)), lines };
}

/** A module of the renderer's build (packages/renderer/dist). */
async function importRenderer(file) {
  const at = path.resolve(here, '../../renderer/dist', file);
  try {
    return await import(pathToFileURL(at).href);
  } catch {
    throw new Error(`${at} is missing: run corepack pnpm build first`);
  }
}

async function main(argv) {
  const options = { charset: DEFAULT_CHARSET, verify: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--font') options.font = argv[++i];
    else if (arg === '--atlas') options.atlas = argv[++i];
    else if (arg === '--charset') options.charset = argv[++i];
    else if (arg === '--verify') options.verify = true;
    else throw new Error(`unknown argument ${arg}`);
  }
  if (!options.font || !options.atlas || !options.atlas.endsWith('.json')) {
    throw new Error(
      'usage: sdf-atlas.mjs --font Font.ttf --atlas Font.msdf.json [--charset LIST] [--verify]',
    );
  }
  const glyphSdf = await importRenderer('webgl/src/core/text/glyphSdf.js');
  const { parseFont } = await importRenderer('roku/font-file.js');
  const jsonPath = path.resolve(options.atlas);
  const pngPath = jsonPath.replace(/\.json$/, '.png');
  const atlas = JSON.parse(readFileSync(jsonPath, 'utf8'));
  const fontBytes = readFileSync(options.font);
  const parsed = parseFont(new Uint8Array(fontBytes));
  const font = {
    unitsPerEm: parsed.unitsPerEm,
    advance: (glyph) => parsed.advances[glyph],
    glyphs: new Map(parsed.codes.map((code, i) => [code, parsed.glyphs[i]])),
  };
  if (
    atlas.distanceField.fieldType !== 'msdf' &&
    atlas.distanceField.fieldType !== 'sdf'
  ) {
    throw new Error(`atlas field type ${atlas.distanceField.fieldType}`);
  }
  if ((atlas.common.pages ?? 1) !== 1 || atlas.pages.length !== 1) {
    throw new Error('atlas has more than one page');
  }
  const have = new Set(atlas.chars.map((c) => c.id));
  const wanted = parseCharset(options.charset).filter(
    (c) => font.glyphs.has(c) && !have.has(c),
  );
  const unmapped = parseCharset(options.charset).filter(
    (c) => !font.glyphs.has(c),
  );
  const samples = SAMPLES.filter((c) => have.has(c) && font.glyphs.has(c));
  const pad = atlas.distanceField.distanceRange >> 1;
  const rasters = await rasterize(
    fontBytes,
    [...samples, ...(options.verify ? [] : wanted)],
    atlas.info.size * SCALE,
    (pad + 1) * SCALE,
  );
  const scale = atlas.info.size / font.unitsPerEm;
  const make = (code) =>
    makeGlyph(
      code,
      font.glyphs.get(code),
      rasters.get(code),
      font.advance(font.glyphs.get(code)) * scale,
      atlas,
      glyphSdf,
    );

  const old = readPng(readFileSync(pngPath));
  if (old.width !== atlas.common.scaleW || old.height !== atlas.common.scaleH) {
    throw new Error(
      `${pngPath} is ${old.width}x${old.height}, the description says ${atlas.common.scaleW}x${atlas.common.scaleH}`,
    );
  }
  const check = compareSamples(atlas, old, samples.map(make));
  console.log(
    `${path.basename(jsonPath)}: regenerated ${samples.length} samples`,
  );
  for (const line of check.lines) console.log(line);
  console.log(
    `  largest deviation: ${METRICS.map((m) => `${m} ${round6(check.worst[m])}`).join(', ')}` +
      ` (largest ${round6(check.largest)} px)`,
  );
  if (check.largest > 1) {
    throw new Error(
      `${options.font} does not match the atlas: a sample's metrics differ by ${round6(check.largest)} px`,
    );
  }
  if (options.verify) return;

  if (wanted.length === 0) {
    console.log(
      '  nothing to add: the atlas has every glyph of the charset the font maps',
    );
    return;
  }
  const made = wanted.map(make);
  const oldHeight = atlas.common.scaleH;
  // As tall as the glyphs need, not a power of two: the renderer samples
  // atlases with LINEAR and CLAMP_TO_EDGE and makes no mipmaps, which WebGL
  // 1 allows at any size (GlContext.createTexture).
  const height = Math.max(
    oldHeight,
    pack(made, atlas.common.scaleW, oldHeight),
  );
  // The new rows as the atlas's empty space is: opaque black, outside.
  const data = Buffer.alloc(old.width * height * 4);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  old.data.copy(data);
  for (const { entry, pixels } of made) {
    if (pixels === null) continue;
    for (let y = 0; y < entry.height; y++) {
      Buffer.from(pixels.buffer, y * entry.width * 4, entry.width * 4).copy(
        data,
        ((entry.y + y) * old.width + entry.x) * 4,
      );
    }
  }
  atlas.chars.push(...made.map((g) => g.entry));
  if (Array.isArray(atlas.info.charset)) {
    atlas.info.charset.push(...made.map((g) => g.entry.char));
  }
  atlas.common.scaleH = height;
  writeFileSync(pngPath, writePng({ width: old.width, height, data }));
  writeFileSync(jsonPath, JSON.stringify(atlas, null, 2));
  console.log(
    `  added ${made.length} glyphs (${made.filter((g) => g.pixels === null).length} without ink); ` +
      `atlas ${old.width}x${oldHeight} -> ${old.width}x${height}`,
  );
  if (unmapped.length > 0) {
    console.log(
      `  the font lacks ${unmapped.length}: ${unmapped.map((c) => 'U+' + c.toString(16).toUpperCase().padStart(4, '0')).join(' ')}`,
    );
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
