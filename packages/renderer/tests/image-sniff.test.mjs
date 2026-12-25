// The image header sniff (sniff.ts) the decoder sizes its box decodes by:
// the stored size of every format createImageBitmap is asked to resize,
// from the first bytes, and null for anything it cannot be sure of.
// Fixtures: tests/fixtures/images/sniff-<w>x<h>-*.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { sniffImage } from '../dist/webgl/src/core/textures/sniff.js';
import { imageWorkerSource } from '../dist/webgl/src/core/textures/ImageWorker.js';

const fixture = (name) =>
  new Uint8Array(
    readFileSync(new URL(`./fixtures/images/${name}`, import.meta.url)),
  );

const cases = [
  ['sniff-37x23.png', 37, 23, 'image/png'],
  ['sniff-41x29-baseline.jpg', 41, 29, 'image/jpeg'],
  ['sniff-43x31-progressive.jpg', 43, 31, 'image/jpeg'],
  ['sniff-47x33.gif', 47, 33, 'image/gif'],
  ['sniff-53x37-lossy.webp', 53, 37, 'image/webp'],
  ['sniff-59x41-lossless.webp', 59, 41, 'image/webp'],
  ['sniff-61x43-extended.webp', 61, 43, 'image/webp'],
];

test('the header gives the size of PNG, baseline and progressive JPEG, GIF and WebP VP8, VP8L and VP8X', () => {
  for (const [name, w, h, type] of cases) {
    assert.deepEqual(
      sniffImage(fixture(name)),
      { w, h, type, swaps: false },
      name,
    );
  }
  // The VP8X fixture is VP8X indeed (alpha), and VP8L lossless.
  const chunk = (name) =>
    String.fromCharCode(...fixture(name).subarray(12, 16));
  assert.equal(chunk('sniff-61x43-extended.webp'), 'VP8X');
  assert.equal(chunk('sniff-59x41-lossless.webp'), 'VP8L');
  assert.equal(chunk('sniff-53x37-lossy.webp'), 'VP8 ');
});

/** `jpeg` with APP2 segments of `sizes` bytes after its SOI (a chunked ICC profile). */
function withApp(jpeg, sizes) {
  const parts = [jpeg.subarray(0, 2)];
  for (const size of sizes) {
    const segment = new Uint8Array(4 + size);
    segment[0] = 0xff;
    segment[1] = 0xe2;
    segment[2] = (size + 2) >> 8;
    segment[3] = (size + 2) & 0xff;
    parts.push(segment);
  }
  parts.push(jpeg.subarray(2));
  return new Uint8Array(Buffer.concat(parts));
}

test('a JPEG whose SOF sits after 70 KB of APP segments is walked to it by their lengths', () => {
  const big = withApp(fixture('sniff-41x29-baseline.jpg'), [60 * 1024, 10 * 1024]);
  assert.ok(big.length > 70 * 1024);
  assert.deepEqual(sniffImage(big), {
    w: 41,
    h: 29,
    type: 'image/jpeg',
    swaps: false,
  });
});

test('a JPEG tagged with EXIF orientation 6 swaps its sides; one tagged 3 does not', () => {
  assert.deepEqual(sniffImage(fixture('sniff-71x53-orientation6.jpg')), {
    w: 71,
    h: 53,
    type: 'image/jpeg',
    swaps: true,
  });
  assert.equal(sniffImage(fixture('sniff-73x59-orientation3.jpg')).swaps, false);
  // Little-endian TIFF too: the same IFD written II.
  const le = fixture('sniff-71x53-orientation6.jpg').slice();
  const tiff = 2 + 4 + 6; // SOI, APP1 marker and length, "Exif\0\0"
  assert.equal(String.fromCharCode(le[tiff], le[tiff + 1]), 'MM');
  const swap16 = (i) => {
    const t = le[i];
    le[i] = le[i + 1];
    le[i + 1] = t;
  };
  le[tiff] = le[tiff + 1] = 0x49;
  swap16(tiff + 2);
  // The IFD offset (8) and the entry: count, tag, type, count, value.
  le.set([8, 0, 0, 0], tiff + 4);
  swap16(tiff + 8);
  swap16(tiff + 10);
  swap16(tiff + 12);
  le.set([1, 0, 0, 0], tiff + 14);
  swap16(tiff + 18);
  assert.equal(sniffImage(le).swaps, true, 'little-endian orientation 6');
});

test('a PNG with an eXIf chunk may be turned by the platform, wherever the chunk is', () => {
  const png = fixture('sniff-37x23.png');
  // Length 26, 'eXIf', a TIFF header with orientation 6, a CRC nobody reads.
  const chunk = new Uint8Array(12 + 26);
  chunk.set([0, 0, 0, 26, 0x65, 0x58, 0x49, 0x66]);
  const IHDR_END = 33;
  const IEND = png.length - 12;
  for (const at of [IHDR_END, IEND]) {
    const tagged = new Uint8Array(
      Buffer.concat([png.subarray(0, at), chunk, png.subarray(at)]),
    );
    assert.deepEqual(
      sniffImage(tagged),
      { w: 37, h: 23, type: 'image/png', swaps: true },
      `eXIf at ${at}`,
    );
  }
  // Its bytes inside another chunk are no chunk.
  const text = chunk.slice();
  text.set([0x74, 0x45, 0x58, 0x74], 4);
  text.set([0x65, 0x58, 0x49, 0x66], 12);
  const plain = new Uint8Array(
    Buffer.concat([png.subarray(0, IHDR_END), text, png.subarray(IHDR_END)]),
  );
  assert.equal(sniffImage(plain).swaps, false);
});

test('truncated or unknown bytes give null', () => {
  for (const [name] of cases) {
    const bytes = fixture(name);
    // Cut before the size (a GIF's ends at byte 10, a PNG's at 24, ...).
    assert.equal(sniffImage(bytes.subarray(0, 9)), null, `${name} cut at 9`);
  }
  const jpeg = fixture('sniff-41x29-baseline.jpg');
  const sof = jpeg.findIndex((b, i) => b === 0xff && jpeg[i + 1] === 0xc0);
  assert.ok(sof > 0);
  assert.equal(sniffImage(jpeg.subarray(0, sof + 6)), null, 'JPEG cut in its SOF');
  assert.equal(sniffImage(new Uint8Array(0)), null, 'no bytes');
  assert.equal(
    sniffImage(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')),
    null,
    'SVG',
  );
  // AVIF: an ISO BMFF 'ftyp' box.
  assert.equal(
    sniffImage(new Uint8Array([0, 0, 0, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66, 0, 0, 0, 0])),
    null,
    'AVIF',
  );
  assert.equal(sniffImage(new Uint8Array(4096).fill(7)), null, 'noise');
});

test('the worker gets the sniff and the scale as ES5 source', () => {
  const source = imageWorkerSource();
  assert.match(source, /function sniffImage\(/);
  assert.match(source, /function decodeScale\(/);
  assert.doesNotMatch(source, /=>|\bconst |\blet |__name/);
  // It runs: the worker's script sets its message handler.
  const self = {};
  new Function('self', source)(self);
  assert.equal(typeof self.onmessage, 'function');
});
