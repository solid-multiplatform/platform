import { isBase64Image } from '../../common/utils.js';
import {
  REQUEST_TIMEOUT,
  imageError,
  type Platform,
} from '../../platform/Platform.js';
import { decodeImageBlob, type DecodeBox } from './ImageWorker.js';
import { rasterSide, vectorScale } from './sniff.js';
import type { LoadedImage, SourceContext } from './sources.js';

/**
 * An SVG: a URL ending in .svg, with or without a query string (1.10), or
 * an SVG `data:` URL, percent-encoded or base64 (the platform's Svg and
 * Icon). createImageBitmap takes no SVG: loadSvg rasterizes it.
 */
export function isSvgImage(url: string): boolean {
  return (
    url.lastIndexOf('data:image/svg+xml', 0) === 0 ||
    /\.(svg)(\?.*)?$/.test(url)
  );
}

/**
 * A remote `<img>` load's timeout, as its timer reads it: the image and the
 * load's `reject` until the load settles, then nulls (`settled`).
 */
export interface ImageTimeout {
  img: HTMLImageElement | null;
  reject: ((error: Error) => void) | null;
}

/**
 * Fail `img`'s load with `message` (reason 'timeout') once REQUEST_TIMEOUT
 * has passed, and stop it: an `<img>` has no timeout of its own, and one that stalls would
 * hold its loader slot, and its connection, for good. Here and in
 * sources.ts's `<img>` path; the load's onload and onerror call `settled`.
 * The timer fires either way (Platform has no clearTimeout) and reads the
 * state first, so for a load already settled it builds no Error and holds
 * nothing of it. A function of its own because a closure keeps its whole
 * enclosing scope: the timer keeps only the state and the message.
 */
export function failAfterTimeout(
  platform: Platform,
  img: HTMLImageElement,
  reject: (error: Error) => void,
  message: string,
): ImageTimeout {
  const timeout: ImageTimeout = { img, reject };
  platform.setTimeout(() => {
    timedOut(timeout, message);
  }, REQUEST_TIMEOUT);
  return timeout;
}

/** The load `timeout` watches settled (null: no timeout was armed). */
export function settled(timeout: ImageTimeout | null): void {
  if (timeout !== null) {
    timeout.img = null;
    timeout.reject = null;
  }
}

function timedOut(timeout: ImageTimeout, message: string): void {
  const img = timeout.img;
  const reject = timeout.reject;
  if (img === null || reject === null) {
    return;
  }
  settled(timeout);
  // An emptied src ends the request; the error event that follows finds
  // no handler.
  img.onload = null;
  img.onerror = null;
  img.src = '';
  reject(imageError('timeout', message));
}

/** The first of the sizes above 0, else `last` (1.10 chained them with ||). */
function firstSize(
  a: number | null,
  b: number | null,
  c: number,
  last: number,
): number {
  if (a !== null && a > 0) {
    return a;
  }
  if (b !== null && b > 0) {
    return b;
  }
  return c > 0 ? c : last;
}

/**
 * A canvas whose pixels were copied out: its backing store goes now, not
 * at some later GC (TV memory).
 */
function freeCanvas(canvas: HTMLCanvasElement): void {
  canvas.width = 0;
  canvas.height = 0;
}

/**
 * Rasterize an SVG for a texture (ported from 1.10's loadSvg): decode it in
 * an `<img>`, draw it into a 2D canvas, and upload that. Its source size
 * (`srcW` x `srcH`: what `loaded` reports and contain, cover and autosize
 * fit, scene contract R9) is the texture's w/h, else the crop's, else the
 * SVG's own; the raster keeps its aspect ratio, whatever its owners' is. It
 * covers the largest box they draw it in (`box`, device pixels: their
 * layout size times the live pixel ratio; vectorScale), so it is sharp at
 * its size and a larger owner upgrades it (TextureStore); with no box (a
 * texture loaded by no node, an autosize owner) it is the source size times
 * the live pixel ratio (never below 1). Either way no side exceeds
 * MAX_TEXTURE_SIZE (`box[4]`). sw/sh crop the SVG itself. An ImageBitmap of
 * the canvas where createImageBitmap exists (already premultiplied), its
 * ImageData otherwise (straight: WebGL premultiplies). The canvas is shrunk
 * once its pixels are copied out.
 */
export function loadSvg(
  ctx: SourceContext,
  url: string,
  width: number | null,
  height: number | null,
  sx: number | null,
  sy: number | null,
  sw: number | null,
  sh: number | null,
  box: DecodeBox,
): Promise<LoadedImage> {
  const platform = ctx.platform;
  const img = platform.createImage();
  // Only remote URLs need cross-origin image requests.
  const remote = isBase64Image(url) === false;
  if (remote === true) {
    img.crossOrigin = 'anonymous';
  }
  return new Promise<void>((resolve, reject) => {
    const timeout = failAfterTimeout(
      platform,
      img,
      reject,
      `SVG loading timed out: ${url}`,
    );
    img.onload = () => {
      settled(timeout);
      resolve();
    };
    img.onerror = () => {
      settled(timeout);
      reject(new Error(`SVG loading failed: ${url}`));
    };
    img.src = url;
  }).then(() => {
    // An SVG that states no size (0 in some browsers) reads as 1 x 1.
    const srcW = firstSize(width, sw, img.naturalWidth, img.width) || 1;
    const srcH = firstSize(height, sh, img.naturalHeight, img.height) || 1;
    const max = box[4];
    const s =
      vectorScale(srcW, srcH, box[0], box[1], box[2], box[3], max) ||
      Math.min(Math.max(1, ctx.pixelRatio), max / srcW, max / srcH);
    const w = rasterSide(srcW * s);
    const h = rasterSide(srcH * s);
    const canvas = platform.createCanvas();
    canvas.width = w;
    canvas.height = h;
    const c2d = canvas.getContext('2d') as CanvasRenderingContext2D;
    if (sw !== null && sh !== null) {
      c2d.drawImage(img, sx ?? 0, sy ?? 0, sw, sh, 0, 0, w, h);
    } else {
      c2d.drawImage(img, 0, 0, w, h);
    }
    const imageData = (): LoadedImage => {
      const data = c2d.getImageData(0, 0, w, h);
      freeCanvas(canvas);
      return { data, w, h, premultiply: true, srcW, srcH, vector: true };
    };
    if (ctx.support === null) {
      return imageData();
    }
    return decodeImageBlob(
      platform.createImageBitmap as (
        ...args: unknown[]
      ) => Promise<ImageBitmap>,
      platform,
      canvas,
      false,
      null,
      null,
      null,
      null,
      false,
      false,
      null,
    ).then(({ data: bitmap }): LoadedImage => {
      freeCanvas(canvas);
      return {
        data: bitmap,
        w,
        h,
        premultiply: false,
        srcW,
        srcH,
        vector: true,
      };
    }, imageData);
  });
}
