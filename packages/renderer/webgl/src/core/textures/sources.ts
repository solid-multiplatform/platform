import type { Platform } from '../../platform/Platform.js';
import {
  convertUrlToAbsolute,
  dataURIToBlob,
  isBase64Image,
} from '../../common/utils.js';
import {
  TextureError,
  TextureErrorCode,
  asImageError,
} from './TextureError.js';
import type { ImageTextureProps } from './Texture.js';
import type { CreateImageBitmapSupport } from './probes.js';
import {
  decodeImageBlob,
  type DecodeBox,
  type DecodedImage,
  type ImageWorkerManager,
} from './ImageWorker.js';
import { decodeScale, sniffImage } from './sniff.js';
import { failAfterTimeout, isSvgImage, loadSvg, settled } from './svg.js';
import {
  isCompressedTextureContainer,
  loadCompressedTexture,
} from './compressed.js';
import { ENABLE_COMPRESSED_TEXTURES } from '../../common/flags.js';

/**
 * A finished load: its data, its pixel size, whether WebGL premultiplies
 * it, and the source's size after the crop (`srcW` x `srcH`: larger than
 * the data's for an image decoded at its box; an SVG's is its raster's).
 */
export interface LoadedImage {
  data: unknown;
  w: number;
  h: number;
  premultiply: boolean;
  srcW: number;
  srcH: number;
  /** An SVG raster: sized by its box, not limited by a source size. */
  vector?: boolean;
}

/** The decode strategy the startup probes chose (Loader). */
export interface SourceContext {
  platform: Platform;
  /** createImageBitmap's forms; null where there is none: the `<img>` path (Chrome 38 to 49). */
  support: CreateImageBitmapSupport | null;
  /** The image worker, when it could be started and createImageBitmap exists. */
  worker: ImageWorkerManager | null;
  /** Device pixels per logical pixel (SVG rasterizing). */
  pixelRatio: number;
}

const toLoaded = (decoded: DecodedImage): LoadedImage => ({
  data: decoded.data,
  w: decoded.data.width,
  h: decoded.data.height,
  premultiply: decoded.premultiplyAlpha,
  srcW: decoded.srcW,
  srcH: decoded.srcH,
});

/**
 * Load an ImageTexture source (spec 9.3), the strategies of 1.10's
 * ImageTexture in order of preference: the worker (XHR and decode off the
 * main thread), main-thread createImageBitmap, then the `<img>` element.
 * The `<img>` path is only for a platform with no createImageBitmap at all
 * (its decode runs on the UI thread, inside the upload): a decode that is
 * slow or fails is never decoded again through it. A data URI, a Blob,
 * ImageData and an ImageData function are their own source kinds.
 *
 * `box` is the record's (TextureStore: the boxes its owners draw it in,
 * device pixels): a createImageBitmap decode is made at it where the
 * platform resizes (`support.resize`), an SVG is rasterized at it, and
 * every other kind loads at its own size.
 */
export function loadImage(
  ctx: SourceContext,
  props: ImageTextureProps,
  box: DecodeBox,
): Promise<LoadedImage> {
  const src = props.src;
  const premultiply = props.premultiplyAlpha ?? true;
  if (src === undefined || src === null || src === '') {
    return Promise.reject(new TextureError(TextureErrorCode.TEXTURE_DATA_NULL));
  }
  if (typeof src === 'function') {
    const data = src();
    return data === null
      ? Promise.reject(new TextureError(TextureErrorCode.TEXTURE_DATA_NULL))
      : Promise.resolve(imageData(data, premultiply));
  }
  if (typeof src !== 'string') {
    if (typeof Blob !== 'undefined' && src instanceof Blob) {
      return decodeBlob(ctx, src, props, premultiply, box);
    }
    return Promise.resolve(imageData(src as ImageData, premultiply));
  }
  return loadUrl(ctx, src, props, premultiply, box);
}

/** ImageData is straight alpha: WebGL premultiplies it when asked to. */
const imageData = (data: ImageData, premultiply: boolean): LoadedImage => ({
  data,
  w: data.width,
  h: data.height,
  premultiply,
  srcW: data.width,
  srcH: data.height,
});

/**
 * `box` where the platform's createImageBitmap resizes, else null (source
 * size). A source decode keeps its box too: MAX_TEXTURE_SIZE (`box[4]`)
 * still scales a larger image down.
 */
function resizeBox(ctx: SourceContext, box: DecodeBox): DecodeBox | null {
  const support = ctx.support;
  return support !== null && support.resize === true ? box : null;
}

function loadUrl(
  ctx: SourceContext,
  src: string,
  props: ImageTextureProps,
  premultiply: boolean,
  box: DecodeBox,
): Promise<LoadedImage> {
  const base64 = isBase64Image(src);
  const url = base64 === true ? src : convertUrlToAbsolute(src);
  // 'regular' forces the image path; otherwise an explicit type or the
  // extension picks a plugin (1.10's order).
  const type = props.type ?? null;
  if (type !== 'regular' && (type === 'svg' || isSvgImage(src) === true)) {
    return loadSvg(
      ctx,
      url,
      props.w ?? null,
      props.h ?? null,
      props.sx ?? null,
      props.sy ?? null,
      props.sw ?? null,
      props.sh ?? null,
      box,
    );
  }
  if (
    ENABLE_COMPRESSED_TEXTURES === true &&
    type !== 'regular' &&
    (type === 'compressed' || isCompressedTextureContainer(src) === true)
  ) {
    return loadCompressedTexture(ctx.platform, url);
  }
  if (ctx.support === null) {
    return loadElement(ctx.platform, url, premultiply);
  }
  const worker = ctx.worker;
  if (base64 === false && worker !== null) {
    return worker
      .getImage(
        url,
        premultiply,
        props.sx ?? null,
        props.sy ?? null,
        props.sw ?? null,
        props.sh ?? null,
        resizeBox(ctx, box),
      )
      .then(toLoaded, (error: unknown) => {
        // A crash decodes on the main thread with createImageBitmap. Other
        // worker errors and destruction fail the load.
        if (worker.crashed === true) {
          return fetchAndDecode(ctx, url, props, premultiply, box);
        }
        throw error;
      });
  }
  if (base64 === true) {
    // A malformed URI throws here: the Loader calls this inside a promise.
    return decodeBlob(ctx, dataURIToBlob(src), props, premultiply, box);
  }
  return fetchAndDecode(ctx, url, props, premultiply, box);
}

/**
 * Fetch `url` and decode it on the main thread. A fetch rejection that
 * does not say why (a host's fetch that predates the image contract) reads
 * as the worker's would: a numeric `status` is 'http', anything else
 * 'network'.
 */
function fetchAndDecode(
  ctx: SourceContext,
  url: string,
  props: ImageTextureProps,
  premultiply: boolean,
  box: DecodeBox,
): Promise<LoadedImage> {
  return (ctx.platform.fetch(url, 'blob') as Promise<Blob>).then(
    (b) => decodeBlob(ctx, b, props, premultiply, box),
    (error: unknown) => {
      const status = (error as { status?: unknown } | null)?.status;
      if (typeof status !== 'number' || status <= 0) {
        throw asImageError(error, 'network');
      }
      const failure = asImageError(error, 'http');
      if (failure.reason === 'http') {
        failure.status = status;
      }
      throw failure;
    },
  );
}

/**
 * Decode `blob` on the main thread, at its box where the platform resizes:
 * its bytes are read first, so that its header gives its size
 * (decodeImageBlob).
 */
function decodeBlob(
  ctx: SourceContext,
  blob: Blob,
  props: ImageTextureProps,
  premultiply: boolean,
  box: DecodeBox,
): Promise<LoadedImage> {
  const support = ctx.support;
  if (support === null) {
    return loadElement(ctx.platform, blob, premultiply);
  }
  const platform = ctx.platform;
  const resized = resizeBox(ctx, box);
  const decode = (bytes: Uint8Array | null): Promise<LoadedImage> =>
    decodeImageBlob(
      platform.createImageBitmap as (
        ...args: unknown[]
      ) => Promise<ImageBitmap>,
      platform,
      blob,
      premultiply,
      props.sx ?? null,
      props.sy ?? null,
      props.sw ?? null,
      props.sh ?? null,
      support.options,
      support.full,
      support.premultiplyHonored,
      resized,
      bytes === null ? null : sniffImage(bytes),
      decodeScale,
    ).then(toLoaded);
  return resized === null ? decode(null) : readBytes(blob).then(decode);
}

/**
 * `blob`'s bytes, or null where they cannot be read (a host Blob with
 * neither arrayBuffer() nor FileReader): the image then decodes at its
 * source size and is resized after (decodeImageBlob).
 */
function readBytes(blob: Blob): Promise<Uint8Array | null> {
  if (typeof blob.arrayBuffer === 'function') {
    return blob.arrayBuffer().then(
      (buffer) => new Uint8Array(buffer),
      () => null,
    );
  }
  if (typeof FileReader === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise<Uint8Array | null>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      resolve(new Uint8Array(reader.result as ArrayBuffer));
    };
    reader.onerror = () => {
      resolve(null);
    };
    reader.readAsArrayBuffer(blob);
  });
}

/**
 * The `<img>` path, the floor where createImageBitmap is missing. An
 * `<img>` is straight alpha: the upload premultiplies it
 * (UNPACK_PREMULTIPLY_ALPHA_WEBGL) unless the texture's premultiplyAlpha
 * is false, and with that off texImage2D decodes the image again. No crop
 * on this path (1.10). An `<img>` has no timeout of its own: one still
 * loading after REQUEST_TIMEOUT fails ('timeout') and is stopped
 * (failAfterTimeout), rather than hold its loader slot for good. Its error
 * event does not say why: the Loader reads it as 'decode'.
 */
function loadElement(
  platform: Platform,
  src: string | Blob,
  premultiply: boolean,
): Promise<LoadedImage> {
  const img = platform.createImage();
  // Only remote URLs need cross-origin image requests.
  const remote = typeof src === 'string' && isBase64Image(src) === false;
  if (remote === true) {
    img.crossOrigin = 'anonymous';
  }
  const name = typeof src === 'string' ? src : 'a Blob';
  const loading = new Promise<void>((resolve, reject) => {
    const timeout = failAfterTimeout(
      platform,
      img,
      reject,
      `Image loading timed out for ${name}`,
    );
    img.onload = () => {
      settled(timeout);
      resolve();
    };
    img.onerror = () => {
      settled(timeout);
      reject(new Error(`Image loading failed for ${name}`));
    };
  });
  let objectUrl: string | null = null;
  if (typeof src === 'string') {
    img.src = src;
  } else {
    objectUrl = URL.createObjectURL(src);
    img.src = objectUrl;
  }
  return loading.then(
    (): LoadedImage => {
      revoke(objectUrl);
      return {
        data: img,
        w: img.width,
        h: img.height,
        premultiply,
        srcW: img.width,
        srcH: img.height,
      };
    },
    (error: unknown) => {
      revoke(objectUrl);
      throw error;
    },
  );
}

function revoke(objectUrl: string | null): void {
  if (objectUrl !== null) {
    URL.revokeObjectURL(objectUrl);
  }
}
