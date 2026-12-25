// The single-channel SDF of a glyph's coverage (webgl/src/core/text/
// glyphSdf.ts): the distance each pixel encodes, decoded as the SDF shader
// reads it, against the analytic distance of shapes whose coverage is known
// exactly.
import assert from 'node:assert/strict';
import { test } from 'node:test';

const { glyphSdf, signedDistances, sdfByte } = await import(
  '../dist/webgl/src/core/text/glyphSdf.js'
);

/** Coverage (0 to 255) of `inside` per pixel, from `n` by `n` samples. */
function rasterize(width, height, inside, n = 32) {
  const alpha = new Float64Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let hits = 0;
      for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
          if (inside(x + (i + 0.5) / n, y + (j + 0.5) / n)) hits++;
        }
      }
      alpha[y * width + x] = (255 * hits) / (n * n);
    }
  }
  return alpha;
}

/** The distance a pixel's byte stands for, the middle of its step. */
const decode = (byte, range) => ((byte + 0.5) / 256 - 0.5) * range;

/**
 * The largest error, in pixels, of the encoded field against `analytic`
 * (positive inside) over the pixels within the range, where the bytes are
 * not clamped; and checks R = G = B and A = 255 everywhere.
 */
function largestError(sdf, width, height, range, analytic) {
  let worst = 0;
  let checked = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      assert.equal(sdf[o + 1], sdf[o]);
      assert.equal(sdf[o + 2], sdf[o]);
      assert.equal(sdf[o + 3], 255);
      const exact = analytic(x + 0.5, y + 0.5);
      if (Math.abs(exact) >= range / 2 - 0.5) continue;
      checked++;
      worst = Math.max(worst, Math.abs(decode(sdf[o], range) - exact));
    }
  }
  assert.ok(checked > 50, `only ${checked} pixels within the range`);
  return worst;
}

// The atlases' range: 2 px each side of the edge.
const range = 4;

test(`a disc's field is within half a pixel of its distance (range ${range})`, () => {
  const W = 40;
  const H = 36;
  const cx = 19.3;
  const cy = 17.8;
  const r = 11.4;
  const alpha = rasterize(
    W,
    H,
    (x, y) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r,
  );
  const sdf = glyphSdf(alpha, W, H, range);
  const worst = largestError(sdf, W, H, range, (x, y) =>
    r - Math.hypot(x - cx, y - cy),
  );
  assert.ok(worst <= 0.5, `largest error ${worst.toFixed(3)} px`);
});

test(`a square's field is within half a pixel of its distance (range ${range})`, () => {
  const W = 32;
  const H = 32;
  // Edges at fractions of a pixel, so edge pixels are partly covered.
  const x0 = 8.3;
  const x1 = 23.6;
  const y0 = 7.8;
  const y1 = 24.25;
  const alpha = rasterize(
    W,
    H,
    (x, y) => x >= x0 && x <= x1 && y >= y0 && y <= y1,
  );
  const sdf = glyphSdf(alpha, W, H, range);
  const worst = largestError(sdf, W, H, range, (x, y) => {
    const dx = Math.max(x0 - x, x - x1);
    const dy = Math.max(y0 - y, y - y1);
    // Outside: the distance to the box; inside: to the nearest side.
    if (dx > 0 || dy > 0) return -Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
    return -Math.max(dx, dy);
  });
  assert.ok(worst <= 0.5, `largest error ${worst.toFixed(3)} px`);
});

test('rasterized at 8x and sampled down, a disc is within 0.1 px', () => {
  // The generator's method (scripts/sdf-atlas.mjs): distances at 8x, the
  // four samples around each atlas pixel's centre averaged, divided by 8.
  const S = 8;
  const W = 30;
  const H = 30;
  const cx = 14.7;
  const cy = 15.35;
  const r = 9.6;
  const hi = signedDistances(
    rasterize(
      W * S,
      H * S,
      (x, y) => (x / S - cx) ** 2 + (y / S - cy) ** 2 <= r * r,
      4,
    ),
    W * S,
    H * S,
  );
  let worst = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const exact = r - Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      if (Math.abs(exact) > 4) continue;
      const i = (y * S + S / 2 - 1) * W * S + x * S + S / 2 - 1;
      const d = (hi[i] + hi[i + 1] + hi[i + W * S] + hi[i + W * S + 1]) / 4 / S;
      worst = Math.max(worst, Math.abs(d - exact));
    }
  }
  assert.ok(worst <= 0.1, `largest error ${worst.toFixed(3)} px`);
});

test('a pixel the edge halves encodes 128, the edge', () => {
  // The square's sides run through pixel centres: those pixels are half
  // covered, exactly on the edge.
  const W = 24;
  const H = 24;
  const alpha = rasterize(
    W,
    H,
    (x, y) => x >= 6.5 && x <= 17.5 && y >= 6.5 && y <= 17.5,
  );
  const sdf = glyphSdf(alpha, W, H, 4);
  for (let i = 8; i <= 15; i++) {
    for (const [x, y] of [
      [6, i],
      [17, i],
      [i, 6],
      [i, 17],
    ]) {
      assert.equal(sdf[(y * W + x) * 4], 128, `pixel ${x},${y}`);
    }
  }
  // A pixel inside by a whole range or more is 255; outside, 0.
  assert.equal(sdf[(12 * W + 12) * 4], 255);
  assert.equal(sdf[(0 * W + 0) * 4], 0);
});

test('the encoding is msdfgen’s, which the shader decodes', () => {
  assert.equal(sdfByte(0, 4), 128);
  assert.equal(sdfByte(2, 4), 255);
  assert.equal(sdfByte(-2, 4), 0);
  assert.equal(sdfByte(1, 4), 192);
  assert.equal(sdfByte(-1, 4), 64);
  assert.equal(sdfByte(100, 4), 255);
  assert.equal(sdfByte(-100, 4), 0);
});

test('an empty bitmap is outside everywhere, a full one inside', () => {
  const empty = signedDistances(new Uint8Array(16), 4, 4);
  assert.ok(empty.every((d) => d < -100));
  const full = signedDistances(new Uint8Array(16).fill(255), 4, 4);
  assert.ok(full.every((d) => d > 100));
});

test('distances need no DOM and take any array of coverage', () => {
  const alpha = new Uint8ClampedArray(9 * 9);
  alpha[4 * 9 + 4] = 255;
  const d = signedDistances(alpha, 9, 9);
  // The one inside pixel: half a pixel to its outside neighbours' seeds is
  // not modelled for a fully covered pixel; it is a whole pixel inside.
  assert.equal(d[4 * 9 + 4], 1);
  // Its neighbour: a pixel outside.
  assert.equal(d[4 * 9 + 5], -1);
  assert.equal(d[4 * 9 + 6], -2);
});
