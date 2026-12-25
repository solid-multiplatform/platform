import type { Platform } from '../../platform/Platform.js';
import { decodeImageBlob } from './ImageWorker.js';

const PROBE_TIMEOUT = 2000;

/**
 * One startup probe decode of a 1 x 1 image: a createImageBitmap that has
 * not answered in PROBE_TIMEOUT counts as unsupported (a late bitmap is
 * closed), so that a hung decoder cannot hold every image back. The probes
 * run once, before any image loads; image decodes themselves have no
 * deadline (decodeImageBlob).
 */
function probeBitmap(
  platform: Platform,
  blob: Blob,
  options = false,
  full = false,
  premultiply = false,
): Promise<ImageBitmap> {
  return inTime(
    platform,
    decodeImageBlob(
      platform.createImageBitmap as (
        ...args: unknown[]
      ) => Promise<ImageBitmap>,
      platform,
      blob,
      premultiply,
      full ? 0 : null,
      full ? 0 : null,
      full ? 1 : null,
      full ? 1 : null,
      options,
      full,
      null,
    ).then((decoded) => decoded.data),
  );
}

/**
 * `decoding`'s bitmap, or a rejection once PROBE_TIMEOUT has passed (a
 * bitmap that comes later is closed).
 */
function inTime(
  platform: Platform,
  decoding: Promise<ImageBitmap>,
): Promise<ImageBitmap> {
  return new Promise<ImageBitmap>((resolve, reject) => {
    let done = false;
    const timer = platform.setTimeout(() => {
      done = true;
      reject(new Error('createImageBitmap probe timed out'));
    }, PROBE_TIMEOUT);
    decoding.then(
      decoded => {
        if (done === true) {
          decoded.close?.();
          return;
        }
        done = true;
        platform.clearTimeout(timer);
        resolve(decoded);
      },
      (error: unknown) => {
        if (done === true) {
          return;
        }
        done = true;
        platform.clearTimeout(timer);
        reject(error);
      },
    );
  });
}

// Ported from 1.10 (main:src/core/lib/validateImageBitmap.ts). The
// premultiply probe drives a throwaway WebGL context of its own, not the
// renderer's, once at startup and only for premultiplyAlphaHonored: 'auto':
// the one place outside GlContext that touches a raw context, and the one
// readPixels (CLAUDE.md allows it in one-time startup probes). Promise
// chains, not async functions: the Chrome 38 floor has no generators, so an
// async function would need the regenerator runtime there.

export interface CreateImageBitmapSupport {
  basic: boolean; // Supports createImageBitmap(image)
  options: boolean; // Supports createImageBitmap(image, options)
  full: boolean; // Supports createImageBitmap(image, sx, sy, sw, sh, options)
  /**
   * resizeWidth / resizeHeight are honoured (probeResize): images decode
   * at the size they are drawn at (scene contract R10).
   */
  resize: boolean;
  // Whether `premultiplyAlpha: 'premultiply'` is actually HONORED (not just
  // accepted without throwing). null = could not determine. Older Safari/WebKit
  // accepts the option but ignores it, returning straight alpha: the source of
  // the edge-ghosting bug on those devices.
  premultiplyHonored: boolean | null;
}

export function validateCreateImageBitmap(
  platform: Platform,
): Promise<CreateImageBitmapSupport> {
  // Test if createImageBitmap is supported using a simple 1x1 PNG image
  // prettier-ignore
  const pngBinaryData = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47,
      0x0d, 0x0a, 0x1a, 0x0a, // PNG signature
      0x00, 0x00, 0x00, 0x0d, // IHDR chunk length
      0x49, 0x48, 0x44, 0x52, // "IHDR" chunk type
      0x00, 0x00, 0x00, 0x01, // Width: 1
      0x00, 0x00, 0x00, 0x01, // Height: 1
      0x01,                   // Bit depth: 1
      0x03,                   // Color type: Indexed
      0x00,                   // Compression method: Deflate
      0x00,                   // Filter method: None
      0x00,                   // Interlace method: None
      0x25, 0xdb, 0x56, 0xca, // CRC for IHDR
      0x00, 0x00, 0x00, 0x03, // PLTE chunk length
      0x50, 0x4c, 0x54, 0x45, // "PLTE" chunk type
      0x00, 0x00, 0x00,       // Palette entry: Black
      0xa7, 0x7a, 0x3d, 0xda, // CRC for PLTE
      0x00, 0x00, 0x00, 0x01, // tRNS chunk length
      0x74, 0x52, 0x4e, 0x53, // "tRNS" chunk type
      0x00,                   // Transparency for black: Fully transparent
      0x40, 0xe6, 0xd8, 0x66, // CRC for tRNS
      0x00, 0x00, 0x00, 0x0a, // IDAT chunk length
      0x49, 0x44, 0x41, 0x54, // "IDAT" chunk type
      0x08, 0xd7,             // Deflate header
      0x63, 0x60, 0x00, 0x00,
      0x00, 0x02, 0x00, 0x01, // Zlib-compressed data
      0xe2, 0x21, 0xbc, 0x33, // CRC for IDAT
      0x00, 0x00, 0x00, 0x00, // IEND chunk length
      0x49, 0x45, 0x4e, 0x44, // "IEND" chunk type
      0xae, 0x42, 0x60, 0x82, // CRC for IEND
    ]);

  const support: CreateImageBitmapSupport = {
    basic: false,
    options: false,
    full: false,
    resize: false,
    premultiplyHonored: null,
  };

  // Test basic createImageBitmap support: a failure rejects.
  let blob: Blob;
  let basic: Promise<ImageBitmap>;
  try {
    blob = new Blob([pngBinaryData], { type: 'image/png' });
    basic = probeBitmap(platform, blob);
  } catch (e) {
    return Promise.reject(e);
  }
  return basic
    .then(bitmap => {
      bitmap.close?.();
      support.basic = true;
      // Test createImageBitmap with options support
      return decodes(() => probeBitmap(platform, blob, true));
    })
    .then(options => {
      support.options = options;
      // Test createImageBitmap with full options support
      return decodes(() => probeBitmap(platform, blob, false, true));
    })
    .then(full => {
      support.full = full;
      return support.options === true || full === true
        ? probeResize(platform)
        : false;
    })
    .then(resize => {
      support.resize = resize;
      // premultiplyHonored is resolved separately by the caller (it may be a
      // forced override or an explicit opt-in to the probe), so it is left as
      // its default (null) here.
      return support;
    });
}

// A 2 x 2 opaque red PNG (RGBA), for the resize probe.
// prettier-ignore
const TWO_BY_TWO_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x02,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x72, 0xb6, 0x0d, 0x24, 0x00, 0x00, 0x00,
  0x14, 0x49, 0x44, 0x41, 0x54, 0x78, 0xda, 0x63, 0xfc, 0xcf, 0xc0, 0xf0,
  0x9f, 0x81, 0x81, 0x81, 0x81, 0x89, 0x01, 0x0a, 0x00, 0x1f, 0x17, 0x02,
  0x02, 0x9f, 0x40, 0x29, 0x85, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
]);

/**
 * Whether createImageBitmap honours resizeWidth / resizeHeight: a 2 x 2
 * PNG asked for at 1 x 1 must come back 1 px wide. Separate from `full`,
 * which is the crop form: a platform may take that and not resize. A
 * throw (the desktop host's decoder rejects resize options), a rejection,
 * a timeout or a 2 x 2 bitmap (old Chromium ignores dictionary members it
 * does not know) is false. Once, at startup.
 */
export function probeResize(platform: Platform): Promise<boolean> {
  let decoding: Promise<ImageBitmap>;
  try {
    decoding = platform.createImageBitmap(
      new Blob([TWO_BY_TWO_PNG], { type: 'image/png' }),
      {
        premultiplyAlpha: 'none',
        colorSpaceConversion: 'none',
        imageOrientation: 'none',
        resizeWidth: 1,
        resizeHeight: 1,
        resizeQuality: 'medium',
      } as ImageBitmapOptions,
    );
  } catch (e) {
    return Promise.resolve(false);
  }
  return inTime(platform, decoding).then(
    bitmap => {
      const width = bitmap.width;
      bitmap.close?.();
      return width === 1;
    },
    () => false,
  );
}

/**
 * Whether `decode` gives a bitmap, which it closes: false when the call
 * throws, its promise rejects or the close throws, as the try blocks of the
 * async version read.
 */
function decodes(decode: () => Promise<ImageBitmap>): Promise<boolean> {
  let pending: Promise<ImageBitmap>;
  try {
    pending = decode();
  } catch (e) {
    return Promise.resolve(false);
  }
  return pending
    .then(bitmap => {
      bitmap.close?.();
      return true;
    })
    .catch(() => false);
}

// 1x1 PNG, color type 6 (RGBA), single pixel = (255, 0, 0, 128) in straight
// (un-premultiplied) alpha. Decoding this real PNG blob exercises the same
// image-decode pipeline that actual textures use, which on embedded WebKit
// forks can honor `premultiplyAlpha` differently from the raw
// ImageData->createImageBitmap path (some decoders ignore the option on the
// PNG path while honoring it for ImageData). Detecting via the path real
// images take is what makes this correct on devices like the Movistar STB.
// prettier-ignore
const STRAIGHT_ALPHA_TEST_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00,
  0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0xf8, 0xcf, 0xc0, 0xd0,
  0x00, 0x00, 0x04, 0x81, 0x01, 0x80, 0x2c, 0x55, 0xce, 0xb0, 0x00, 0x00,
  0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

/**
 * Determine whether `createImageBitmap(..., { premultiplyAlpha: 'premultiply' })`
 * is actually honored by this browser.
 *
 * Strategy: decode a known straight-alpha pixel (255, 0, 0, 128) delivered as
 * a real PNG blob through createImageBitmap with 'premultiply', upload it to a
 * WebGL texture with GL-side premultiply DISABLED (so we observe the bitmap's
 * own state), then read the raw texel back via a framebuffer.
 *
 *  - honored   -> red comes back premultiplied (~128)
 *  - ignored   -> red comes back straight (~255)  [older Safari/WebKit,
 *                 Movistar-class embedded STBs]
 *
 * A real PNG blob (not ImageData) is used deliberately: it matches the code
 * path real textures take, and some embedded devices don't even support
 * ImageData->createImageBitmap (the old ImageData probe returned null there,
 * silently disabling detection on exactly the devices that needed it).
 *
 * @returns true if honored, false if ignored, null if it couldn't be measured
 * (no WebGL, createImageBitmap unsupported, framebuffer incomplete, etc.):
 * the caller should treat null as "unknown". It rejects when a GL call
 * throws (texImage2D refusing the bitmap), which the caller treats alike.
 */
export function detectPremultiplyAlphaHonored(
  platform: Platform,
): Promise<boolean | null> {
  let decoded: Promise<ImageBitmap>;
  try {
    const blob = new Blob([STRAIGHT_ALPHA_TEST_PNG], { type: 'image/png' });
    decoded = probeBitmap(platform, blob, true, false, true);
  } catch (e) {
    return Promise.resolve(null);
  }
  return decoded.then(
    bitmap => readBack(platform, bitmap),
    () => null,
  );
}

/**
 * The probe's GL half: upload `bitmap` with GL-side premultiply off and read
 * its texel back. Null without WebGL or a complete framebuffer; a GL call
 * that throws rejects the probe.
 */
function readBack(platform: Platform, bitmap: ImageBitmap): boolean | null {
  const canvas = platform.createCanvas();
  canvas.width = 1;
  canvas.height = 1;
  let gl = canvas.getContext('webgl') as WebGLRenderingContext | null;
  if (gl === null) {
    gl = canvas.getContext(
      'experimental-webgl',
    ) as WebGLRenderingContext | null;
  }
  if (gl === null) {
    bitmap.close?.();
    return null;
  }

  // Whatever throws in between (once, at startup), the context is released:
  // see the finally block.
  try {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    // Critical: do NOT let GL premultiply. We want to observe whatever state
    // the bitmap itself is in.
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);

    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      tex,
      0,
    );

    let result: boolean | null = null;
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) {
      const px = new Uint8Array(4);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      // Straight red reads ~255; premultiplied red reads ~128. Split at the
      // midpoint to tolerate rounding/colorspace drift.
      result = px[0]! < 192;
    }

    gl.deleteFramebuffer(fb);
    gl.deleteTexture(tex);
    return result;
  } finally {
    bitmap.close?.();
    // Release this throwaway context immediately. Embedded TV browsers cap
    // the number of live WebGL contexts very low; since this probe runs
    // AFTER the main render context is created, a leaked context here is the
    // newest one and its lingering presence can push the page over the
    // limit, evicting the OLDEST context (the live render context), which
    // then fails every createTexture. Don't wait for GC to reclaim the
    // canvas; drop it now.
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
