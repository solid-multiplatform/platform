import type { SceneImageFailure } from '../../../../contracts.js';
import {
  REQUEST_TIMEOUT,
  imageError,
  type Platform,
} from '../../platform/Platform.js';
import type { CreateImageBitmapSupport } from './probes.js';
import { decodeScale, sniffImage, type SniffedImage } from './sniff.js';

/**
 * What a decode produced: the bitmap, whether WebGL must premultiply it,
 * and the source's size after the crop (`srcW` x `srcH`), which the bitmap
 * is smaller than when it was decoded at its box.
 */
export interface DecodedImage {
  data: ImageBitmap;
  premultiplyAlpha: boolean;
  srcW: number;
  srcH: number;
}

/**
 * The boxes a record is decoded for, in device pixels, as decodeScale takes
 * them: [coverW, coverH, containW, containH, maxTextureSize] (TextureStore).
 */
export type DecodeBox = [number, number, number, number, number];

type Settle = [(value: DecodedImage) => void, (reason: Error) => void];

/**
 * Decode an image blob with createImageBitmap: the one copy of that logic,
 * for the image worker and for main-thread decoding alike (ported from
 * 1.10). `premultiplyAlpha` in the result means "WebGL premultiplies this
 * on upload": where the device ignores the premultiply option
 * (`premultiplyHonored` false) a straight bitmap is asked for instead.
 *
 * With a `box` (the platform resizes: the startup probe), the image is
 * decoded at the size decodeScale gives for it, in one call with
 * `resizeWidth`/`resizeHeight` (quality 'medium': 'high' is slow on TVs)
 * when its size is known before decoding: the crop's, else `sniffed`, the
 * header's. When it is not (no header read, or an orientation that may
 * swap the sides: scene contract R11), the image is decoded at its source
 * size, that bitmap's size is the source's, and a second createImageBitmap
 * of the bitmap resizes it, so nothing is distorted whatever the platform
 * does with EXIF; should that second call fail, the source bitmap is kept.
 * Without a box the image is decoded at its source size, as before. Its
 * options never ask for `imageOrientation: 'from-image'`, which old TV
 * Chromium rejects.
 *
 * ES5 only (CLAUDE.md: worker source is stringified ES5): the worker gets
 * this function as source text, so it may not reference anything outside
 * itself (`scale` is decodeScale, passed in), and no build may inject
 * helpers into it (see createImageWorker for the function rule that
 * follows). `create` is called with `createThis` as its receiver, so the
 * main thread can pass `platform.createImageBitmap` without binding it.
 *
 * No deadline: a decode waits for its turn on the platform's decoder, and
 * a slow device's queue is no failure. A rejection is the decode's
 * failure; nothing decodes the image again on the main thread.
 */
export function decodeImageBlob(
  create: (...args: unknown[]) => Promise<ImageBitmap>,
  createThis: unknown,
  blob: Blob | HTMLCanvasElement,
  premultiplyAlpha: boolean | null,
  sx: number | null,
  sy: number | null,
  sw: number | null,
  sh: number | null,
  supportsOptions: boolean,
  supportsFull: boolean,
  premultiplyHonored: boolean | null,
  box?: DecodeBox | null,
  sniffed?: SniffedImage | null,
  scale?: typeof decodeScale,
): Promise<DecodedImage> {
  var withAlphaChannel =
    premultiplyAlpha !== undefined && premultiplyAlpha !== null
      ? premultiplyAlpha
      : typeof (blob as Blob).type === 'string' &&
        (blob as Blob).type.indexOf('image/png') !== -1;
  var useGlPremultiply =
    withAlphaChannel === true && premultiplyHonored === false;
  var alpha =
    withAlphaChannel === true && useGlPremultiply === false
      ? 'premultiply'
      : 'none';
  var options: Record<string, unknown> = {
    premultiplyAlpha: alpha,
    colorSpaceConversion: 'none',
    imageOrientation: 'none',
  };
  var crop = supportsFull === true && sw !== null && sh !== null;
  var resize =
    box !== undefined && box !== null && scale !== undefined && scale !== null;
  // The size before decoding, when it is known: the crop's, else the
  // header's unless its orientation may swap the sides.
  var iw = 0;
  var ih = 0;
  if (resize === true) {
    if (crop === true) {
      iw = sw!;
      ih = sh!;
    } else if (
      sniffed !== undefined &&
      sniffed !== null &&
      sniffed.swaps === false
    ) {
      iw = sniffed.w;
      ih = sniffed.h;
    }
  }
  var tw = 0;
  var th = 0;
  if (iw > 0 && ih > 0) {
    var s = scale!(iw, ih, box![0], box![1], box![2], box![3], box![4]);
    if (s < 1) {
      tw = Math.max(1, Math.round(iw * s));
      th = Math.max(1, Math.round(ih * s));
      options.resizeWidth = tw;
      options.resizeHeight = th;
      options.resizeQuality = 'medium';
    }
  }
  return new Promise<DecodedImage>(function (resolve, reject) {
    var pending: Promise<ImageBitmap>;
    try {
      if (crop === true) {
        pending = create.call(
          createThis,
          blob,
          sx === null ? 0 : sx,
          sy === null ? 0 : sy,
          sw,
          sh,
          options,
        );
      } else if (supportsOptions === false && supportsFull === false) {
        // Chrome 50 to 52: no options. The browser default premultiplies, so
        // WebGL must not premultiply again, except where the default returns
        // straight alpha (premultiplyHonored false).
        pending = create.call(createThis, blob);
      } else {
        pending = create.call(createThis, blob, options);
      }
    } catch (error) {
      reject(error);
      return;
    }
    pending.then(function (data) {
      var w = data.width;
      var h = data.height;
      // At its box (the size known before), or at the source's size.
      if (resize === false || iw > 0) {
        resolve({
          data: data,
          premultiplyAlpha: useGlPremultiply,
          srcW: tw > 0 ? iw : w,
          srcH: tw > 0 ? ih : h,
        });
        return;
      }
      // Decoded at the source's size, whatever it is: resized now.
      var s2 = scale!(w, h, box![0], box![1], box![2], box![3], box![4]);
      if (s2 >= 1) {
        resolve({
          data: data,
          premultiplyAlpha: useGlPremultiply,
          srcW: w,
          srcH: h,
        });
        return;
      }
      var resized: Promise<ImageBitmap>;
      try {
        resized = create.call(createThis, data, {
          premultiplyAlpha: alpha,
          colorSpaceConversion: 'none',
          imageOrientation: 'none',
          resizeWidth: Math.max(1, Math.round(w * s2)),
          resizeHeight: Math.max(1, Math.round(h * s2)),
          resizeQuality: 'medium',
        });
      } catch (error) {
        resized = Promise.reject(error);
      }
      resized.then(
        function (small) {
          if (typeof data.close === 'function') {
            data.close();
          }
          resolve({
            data: small,
            premultiplyAlpha: useGlPremultiply,
            srcW: w,
            srcH: h,
          });
        },
        function () {
          resolve({
            data: data,
            premultiplyAlpha: useGlPremultiply,
            srcW: w,
            srcH: h,
          });
        },
      );
    }, reject);
  });
}

/**
 * The worker's script, run as `(createImageWorker)(decodeImageBlob,
 * sniffImage, decodeScale)`: XHR the image, decode it with the shared
 * decoder, post the bitmap back (transferred) with the source's size.
 * Capability flags and the request timeout arrive once, in an init
 * message, as data: a minifier renames locals, so nothing may be patched
 * into this source. ES5 only, like decodeImageBlob.
 *
 * A request with a `box` (the platform resizes) is read as an ArrayBuffer,
 * so that its header gives the size before the decode (sniffImage), and
 * decoded from a Blob of those bytes (one copy of the encoded image), typed
 * as the response was; one without is read as a Blob, as before.
 *
 * A failure is posted as `{ id, reason, status, message, name }`, the
 * reason the scene contract's (SceneImageFailure): a status other than 2xx
 * (or 0, a `file://` load) is 'http' with the status, an XHR error
 * 'network', its timeout 'timeout', a decode rejection 'decode', a URL the
 * XHR refuses 'unsupported'.
 *
 * No function inside this one or decodeImageBlob has a name, nor is one
 * assigned to a plain variable (a property is fine): a bundler that keeps
 * function names (esbuild `keepNames`, which an app may turn on) wraps each
 * such function in a call to its `__name` helper, which does not exist in
 * the worker, so every request would fail and every image fall back to the
 * main thread.
 */
function createImageWorker(
  decode: typeof decodeImageBlob,
  sniff: typeof sniffImage,
  scale: typeof decodeScale,
): void {
  var supportsOptions = false;
  var supportsFull = false;
  var premultiplyHonored: boolean | null = false;
  var timeout = 0;
  var scope = self as unknown as {
    onmessage: (event: { data: Record<string, unknown> }) => void;
    postMessage: (message: unknown, transfer?: unknown[]) => void;
  };

  scope.onmessage = function (event) {
    var request = event.data;
    if (request.init === true) {
      supportsOptions = request.supportsOptions as boolean;
      supportsFull = request.supportsFull as boolean;
      premultiplyHonored = request.premultiplyHonored as boolean | null;
      timeout = request.timeout as number;
      return;
    }
    var id = request.id;
    var src = request.src as string;
    var box = request.box as DecodeBox | null;
    // A request that throws (xhr.open on a URL it cannot parse) fails alone:
    // uncaught, the error would take the worker down for every image.
    try {
      var xhr = new XMLHttpRequest();
      xhr.open('GET', src, true);
      xhr.responseType = box !== null ? 'arraybuffer' : 'blob';
      // One that stalls fails rather than hold a loader slot for good.
      xhr.timeout = timeout;
      xhr.onload = function () {
        // WebOS and Tizen report 0 for a file:// load.
        var status = xhr.status;
        if ((status < 200 || status >= 300) && status !== 0) {
          scope.postMessage({
            id: id,
            reason: 'http',
            status: status,
            message: 'HTTP ' + status + ' loading ' + src,
          });
          return;
        }
        var body = xhr.response as Blob | ArrayBuffer;
        var sniffed: SniffedImage | null = null;
        if (box !== null) {
          sniffed = sniff(new Uint8Array(body as ArrayBuffer));
          var type = xhr.getResponseHeader('Content-Type');
          body = new Blob([body], {
            type:
              type !== null && type !== ''
                ? type
                : sniffed !== null
                ? sniffed.type
                : '',
          });
        }
        decode(
          createImageBitmap as (...args: unknown[]) => Promise<ImageBitmap>,
          undefined,
          body as Blob,
          request.premultiplyAlpha as boolean | null,
          request.sx as number | null,
          request.sy as number | null,
          request.sw as number | null,
          request.sh as number | null,
          supportsOptions,
          supportsFull,
          premultiplyHonored,
          box,
          sniffed,
          scale,
        ).then(
          function (result) {
            scope.postMessage({ id: id, data: result }, [result.data]);
          },
          function (error: Error) {
            scope.postMessage({
              id: id,
              reason: 'decode',
              message: error.message,
              name: error.name,
            });
          },
        );
      };
      xhr.onerror = function () {
        scope.postMessage({
          id: id,
          reason: 'network',
          message: 'Network error loading ' + src,
        });
      };
      xhr.ontimeout = function () {
        scope.postMessage({
          id: id,
          reason: 'timeout',
          message: 'No response in ' + timeout + ' ms loading ' + src,
        });
      };
      xhr.send();
    } catch (e) {
      scope.postMessage({
        id: id,
        reason: 'unsupported',
        message: String(e instanceof Error ? e.message : e),
      });
    }
  };
}

/** The worker's source text. */
export function imageWorkerSource(): string {
  return `(${createImageWorker.toString()})(${decodeImageBlob.toString()},${sniffImage.toString()},${decodeScale.toString()})`.replace(
    '"use strict";',
    '',
  );
}

/**
 * Exactly one image worker (spec 9.3; measured: one beats a pool on a
 * 4-core TV, which competes with the main thread), spawned through
 * `platform.createWorker`. One request per message, sent at once: batching
 * them was measured to buy nothing.
 */
export class ImageWorkerManager {
  /**
   * The worker runs; false sends every image to the main thread (it could
   * not be started, or it crashed), or nowhere after destroy().
   */
  available: boolean;
  /**
   * The worker crashed: the requests it had in flight load on the main
   * thread instead (sources.ts). Not after destroy(), which ends them.
   */
  crashed = false;
  /** Called when a crash makes the worker unavailable (the Loader). */
  onUnavailable: (() => void) | null = null;
  private worker: Worker | null;
  private readonly pending = new Map<number, Settle>();
  private nextId = 0;

  constructor(platform: Platform, support: CreateImageBitmapSupport) {
    const worker = platform.createWorker(imageWorkerSource());
    this.worker = worker;
    this.available = worker !== null;
    if (worker === null) {
      return;
    }
    worker.onmessage = (event: MessageEvent) => {
      this.reply(event.data as Record<string, unknown>);
    };
    const crash = (event: unknown): void => {
      this.crash(event);
    };
    worker.onerror = crash;
    worker.onmessageerror = crash;
    // Constant for the worker's lifetime, and delivered before any request:
    // messages to a worker arrive in order.
    worker.postMessage({
      init: true,
      supportsOptions: support.options,
      supportsFull: support.full,
      premultiplyHonored: support.premultiplyHonored,
      timeout: REQUEST_TIMEOUT,
    });
  }

  /**
   * Fetch and decode `src` in the worker, cropped when sw and sh are set,
   * at its `box` when one is given (decodeImageBlob).
   */
  getImage(
    src: string,
    premultiplyAlpha: boolean | null,
    sx: number | null,
    sy: number | null,
    sw: number | null,
    sh: number | null,
    box: DecodeBox | null,
  ): Promise<DecodedImage> {
    const worker = this.worker;
    if (worker === null) {
      return Promise.reject(new Error('No image worker available'));
    }
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.pending.set(id, [resolve, reject]);
      worker.postMessage({ id, src, premultiplyAlpha, sx, sy, sw, sh, box });
    });
  }

  /** Requests the worker has not answered yet. */
  get inFlight(): number {
    return this.pending.size;
  }

  /**
   * Renderer.destroy: stop the worker for good. The requests in flight are
   * rejected and later ones refused, so none hangs; it is no crash (no
   * onUnavailable, nothing loads on the main thread instead).
   */
  destroy(): void {
    const worker = this.worker;
    this.worker = null;
    this.available = false;
    if (worker !== null) {
      worker.terminate();
    }
    this.rejectAll('Image worker destroyed');
  }

  private reply(message: Record<string, unknown>): void {
    const id = message.id as number;
    const settle = this.pending.get(id);
    if (settle === undefined) {
      return;
    }
    this.pending.delete(id);
    const reason = message.reason as SceneImageFailure | undefined;
    if (reason !== undefined) {
      const failure = imageError(
        reason,
        message.message as string,
        message.status as number | undefined,
      );
      if (typeof message.name === 'string') failure.name = message.name;
      settle[1](failure);
    } else {
      settle[0](message.data as DecodedImage);
    }
  }

  /**
   * A crash cannot be tied to one request: fail them all rather than hang
   * them. The worker may be dead (some browsers report a worker script that
   * may not run, under a CSP, as an error event rather than a throw), so it
   * is stopped and later images decode on the main thread.
   */
  private crash(event: unknown): void {
    const text = (event as { message?: unknown } | null)?.message;
    this.rejectAll(
      typeof text === 'string' && text !== ''
        ? text
        : 'Image worker encountered an unrecoverable error',
    );
    const worker = this.worker;
    if (worker === null) {
      return;
    }
    this.worker = null;
    this.available = false;
    this.crashed = true;
    worker.terminate();
    if (this.onUnavailable !== null) {
      this.onUnavailable();
    }
  }

  /** Fail every request in flight with `message`. */
  private rejectAll(message: string): void {
    const pending = this.pending;
    pending.forEach(settle => {
      settle[1](new Error(message));
    });
    pending.clear();
  }
}
