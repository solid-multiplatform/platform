// The renderer's platform adapter over the native runtime: the window's GL
// surface, frames and timers, and local files and images.
import {
  Platform,
  imageError,
  type FetchInit,
  type FetchResponseType,
  type LoadSignal,
} from '@solid-multiplatform/renderer/platform';
import type { RendererMainSettings } from '@solid-multiplatform/renderer';
import { IMAGE_ACCEPT, mediaType, readFile, readText } from './assets.js';
import { DesktopBlob, blobBytes } from './globals.js';
import { abortError } from './services/request.js';

type Settings = Partial<RendererMainSettings>;

/** The window, as its size was last reported. */
export interface WindowMetrics {
  /** Layout units. */
  width: number;
  height: number;
  /** Drawing-buffer pixels per layout unit. */
  scale: number;
}

export function windowMetrics(): WindowMetrics {
  const window = __solid.window;
  if (window === undefined) {
    throw new Error('The desktop host needs a window: run without --headless');
  }
  const size = window.size();
  return {
    width: size.width,
    height: size.height,
    scale: size.pixelWidth / size.width,
  };
}

let width = 0;
let height = 0;

/**
 * What the renderer takes for its canvas: the window's drawing buffer. There
 * is one, it is sized through `sizeCanvas` only, and its context is never
 * lost, so the loss listener the renderer registers is never called.
 */
const surface = {
  get width(): number {
    return width;
  },
  get height(): number {
    return height;
  },
  getContext(kind: string): unknown {
    if (kind === '2d') return null;
    const gl = __solid.gl;
    if (gl === undefined) {
      throw new Error(
        'The desktop host needs a window: run without --headless',
      );
    }
    return gl;
  },
  addEventListener(type: string): void {
    if (type !== 'webglcontextlost') {
      throw new Error(`The desktop surface has no "${type}" event`);
    }
  },
  removeEventListener(): void {},
};

/** Where the renderer "appends" its canvas: the surface is the window's already. */
const container = { appendChild(): void {}, removeChild(): void {} };

function reportLoopError(error: unknown): void {
  console.error('Uncaught in a frame:', error);
}

/**
 * The signal of the fetch a Blob came from, and of an image decoded from
 * it: the renderer cancels a load with it while the image decodes, or is
 * resized after, and that stops then.
 */
const signals = new WeakMap<object, LoadSignal>();

/**
 * The images createImageBitmap made, and whether colour is multiplied by
 * alpha in them. Such an image is a source too: the renderer resizes one
 * that it had to decode at its own size (images design 4.6, R11).
 */
const premultiplied = new WeakMap<object, boolean>();

const named = (name: string, message: string): Error => {
  const error = new Error(message);
  error.name = name;
  return error;
};

const QUALITIES = ['pixelated', 'low', 'medium', 'high'];
const ORIENTATIONS = ['from-image', 'none', 'flipY'];

/**
 * createImageBitmap's options as the runtime's decoder takes them, checked
 * as a browser checks them: a resize side is a whole number up to 2^32 - 1
 * (TypeError otherwise) and not 0 (InvalidStateError); the enums are
 * theirs (TypeError).
 */
function decodeOptions(
  options: ImageBitmapOptions | undefined,
): SolidDecodeOptions {
  const given = options ?? {};
  // As in a browser, an image is premultiplied unless asked otherwise.
  const settings: SolidDecodeOptions = {
    premultiply: given.premultiplyAlpha !== 'none',
  };
  for (const name of ['resizeWidth', 'resizeHeight'] as const) {
    const value = given[name];
    if (value === undefined) continue;
    const side = Math.trunc(Number(value));
    if (!(side >= 0 && side <= 0xffffffff)) {
      throw new TypeError(
        `createImageBitmap: ${name} must be a number from 0 to 4294967295`,
      );
    }
    if (side === 0) {
      throw named('InvalidStateError', `createImageBitmap: ${name} is 0`);
    }
    settings[name] = side;
  }
  const quality = given.resizeQuality;
  if (quality !== undefined) {
    if (!QUALITIES.includes(quality)) {
      throw new TypeError(
        `createImageBitmap: resizeQuality "${String(quality)}" is not one of ${QUALITIES.join(', ')}`,
      );
    }
    settings.resizeQuality = quality;
  }
  const orientation = given.imageOrientation as string | undefined;
  if (orientation !== undefined) {
    if (!ORIENTATIONS.includes(orientation)) {
      throw new TypeError(
        `createImageBitmap: imageOrientation "${orientation}" is not one of ${ORIENTATIONS.join(', ')}`,
      );
    }
    settings.imageOrientation =
      orientation as SolidDecodeOptions['imageOrientation'];
  }
  return settings;
}

/**
 * createImageBitmap on the runtime's decode pool (native/src/images.rs):
 * EXIF orientation unless `imageOrientation: 'none'`, the source rectangle
 * in the oriented image's pixels, the resize, then flipY. A decode fails
 * as the renderer's contract asks (`imageError`, reason `decode` or
 * `unsupported`), and a cancelled one with an AbortError. The source is a
 * Blob or an image this made; that image keeps its alpha unless
 * `premultiplyAlpha` says otherwise, and stays open.
 */
function decode(
  source: unknown,
  x: number | undefined,
  y: number | undefined,
  w: number | undefined,
  h: number | undefined,
  options: ImageBitmapOptions | undefined,
): Promise<SolidDecodedImage> {
  return new Promise((resolve, reject) => {
    const image = source as SolidDecodedImage;
    const alpha = premultiplied.get(image);
    // An image's pixels go to the decoder as the image, which shares them.
    const input = alpha === undefined ? blobBytes(source) : image;
    if (input === undefined) {
      throw new TypeError(
        'createImageBitmap: only a Blob source or an image it made is implemented by the desktop host',
      );
    }
    if (alpha !== undefined && image.data.length === 0) {
      throw named(
        'InvalidStateError',
        'createImageBitmap: the image is closed',
      );
    }
    const settings = decodeOptions(options);
    if (alpha !== undefined) {
      const asked = options?.premultiplyAlpha;
      settings.premultiply =
        asked === 'premultiply' ? true : asked === 'none' ? false : alpha;
      settings.pixels = {
        width: image.width,
        height: image.height,
        premultiplied: alpha,
      };
    }
    if (w !== undefined && h !== undefined) {
      if (w === 0 || h === 0) {
        throw new RangeError(
          'createImageBitmap: the source rectangle has no area',
        );
      }
      // A rectangle drawn leftwards or upwards is the same rectangle.
      settings.x = w < 0 ? x! + w : x;
      settings.y = h < 0 ? y! + h : y;
      settings.width = Math.abs(w);
      settings.height = Math.abs(h);
    }
    const signal = signals.get(source as object);
    if (signal?.aborted === true) {
      reject(abortError('an image'));
      return;
    }
    const cancel = (): void => {
      __solid.cancelDecode(id);
      reject(abortError('an image'));
    };
    const id = __solid.decodeImage(input, settings, (error, decoded) => {
      if (signal !== undefined && signal.onabort === cancel) {
        signal.onabort = null;
      }
      if (error !== null) {
        reject(imageError(error.reason ?? 'decode', error.message));
      } else {
        premultiplied.set(decoded!, settings.premultiply === true);
        if (signal !== undefined) signals.set(decoded!, signal);
        resolve(decoded!);
      }
    });
    if (signal !== undefined) signal.onabort = cancel;
  });
}

const STRAIGHT: ImageBitmapOptions = { premultiplyAlpha: 'none' };

/**
 * The `<img>` the renderer's element paths (SVG) load: an object that
 * loads its `src` and then is an image source itself, with straight alpha
 * as an `<img>` has. The renderer no longer retries a failed
 * createImageBitmap decode with one.
 */
class DesktopImage {
  width = 0;
  height = 0;
  data: Uint8Array | null = null;
  crossOrigin: string | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private source = '';

  get src(): string {
    return this.source;
  }

  set src(url: string) {
    this.source = url;
    if (url === '') return;
    new Promise<ArrayBuffer>((resolve) => resolve(readFile(url)))
      .then((file) =>
        decode(
          new DesktopBlob([file]),
          undefined,
          undefined,
          undefined,
          undefined,
          STRAIGHT,
        ),
      )
      .then(
        (image) => {
          if (this.source !== url) return image.close();
          this.width = image.width;
          this.height = image.height;
          // Nothing closes an `<img>`: it keeps a copy, which the collector
          // counts and frees, and the decoded pixels go now.
          this.data = new Uint8Array(image.data);
          image.close();
          this.onload?.();
        },
        () => {
          if (this.source === url) this.onerror?.();
        },
      );
  }
}

export class DesktopPlatform extends Platform {
  /**
   * The window decides the size and the pixel ratio, images decode on the
   * runtime's own threads (so the renderer's worker and its start-up probes
   * are off), and animation frames always come, so no timer stands in for
   * one. An error in a frame is reported unless the app handles it.
   */
  override resolveSettings(settings: Settings): Settings {
    const window = windowMetrics();
    return {
      ...settings,
      appWidth: window.width,
      appHeight: window.height,
      deviceLogicalPixelRatio: 1,
      devicePhysicalPixelRatio: window.scale,
      resizable: true,
      numImageWorkers: 0,
      createImageBitmapSupport: 'full',
      premultiplyAlphaHonored: true,
      wakeFallbackDelay: 0,
      presentOnIdle: false,
      handleLoopError: settings.handleLoopError ?? reportLoopError,
    };
  }

  override createCanvas(): HTMLCanvasElement {
    return surface as unknown as HTMLCanvasElement;
  }

  override getElementById(): HTMLElement {
    return container as unknown as HTMLElement;
  }

  override sizeCanvas(_canvas: HTMLCanvasElement, w: number, h: number): void {
    width = Math.round(w);
    height = Math.round(h);
  }

  override requestAnimationFrame(callback: (time: number) => void): number {
    return requestAnimationFrame(callback);
  }

  override cancelAnimationFrame(handle: number): void {
    cancelAnimationFrame(handle);
  }

  override setTimeout(callback: () => void, ms: number): unknown {
    return setTimeout(callback, ms);
  }

  /** The loop takes back the wake it armed for an animation's delay. */
  override clearTimeout(handle: unknown): void {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  }

  override now(): number {
    return performance.now();
  }

  override createImageBitmap(
    source: ImageBitmapSource,
    sxOrOptions?: number | ImageBitmapOptions,
    sy?: number,
    sw?: number,
    sh?: number,
    options?: ImageBitmapOptions,
  ): Promise<ImageBitmap> {
    const decoded =
      typeof sxOrOptions === 'number'
        ? decode(source, sxOrOptions, sy, sw, sh, options)
        : decode(
            source,
            undefined,
            undefined,
            undefined,
            undefined,
            sxOrOptions,
          );
    return decoded as unknown as Promise<ImageBitmap>;
  }

  override createImage(): HTMLImageElement {
    return new DesktopImage() as unknown as HTMLImageElement;
  }

  /**
   * Local files, and http(s) through the runtime's client and HTTP cache
   * as an asset load (native/src/http.rs: behind the app's own requests, on
   * at most four of its six threads, 30 s an exchange). Failures are the
   * contract's (`imageError`). `init.signal` stops the request, and for a
   * Blob also its decode later; the load then rejects with an AbortError.
   * An image's GET asks for the formats the runtime decodes.
   */
  override fetch(
    url: string,
    type: FetchResponseType,
    init?: FetchInit,
  ): Promise<unknown> {
    const signal = init?.signal;
    if (type === 'json') return readText(url, { signal }).then(JSON.parse);
    if (type === 'arraybuffer') return readFile(url, { signal });
    return readFile(url, { signal, accept: IMAGE_ACCEPT }).then((file) => {
      const blob = new DesktopBlob([file], { type: mediaType(url) });
      if (signal !== undefined) signals.set(blob, signal);
      return blob;
    });
  }

  /** Images decode on the runtime's threads: there is no script worker. */
  override createWorker(_source: string): Worker | null {
    return null;
  }
}
