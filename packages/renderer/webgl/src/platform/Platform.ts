import type { RendererSettings } from '../settings.js';
import type {
  SceneImageError,
  SceneImageFailure,
} from '../../../contracts.js';

/**
 * What `Platform.fetch` resolves with: a Blob, an ArrayBuffer, or parsed
 * JSON (an SDF font's atlas description; an engine without
 * `responseType = 'json'` may resolve the text instead, which the font
 * loader parses).
 */
export type FetchResponseType = 'blob' | 'arraybuffer' | 'json';

/**
 * A cancellation token for `Platform.fetch`, with no dependency on
 * AbortController (Hermes, old TV engines lack it).
 */
export interface LoadSignal {
  /** True once the renderer cancelled the request. */
  readonly aborted: boolean;
  /**
   * Set by the platform when it starts the request; the renderer calls it
   * once when it cancels.
   */
  onabort: (() => void) | null;
}

/** What `Platform.fetch` takes besides the URL. */
export interface FetchInit {
  signal?: LoadSignal;
}

/**
 * The error a host rejects a fetch with: the scene contract's image error,
 * with `reason` (and `status` for 'http'). `Platform.fetch` rejects with
 * these, and so may a host's `createImageBitmap` ('decode', 'unsupported').
 */
export function imageError(
  reason: SceneImageFailure,
  message: string,
  status?: number,
): SceneImageError {
  const error = new Error(message) as SceneImageError;
  error.reason = reason;
  if (status !== undefined) {
    error.status = status;
  }
  return error;
}

/**
 * A glyph a host drew for the text renderer (Platform.rasterizeGlyph): its
 * ink as one-channel coverage, cropped to the ink box, and where that box
 * sits. All in pixels at the size it was asked for.
 */
export interface RasterizedGlyph {
  /** Coverage per pixel, 0 (none) to 255 (full), row major, `width` x `height`. */
  alpha: Uint8Array;
  /** The ink box's size; 0 and 0 for a glyph without ink (a space). */
  width: number;
  height: number;
  /** From the pen position to the ink box's left edge (negative: left of the pen). */
  left: number;
  /** From the baseline to the ink box's top edge (negative: above the baseline). */
  top: number;
}

/**
 * ms an image request may take, its whole transfer included, before it
 * fails (into the retries): the web platform's fetch, the image worker's
 * XHR and the `<img>` paths. A stalled request would otherwise hold one of
 * the loader's in-flight slots for good (spec 14, item 43).
 */
export const REQUEST_TIMEOUT = 30000;

/**
 * What a host overrides to run the renderer outside a browser (spec 12.3,
 * for example NativeScript on Apple TV); loop policy lives in core. Phase 2
 * defined the loop and canvas members and phase 3 the image members (decode,
 * fetch, the image worker). SDF fonts need nothing more: their atlas
 * description comes through `fetch` and their atlas through the image path.
 * A character an atlas lacks is drawn by the host's own text stack, through
 * `measureGlyph` and `rasterizeGlyph`.
 */
export abstract class Platform {
  /**
   * Adjust the app's settings before any default applies: a host that
   * cannot honour a setting returns a copy with it replaced. Unchanged by
   * default.
   */
  resolveSettings(
    settings: Partial<RendererSettings>,
  ): Partial<RendererSettings> {
    return settings;
  }

  abstract createCanvas(): HTMLCanvasElement;

  abstract getElementById(id: string): HTMLElement | null;

  /**
   * Size the canvas once: `width` x `height` is the backing store in device
   * pixels, `logicalWidth` x `logicalHeight` the presented size in the
   * host's layout units (CSS pixels on the web).
   */
  abstract sizeCanvas(
    canvas: HTMLCanvasElement,
    width: number,
    height: number,
    logicalWidth: number,
    logicalHeight: number,
  ): void;

  /**
   * Schedule `callback` for the next frame; the return value is the handle
   * `cancelAnimationFrame` takes. The callback receives the frame's
   * timestamp in ms on `now()`'s clock; a host that cannot provide one may
   * pass 0, and the loop then reads `now()` for that frame instead.
   */
  abstract requestAnimationFrame(callback: (time: number) => void): number;

  abstract cancelAnimationFrame(handle: number): void;

  /**
   * Run `callback` once, `ms` from now. The return value, when the host
   * gives one, is the handle `clearTimeout` takes.
   */
  abstract setTimeout(callback: () => void, ms: number): unknown;

  /**
   * Cancel a timer `setTimeout` returned. A host that cannot does nothing:
   * the loop's own timers check that they are still wanted when they run.
   */
  clearTimeout(handle: unknown): void {
    void handle;
  }

  /**
   * The display's frame period in ms (1000 / refresh rate), or 0 when the
   * host has no display to ask. The uncapped loop steps the first frame after
   * a sleep or a resume by its nominal frame; that is 60 fps on the web,
   * where a page has no refresh-rate API, and the panel's real period on a
   * host that knows it (a 120 Hz panel: 8.33 ms). Read once per frame at
   * most: the loop uses frame timestamps, not this.
   */
  framePeriod(): number {
    return 0;
  }

  /**
   * Calls `listener` with the new frame period when the display's refresh
   * rate changes (a mode switch to 90 or 120 Hz, a panel at 60 Hz moving to
   * its native rate). Returns a function that stops the notifications;
   * nothing is registered by default, and a host that reports a fixed period
   * need not implement it.
   */
  onFramePeriodChange(listener: (period: number) => void): () => void {
    void listener;
    return () => {};
  }

  /**
   * The page is hidden, so its animation frames are paused on purpose: the
   * loop then arms no wake fallback. Shown by default.
   */
  hidden(): boolean {
    return false;
  }

  /**
   * Put the last frame drawn into `canvas` on screen, for an engine that
   * shows a WebGL frame drawn outside its refresh cycle (an animation
   * frame that wakes the loop from idle, on Xumo's WPE WebKit 601) only
   * once something makes it repaint. Called with `presentOnIdle` on each
   * time the loop stops drawing: once per idle period, after the frame that
   * went idle, and when a pause takes effect. Does nothing by default.
   */
  present(_canvas: HTMLCanvasElement): void {}

  /**
   * Monotonic ms on the animation frames' clock. Read for texture grace
   * periods and the idle upload budget, never per node: the loop runs on
   * the frame timestamps.
   */
  abstract now(): number;

  /**
   * `createImageBitmap(source, options)`, or with a number second argument
   * `createImageBitmap(source, sx, sy, sw, sh, options)`. Rejects where the
   * host has none (Chrome 38 to 49): the startup probe then picks the
   * `<img>` path.
   *
   * The options the renderer passes are `premultiplyAlpha`,
   * `colorSpaceConversion: 'none'` and `imageOrientation: 'none'`; it never
   * sends `'from-image'`, an enum value old TV Chromium rejects with a
   * TypeError. To decode at the size an image is drawn at, it adds
   * `resizeWidth`, `resizeHeight` and `resizeQuality: 'medium'` (with the
   * crop form too: the crop is resized), and resizes a decoded ImageBitmap
   * the same way, once a startup probe found them honoured (a 2 x 2 PNG
   * asked for at 1 x 1 comes back 1 px wide); a host that cannot resize
   * may throw on them, and its images then decode at their source size. A
   * host decoder that is not createImageBitmap (ImageIO, BitmapFactory, a
   * native decoder) is implemented here.
   */
  abstract createImageBitmap(
    source: ImageBitmapSource,
    sxOrOptions?: number | ImageBitmapOptions,
    sy?: number,
    sw?: number,
    sh?: number,
    options?: ImageBitmapOptions,
  ): Promise<ImageBitmap>;

  /** A new image element, for the `<img>` decode path and SVG rasterizing. */
  abstract createImage(): HTMLImageElement;

  /**
   * GET `url` (XMLHttpRequest on the web). Resolves with the response on
   * any 2xx, and on status 0 with a response (a `file://` load on WebOS and
   * Tizen). Rejects with an {@link imageError}: reason `'http'` and the
   * `status` for any other status, `'network'` when no response came,
   * `'timeout'` when the request, transfer included, has not completed
   * within REQUEST_TIMEOUT ms (a stalled request would hold a loader slot),
   * through the transport's own timeout, never a JavaScript timer left
   * armed; `'unsupported'` for a URL or scheme it cannot request at all.
   *
   * `init.signal`: the host sets `signal.onabort` to stop the transfer and
   * free what it holds; the renderer calls it once when nobody wants the
   * image any more. After that the host may reject with anything (an
   * AbortError is fine) or never settle: the renderer ignores the outcome.
   *
   * The host owns HTTP caching here: Cache-Control, ETag/If-None-Match
   * revalidation and a disk cache (the browser cache on the web,
   * HttpResponseCache on Android, URLCache on Apple, a byte cache on
   * desktop). The renderer keeps decoded images only, on the GPU.
   */
  abstract fetch(
    url: string,
    responseType: FetchResponseType,
    init?: FetchInit,
  ): Promise<unknown>;

  /**
   * Start a worker running the script `source`, or return null where the
   * host cannot (no Worker, or a CSP that forbids `blob:` workers): images
   * then decode on the main thread.
   */
  abstract createWorker(source: string): Worker | null;

  /**
   * How far the pen moves after `text` (one code point) in the system's
   * fonts, at `px` pixels in the CSS font-family list `family` and CSS
   * `weight`: the room a character the font's atlas lacks takes
   * (GlyphFallback). Null where the host has no text stack for it (this
   * default): such a character draws as the font's fallback glyph, and
   * `capabilities.textFallback` is false. Called once per character a font
   * lacks (once for all ideographs, once for all Hangul syllables), all of
   * a text's in the frame that lays it out, so it must not draw. A host that implements it implements `rasterizeGlyph` too.
   */
  measureGlyph(
    text: string,
    px: number,
    family: string,
    weight: number,
  ): number | null {
    void text;
    void px;
    void family;
    void weight;
    return null;
  }

  /**
   * Draw `text` as `measureGlyph` measured it and return its coverage,
   * which the text renderer turns into an SDF glyph. Null when it cannot be
   * a one-colour mask: a colour glyph (an emoji) stays blank. Called at
   * layout time, a few times a frame at most (the renderer's budget), once
   * per character a font lacks.
   */
  rasterizeGlyph(
    text: string,
    px: number,
    family: string,
    weight: number,
  ): RasterizedGlyph | null {
    void text;
    void px;
    void family;
    void weight;
    return null;
  }
}

export type PlatformConstructor = new () => Platform;

let defaultPlatform: PlatformConstructor | null = null;

/**
 * Register the platform a renderer uses when its settings name none (a host
 * that boots an app written for the browser); null restores the web
 * platform. A `platform` setting still wins.
 */
export const setDefaultPlatform = (
  platform: PlatformConstructor | null,
): void => {
  defaultPlatform = platform;
};

export const getDefaultPlatform = (): PlatformConstructor | null =>
  defaultPlatform;
