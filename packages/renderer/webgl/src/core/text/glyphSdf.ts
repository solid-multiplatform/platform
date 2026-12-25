/**
 * Single-channel signed distance fields from a glyph's coverage, for glyphs
 * an MSDF atlas draws next to its multi-channel ones.
 *
 * The method is TinySDF's (Mapbox, BSD-2-Clause): two squared Euclidean
 * distance transforms (Felzenszwalb and Huttenlocher's 1-D transform, run
 * down the columns and then along the rows), one to the nearest pixel inside
 * the shape and one to the nearest outside, where a partly covered pixel
 * seeds both with its distance to the edge as its coverage gives it (a pixel
 * half covered sits on the edge). Measured on discs, the distance is within
 * 0.5 px of the true one up to 2 px from the edge (the whole of an atlas
 * range of 4) and within 0.65 px further out. A caller wanting better
 * rasterizes larger and samples the distances down: scripts/sdf-atlas.mjs
 * does, at 8x, for an error below 0.1 px.
 *
 * The encoding is msdfgen's, which the SDF fragment shader decodes
 * (shaders/builtin/Sdf.ts): a byte of `256 * (0.5 + d / range)`, clamped,
 * where `d` is the distance in pixels, positive inside, so the edge is 128.
 * R, G and B carry the same value and A is 255: the shader's median of the
 * three channels is that value, and a single-channel glyph draws with the
 * same program and the same `distanceRange` as the atlas's MSDF glyphs.
 *
 * Pure: no DOM, no allocation beyond the arrays it returns and its scratch.
 */

const INF = 1e20;

/**
 * One 1-D squared distance transform in place (Felzenszwalb and
 * Huttenlocher 2012): `grid` holds, at `offset + q * stride` for q below
 * `length`, a squared distance seed per cell; each becomes the least
 * `seed(r) + (q - r)^2`. `f`, `v` and `z` are scratch of `length` (`z` one
 * more).
 */
function edt1d(
  grid: Float64Array,
  offset: number,
  stride: number,
  length: number,
  f: Float64Array,
  v: Uint32Array,
  z: Float64Array,
): void {
  v[0] = 0;
  z[0] = -INF;
  z[1] = INF;
  f[0] = grid[offset]!;
  for (let q = 1, k = 0, s = 0; q < length; q++) {
    f[q] = grid[offset + q * stride]!;
    const q2 = q * q;
    do {
      const r = v[k]!;
      s = (f[q]! - f[r]! + q2 - r * r) / (q - r) / 2;
    } while (s <= z[k]! && --k > -1);
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = INF;
  }
  for (let q = 0, k = 0; q < length; q++) {
    while (z[k + 1]! < q) {
      k++;
    }
    const r = v[k]!;
    const qr = q - r;
    grid[offset + q * stride] = f[r]! + qr * qr;
  }
}

/** The 2-D squared distance transform of `grid` (`width` by `height`). */
function edt(
  grid: Float64Array,
  width: number,
  height: number,
  f: Float64Array,
  v: Uint32Array,
  z: Float64Array,
): void {
  for (let x = 0; x < width; x++) {
    edt1d(grid, x, width, height, f, v, z);
  }
  for (let y = 0; y < height; y++) {
    edt1d(grid, y * width, 1, width, f, v, z);
  }
}

/**
 * The signed distance, in pixels, from each pixel's centre to the shape's
 * edge, positive inside: `alpha` is the shape's coverage per pixel, row
 * major, 0 (outside) to 255 (inside), fractions allowed. Pixels past the
 * bitmap count as outside, so a shape needs a margin as wide as the
 * distances wanted: an inside pixel finds its distance only to the outside
 * pixels the bitmap has.
 */
export function signedDistances(
  alpha: ArrayLike<number>,
  width: number,
  height: number,
): Float64Array {
  const n = width * height;
  // Squared distance to the nearest inside seed, and to the nearest outside.
  const outer = new Float64Array(n);
  const inner = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = alpha[i]! / 255;
    if (a <= 0) {
      outer[i] = INF;
      inner[i] = 0;
    } else if (a >= 1) {
      outer[i] = 0;
      inner[i] = INF;
    } else {
      // A partly covered pixel's centre is about 0.5 - a from the edge,
      // outside when positive.
      const d = 0.5 - a;
      outer[i] = d > 0 ? d * d : 0;
      inner[i] = d < 0 ? d * d : 0;
    }
  }
  const length = Math.max(width, height);
  const f = new Float64Array(length);
  const v = new Uint32Array(length);
  const z = new Float64Array(length + 1);
  edt(outer, width, height, f, v, z);
  edt(inner, width, height, f, v, z);
  for (let i = 0; i < n; i++) {
    outer[i] = Math.sqrt(inner[i]!) - Math.sqrt(outer[i]!);
  }
  return outer;
}

/**
 * The byte msdfgen and the SDF shader give a distance of `d` pixels at
 * `range`: 128 on the edge, 0 at `range / 2` outside, 255 at `range / 2`
 * inside.
 */
export function sdfByte(d: number, range: number): number {
  const byte = Math.floor(256 * (0.5 + d / range));
  return byte < 0 ? 0 : byte > 255 ? 255 : byte;
}

/**
 * `distances` (pixels, positive inside) as RGBA pixels for an SDF atlas:
 * R = G = B = {@link sdfByte} at `range`, A = 255.
 */
export function encodeSdf(
  distances: ArrayLike<number>,
  range: number,
): Uint8Array {
  const n = distances.length;
  const out = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    const byte = sdfByte(distances[i]!, range);
    const o = i * 4;
    out[o] = byte;
    out[o + 1] = byte;
    out[o + 2] = byte;
    out[o + 3] = 255;
  }
  return out;
}

/**
 * A glyph's single-channel SDF as RGBA atlas pixels, from its coverage
 * (`alpha`, `width` by `height`, 0 to 255) at the atlas's pixel range:
 * {@link signedDistances}, then {@link encodeSdf}. The bitmap should have a
 * margin of `range / 2` around the ink, as an atlas cell's padding does.
 */
export function glyphSdf(
  alpha: ArrayLike<number>,
  width: number,
  height: number,
  range: number,
): Uint8Array {
  return encodeSdf(signedDistances(alpha, width, height), range);
}
