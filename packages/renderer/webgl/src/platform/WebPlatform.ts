import {
  Platform,
  REQUEST_TIMEOUT,
  imageError,
  type FetchInit,
  type FetchResponseType,
  type RasterizedGlyph,
} from './Platform.js';

/** A request the renderer cancelled (LoadSignal): its outcome is ignored. */
function cancelled(url: string): Error {
  const error = imageError('network', `Cancelled loading ${url}`);
  error.name = 'AbortError';
  return error;
}

/** The browser platform (spec 12.3). */
export class WebPlatform extends Platform {
  /** present() wrote 0.999 last: the next writes 1. */
  private presented = false;
  /**
   * The 2D context glyphs are measured and drawn with, on one canvas made
   * at the first call and reused (grown, never shrunk); null before.
   */
  private glyphContext: CanvasRenderingContext2D | null = null;
  /** The CSS font the context is set to: ctx.font parses on every write. */
  private glyphFont = '';

  override createCanvas(): HTMLCanvasElement {
    return document.createElement('canvas');
  }

  override getElementById(id: string): HTMLElement | null {
    return document.getElementById(id);
  }

  override sizeCanvas(
    canvas: HTMLCanvasElement,
    width: number,
    height: number,
    logicalWidth: number,
    logicalHeight: number,
  ): void {
    canvas.width = width;
    canvas.height = height;
    // An OffscreenCanvas has no style; a DOM canvas presents at the
    // logical size.
    const style = canvas.style;
    if (style !== undefined && style !== null) {
      style.width = `${logicalWidth}px`;
      style.height = `${logicalHeight}px`;
    }
  }

  override requestAnimationFrame(callback: (time: number) => void): number {
    return requestAnimationFrame(callback);
  }

  override cancelAnimationFrame(handle: number): void {
    cancelAnimationFrame(handle);
  }

  override setTimeout(
    callback: () => void,
    ms: number,
  ): ReturnType<typeof setTimeout> {
    return setTimeout(callback, ms);
  }

  override clearTimeout(handle: unknown): void {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  }

  /** document.hidden (unprefixed since Chrome 33). */
  override hidden(): boolean {
    return typeof document !== 'undefined' && document.hidden === true;
  }

  /**
   * Flip the canvas's opacity between 1 and 0.999: the style change makes
   * WebKit repaint, which shows the WebGL frame it holds (verified on Xumo,
   * WPE WebKit 601). Each write changes the computed value, so none is a
   * no-op, the first included (from an unset opacity, which reads as 1);
   * 0.999 shows no difference. An OffscreenCanvas has no style.
   */
  override present(canvas: HTMLCanvasElement): void {
    const style = canvas.style;
    if (style === undefined || style === null) {
      return;
    }
    const presented = this.presented === false;
    this.presented = presented;
    style.opacity = presented === true ? '0.999' : '1';
  }

  /**
   * performance.now(): monotonic, unlike Date.now(), which an NTP step can
   * move backwards on a set left on for days. On the reference TV it is
   * clamped to 1 ms and costs about 1 us a call, so it is read rarely.
   */
  override now(): number {
    return performance.now();
  }

  /**
   * Feature-detected: Chrome 38 to 49 have no createImageBitmap, and this
   * rejection is what the startup probe reads as "use the `<img>` path".
   */
  override createImageBitmap(
    source: ImageBitmapSource,
    sxOrOptions?: number | ImageBitmapOptions,
    sy?: number,
    sw?: number,
    sh?: number,
    options?: ImageBitmapOptions,
  ): Promise<ImageBitmap> {
    if (typeof createImageBitmap !== 'function') {
      return Promise.reject(new Error('createImageBitmap is not supported'));
    }
    // The one-argument form, not (source, undefined): Chrome 50 and 51
    // pick the overload by argument count and reject the two-argument call.
    if (sxOrOptions === undefined) {
      return createImageBitmap(source);
    }
    if (typeof sxOrOptions === 'number') {
      return createImageBitmap(
        source,
        sxOrOptions,
        sy as number,
        sw as number,
        sh as number,
        options,
      );
    }
    return createImageBitmap(source, sxOrOptions);
  }

  override createImage(): HTMLImageElement {
    return new Image();
  }

  /**
   * The glyph canvas's context with its font set, made at the first call;
   * null where there is no 2D canvas. It asks to be read often, so the
   * browser keeps it on the CPU (an older one ignores the attribute).
   */
  private glyphText(font: string): CanvasRenderingContext2D | null {
    let ctx = this.glyphContext;
    if (ctx === null) {
      if (typeof document === 'undefined') {
        return null;
      }
      ctx = document.createElement('canvas').getContext('2d', {
        willReadFrequently: true,
      }) as CanvasRenderingContext2D | null;
      if (ctx === null) {
        return null;
      }
      this.glyphContext = ctx;
    }
    if (this.glyphFont !== font) {
      ctx.font = font;
      this.glyphFont = font;
    }
    return ctx;
  }

  override measureGlyph(
    text: string,
    px: number,
    family: string,
    weight: number,
  ): number | null {
    const ctx = this.glyphText(`${weight} ${px}px ${family}`);
    return ctx === null ? null : ctx.measureText(text).width;
  }

  /**
   * fillText, then getImageData: the ink box is scanned from the alpha
   * (TextMetrics' actualBoundingBox arrived in Chrome 77, above the Chrome
   * 38 floor). The glyph is filled black, so a pixel with any colour is the
   * glyph's own: an emoji's, which comes back null.
   */
  override rasterizeGlyph(
    text: string,
    px: number,
    family: string,
    weight: number,
  ): RasterizedGlyph | null {
    const font = `${weight} ${px}px ${family}`;
    const ctx = this.glyphText(font);
    if (ctx === null) {
      return null;
    }
    const canvas = ctx.canvas;
    const advance = ctx.measureText(text).width;
    // Room for ink past the advance on either side (a mark that hangs left
    // of the pen, an italic or a wide glyph's overhang) and for stacked
    // marks above the ascender and below the descender.
    const ox = Math.ceil(px * 0.5);
    const above = Math.ceil(px * 1.25);
    const w = ox + Math.ceil(advance + px * 0.5);
    const h = above + Math.ceil(px * 0.75);
    if (canvas.width < w || canvas.height < h) {
      // Resizing clears the canvas and resets the context: the font is set
      // again.
      canvas.width = Math.max(canvas.width, w);
      canvas.height = Math.max(canvas.height, h);
      ctx.font = font;
    } else {
      // All of it: the last glyph's ink may reach past its own box.
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
    ctx.fillText(text, ox, above);
    const data = ctx.getImageData(0, 0, w, h).data;
    let x0 = w;
    let y0 = h;
    let x1 = -1;
    let y1 = -1;
    for (let y = 0; y < h; y++) {
      const row = y * w * 4;
      for (let x = 0; x < w; x++) {
        const i = row + x * 4;
        if (data[i + 3] === 0) {
          continue;
        }
        if ((data[i]! | data[i + 1]! | data[i + 2]!) !== 0) {
          return null;
        }
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        y1 = y;
      }
    }
    if (x1 < 0) {
      return { alpha: new Uint8Array(0), width: 0, height: 0, left: 0, top: 0 };
    }
    const width = x1 - x0 + 1;
    const height = y1 - y0 + 1;
    const alpha = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) {
      const row = ((y0 + y) * w + x0) * 4 + 3;
      const out = y * width;
      for (let x = 0; x < width; x++) {
        alpha[out + x] = data[row + x * 4]!;
      }
    }
    return { alpha, width, height, left: x0 - ox, top: y0 - above };
  }

  /**
   * XMLHttpRequest rather than window.fetch, which arrived in Chrome 42 and
   * cannot read `file://`, and which the NativeScript hosts polyfill. Its
   * own events tell the failures apart: `load` for any response (a status
   * that is not 2xx is reason 'http'), `error` for none ('network'),
   * `timeout` for REQUEST_TIMEOUT ('timeout', the request's own timer); a
   * URL it refuses to open is 'unsupported'. The signal aborts the request;
   * the rejection that follows is ignored.
   */
  override fetch(
    url: string,
    responseType: FetchResponseType,
    init?: FetchInit,
  ): Promise<unknown> {
    const signal = init === undefined ? undefined : init.signal;
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.responseType = responseType;
      xhr.onload = (): void => {
        const status = xhr.status;
        if (
          (status >= 200 && status < 300) ||
          (status === 0 && xhr.response !== null)
        ) {
          resolve(xhr.response);
          return;
        }
        reject(
          status > 0
            ? imageError(
                'http',
                `HTTP ${status} ${xhr.statusText} loading ${url}`,
                status,
              )
            : imageError('network', `No response loading ${url}`),
        );
      };
      xhr.onerror = (): void => {
        reject(imageError('network', `Network error loading ${url}`));
      };
      xhr.ontimeout = (): void => {
        reject(
          imageError(
            'timeout',
            `No response in ${REQUEST_TIMEOUT} ms loading ${url}`,
          ),
        );
      };
      xhr.onabort = (): void => {
        reject(cancelled(url));
      };
      if (signal !== undefined) {
        if (signal.aborted === true) {
          reject(cancelled(url));
          return;
        }
        signal.onabort = (): void => {
          xhr.abort();
        };
      }
      try {
        xhr.open('GET', url, true);
        xhr.timeout = REQUEST_TIMEOUT;
        xhr.send(null);
      } catch (e) {
        // A URL the transport refuses outright (open throws a SyntaxError):
        // no request was made, and none would succeed, as the worker says.
        reject(
          imageError(
            'unsupported',
            `${e instanceof Error ? e.message : String(e)} loading ${url}`,
          ),
        );
      }
    });
  }

  /**
   * A worker from a `blob:` URL, revoked once the worker holds the script.
   * `new Worker` throws outright under a CSP without `blob:` workers: null
   * then, and images decode on the main thread.
   */
  override createWorker(source: string): Worker | null {
    if (typeof Worker === 'undefined') {
      return null;
    }
    const url = URL.createObjectURL(
      new Blob([source], { type: 'application/javascript' }),
    );
    let worker: Worker | null = null;
    try {
      worker = new Worker(url);
    } catch (e) {
      worker = null;
    }
    URL.revokeObjectURL(url);
    return worker;
  }
}
