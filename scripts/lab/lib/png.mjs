// PNG writing with node:zlib only. Captures arrive as JPEG (Roku), PNG
// (Android, X11) or raw pixels; `shot` always writes PNG.
import { crc32, deflateSync } from 'node:zlib';

function chunk(type, body) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])) >>> 0, 0);
  return Buffer.concat([head, body, crc]);
}

/**
 * Encodes `{ width, height, data }` (RGBA bytes, as tests/roku-device/image.mjs
 * decodes) as an 8-bit PNG; without `alpha` the alpha channel is dropped.
 */
export function encodePng({ width, height, data }, { alpha = false } = {}) {
  const channels = alpha ? 4 : 3;
  const stride = width * channels + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    let at = y * stride + 1; // filter byte 0: none
    for (let x = 0; x < width; x++) {
      const from = (y * width + x) * 4;
      raw[at++] = data[from];
      raw[at++] = data[from + 1];
      raw[at++] = data[from + 2];
      if (alpha) raw[at++] = data[from + 3];
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = alpha ? 6 : 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** `{ width, height }` of a PNG, or throws when `buffer` is not one. */
export function pngSize(buffer) {
  if (
    buffer.length < 24 ||
    buffer.readUInt32BE(0) !== 0x89504e47 ||
    buffer.toString('latin1', 12, 16) !== 'IHDR'
  )
    throw new Error('Not a PNG file.');
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}
