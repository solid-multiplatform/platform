/**
 * What the decoder needs before it decodes: an image's size from its
 * header bytes (sniffImage) and the scale to decode it at for the boxes
 * that draw it (decodeScale). Both run in the image worker as well as on
 * the main thread, so they follow the worker's rules (see
 * ImageWorker.ts): ES5 only (`var`, no arrow functions, no classes), no
 * imports, nothing referenced from outside each function, and no function
 * inside them, named or assigned to a variable. Each is stringified into
 * the worker's source as it is. The SVG raster's size (vectorScale,
 * rasterSide) is the main thread's alone: a worker decodes no SVG.
 */

/** What sniffImage read from an image's header. */
export interface SniffedImage {
  /** The stored width and height, before any EXIF orientation. */
  w: number;
  h: number;
  /** The format's MIME type. */
  type: string;
  /**
   * The width and height may swap when the platform applies the image's
   * orientation: a JPEG whose EXIF orientation is 5 to 8, or a WebP or PNG
   * that carries EXIF at all (its orientation is not read). Such an image
   * is decoded at its source size first, then resized (scene contract R11).
   */
  swaps: boolean;
}

/**
 * The size of a PNG, JPEG (baseline, progressive or any other SOF), WebP
 * (VP8, VP8L, VP8X) or GIF from its first bytes, or null for anything else
 * (AVIF, BMP, ICO, SVG) and for bytes that end before the size does. A
 * JPEG's segments are walked by their lengths, so a SOF behind large EXIF
 * or ICC segments is found; its APP1 EXIF orientation is read only to know
 * whether it is 5 to 8 (`swaps`). A PNG's chunks are walked for an eXIf one,
 * which Chromium orients the image by.
 */
export function sniffImage(bytes: Uint8Array): SniffedImage | null {
  var n = bytes.length;
  var w = 0;
  var h = 0;
  // PNG: the signature, then IHDR's width and height (big-endian).
  if (
    n >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[12] === 0x49 &&
    bytes[13] === 0x48 &&
    bytes[14] === 0x44 &&
    bytes[15] === 0x52
  ) {
    w =
      ((bytes[16]! << 24) |
        (bytes[17]! << 16) |
        (bytes[18]! << 8) |
        bytes[19]!) >>>
      0;
    h =
      ((bytes[20]! << 24) |
        (bytes[21]! << 16) |
        (bytes[22]! << 8) |
        bytes[23]!) >>>
      0;
    // The chunks after IHDR: a length, a type, the data and a CRC.
    var exif = false;
    var at = 33;
    while (at + 8 <= n) {
      if (
        bytes[at + 4] === 0x65 &&
        bytes[at + 5] === 0x58 &&
        bytes[at + 6] === 0x49 &&
        bytes[at + 7] === 0x66
      ) {
        exif = true;
        break;
      }
      at +=
        12 +
        (((bytes[at]! << 24) |
          (bytes[at + 1]! << 16) |
          (bytes[at + 2]! << 8) |
          bytes[at + 3]!) >>>
          0);
    }
    return w > 0 && h > 0
      ? { w: w, h: h, type: 'image/png', swaps: exif }
      : null;
  }
  // GIF87a / GIF89a: the logical screen's size (little-endian).
  if (
    n >= 10 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    w = bytes[6]! | (bytes[7]! << 8);
    h = bytes[8]! | (bytes[9]! << 8);
    return w > 0 && h > 0
      ? { w: w, h: h, type: 'image/gif', swaps: false }
      : null;
  }
  // WebP: RIFF....WEBP, then the first chunk's header.
  if (
    n >= 30 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50 &&
    bytes[12] === 0x56 &&
    bytes[13] === 0x50 &&
    bytes[14] === 0x38
  ) {
    var chunk = bytes[15];
    var swaps = false;
    if (chunk === 0x20) {
      // 'VP8 ' (lossy): the key frame's start code, then 14-bit sizes.
      if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) {
        return null;
      }
      w = (bytes[26]! | (bytes[27]! << 8)) & 0x3fff;
      h = (bytes[28]! | (bytes[29]! << 8)) & 0x3fff;
    } else if (chunk === 0x4c) {
      // 'VP8L' (lossless): the signature byte, then two 14-bit sizes - 1.
      if (bytes[20] !== 0x2f) {
        return null;
      }
      w = 1 + (((bytes[22]! & 0x3f) << 8) | bytes[21]!);
      h =
        1 +
        (((bytes[24]! & 0x0f) << 10) |
          (bytes[23]! << 2) |
          ((bytes[22]! & 0xc0) >> 6));
    } else if (chunk === 0x58) {
      // 'VP8X' (extended): flags, then the canvas size - 1, 24 bits each.
      // Its EXIF flag: an orientation this does not read may swap sides.
      swaps = (bytes[20]! & 0x08) !== 0;
      w = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16));
      h = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16));
    } else {
      return null;
    }
    return w > 0 && h > 0
      ? { w: w, h: h, type: 'image/webp', swaps: swaps }
      : null;
  }
  // JPEG: SOI, then segments, each a marker and (but for RSTn, SOI, EOI and
  // TEM) a big-endian length that counts itself.
  if (n < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return null;
  }
  var orientation = 0;
  var i = 2;
  while (i + 4 <= n) {
    if (bytes[i] !== 0xff) {
      return null;
    }
    var marker = bytes[i + 1]!;
    // Fill bytes before a marker.
    if (marker === 0xff) {
      i++;
      continue;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      i += 2;
      continue;
    }
    // End of image, or the scan before any frame header: no size.
    if (marker === 0xd9 || marker === 0xda) {
      return null;
    }
    var length = (bytes[i + 2]! << 8) | bytes[i + 3]!;
    if (length < 2) {
      return null;
    }
    // SOF0 to SOF15 but DHT (C4), JPG (C8) and DAC (CC): precision, then
    // height and width.
    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc
    ) {
      if (i + 9 > n) {
        return null;
      }
      h = (bytes[i + 5]! << 8) | bytes[i + 6]!;
      w = (bytes[i + 7]! << 8) | bytes[i + 8]!;
      return w > 0 && h > 0
        ? {
            w: w,
            h: h,
            type: 'image/jpeg',
            swaps: orientation >= 5 && orientation <= 8,
          }
        : null;
    }
    // APP1 "Exif\0\0": a TIFF header, then IFD0's entries; the orientation
    // (0x0112) is a SHORT in the entry's value field.
    if (
      marker === 0xe1 &&
      orientation === 0 &&
      i + 18 <= n &&
      bytes[i + 4] === 0x45 &&
      bytes[i + 5] === 0x78 &&
      bytes[i + 6] === 0x69 &&
      bytes[i + 7] === 0x66 &&
      bytes[i + 8] === 0 &&
      bytes[i + 9] === 0
    ) {
      var tiff = i + 10;
      var end = i + 2 + length < n ? i + 2 + length : n;
      var le = bytes[tiff] === 0x49;
      var ifd =
        tiff +
        (le
          ? (bytes[tiff + 4]! |
              (bytes[tiff + 5]! << 8) |
              (bytes[tiff + 6]! << 16) |
              (bytes[tiff + 7]! << 24)) >>>
            0
          : ((bytes[tiff + 4]! << 24) |
              (bytes[tiff + 5]! << 16) |
              (bytes[tiff + 6]! << 8) |
              bytes[tiff + 7]!) >>>
            0);
      if (ifd + 2 <= end) {
        var count = le
          ? bytes[ifd]! | (bytes[ifd + 1]! << 8)
          : (bytes[ifd]! << 8) | bytes[ifd + 1]!;
        for (var k = 0; k < count; k++) {
          var entry = ifd + 2 + k * 12;
          if (entry + 10 > end) {
            break;
          }
          var tag = le
            ? bytes[entry]! | (bytes[entry + 1]! << 8)
            : (bytes[entry]! << 8) | bytes[entry + 1]!;
          if (tag === 0x0112) {
            orientation = le
              ? bytes[entry + 8]! | (bytes[entry + 9]! << 8)
              : (bytes[entry + 8]! << 8) | bytes[entry + 9]!;
            break;
          }
        }
      }
    }
    i += 2 + length;
  }
  return null;
}

/**
 * The scale to decode an `iw` x `ih` image at (after its crop) for the
 * boxes it is drawn in, in device pixels: the largest box of its cover and
 * fill owners (`coverW` x `coverH`, which it must cover) and of its contain
 * owners (`containW` x `containH`, which it must fit), 0 where there is
 * none and Infinity for an owner that needs the source (scene contract
 * R10). The scale is quantized up to the next 1.25^k, so that a small
 * change of size decodes nothing again, never above 1 (the source), and
 * lowered so that neither side exceeds `max` (MAX_TEXTURE_SIZE). No box at
 * all reads as the source. The decoded size is `max(1, round(iw * s))` x
 * `max(1, round(ih * s))`.
 */
export function decodeScale(
  iw: number,
  ih: number,
  coverW: number,
  coverH: number,
  containW: number,
  containH: number,
  max: number,
): number {
  var cover = coverW / iw > coverH / ih ? coverW / iw : coverH / ih;
  var contain =
    containW / iw < containH / ih ? containW / iw : containH / ih;
  var s = cover > contain ? cover : contain;
  if (s > 0 && s < 1) {
    s = Math.pow(1.25, Math.ceil(Math.log(s) / Math.log(1.25)));
    if (s > 1) {
      s = 1;
    }
  } else {
    s = 1;
  }
  if (iw * s > max) {
    s = max / iw;
  }
  if (ih * s > max) {
    s = max / ih;
  }
  return s;
}

/**
 * The scale to rasterize an `iw` x `ih` SVG at for its boxes (decodeScale's):
 * exact, with no source size to stop at, and lowered so that neither side
 * exceeds `max`. 0 where the boxes give no size: none, or an owner that
 * needs the source (Infinity).
 */
export function vectorScale(
  iw: number,
  ih: number,
  coverW: number,
  coverH: number,
  containW: number,
  containH: number,
  max: number,
): number {
  const cover = Math.max(coverW / iw, coverH / ih);
  const contain = Math.min(containW / iw, containH / ih);
  const s = Math.max(cover, contain);
  return s === Infinity ? 0 : Math.min(s, max / iw, max / ih);
}

/** An SVG raster's side of `size` pixels: whole, and not one up for a division's rounding error. */
export const rasterSide = (size: number): number =>
  Math.max(1, Math.ceil(size - 1 / 64));
