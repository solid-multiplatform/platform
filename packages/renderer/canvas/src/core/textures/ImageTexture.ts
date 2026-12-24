import type { CoreTextureManager } from '../CoreTextureManager.js';
import { Texture, TextureType, type TextureData } from './Texture.js';
import {
  isCompressedTextureContainer,
  loadCompressedTexture,
} from '../lib/textureCompression.js';
import {
  convertUrlToAbsolute,
  dataURIToBlob,
  isBase64Image,
} from '../lib/utils.js';
import { isSvgImage, loadSvg } from '../lib/textureSvg.js';
import { decodeImageBlob } from '../lib/ImageWorker.js';
import { fetchResource } from '../lib/utils.js';
import type { Platform } from '../platforms/Platform.js';
import { ENABLE_COMPRESSED_TEXTURES } from '../../utils.js';

/**
 * Pixels already in memory (decoded `ImageData`, or a canvas drawn into):
 * nothing to fetch or decode. Both globals are checked first, as neither
 * exists in a worker or in Node.
 */
export function isLocalPixels(
  src: unknown,
): src is ImageData | HTMLCanvasElement {
  return (
    (typeof ImageData !== 'undefined' && src instanceof ImageData) ||
    (typeof HTMLCanvasElement !== 'undefined' &&
      src instanceof HTMLCanvasElement)
  );
}

/**
 * Properties of the {@link ImageTexture}
 */
export interface ImageTextureProps {
  /**
   * Source URL or ImageData for the image to be used as a texture.
   *
   * @remarks
   * The ImageData and canvas types are currently only supported internally
   * (Canvas text hands over the canvas it rasterized into). End users should
   * only set this property to a URL string.
   *
   * @default ''
   */
  src?:
    | string
    | Blob
    | ImageData
    | HTMLCanvasElement
    | (() => ImageData | null);
  /**
   * Whether to premultiply the alpha channel into the color channels of the
   * image.
   *
   * @remarks
   * Generally this should be set to `true` (the default). However, if the
   * texture's associated Shader expects straight (non-premultiplied) colors,
   * this should be set to `false`.
   *
   * @default true
   */
  premultiplyAlpha?: boolean | null;
  /**
   * Cache key for this texture.
   *
   * @remarks
   * A texture is only shared through the texture manager's cache when it has a
   * string identity. A `src` that is already a string supplies one on its own;
   * a `Blob`, `ImageData` or `ImageData` factory does not, so those are created
   * fresh, and uploaded to the GPU again, on every call unless a `key` is
   * provided here.
   *
   * Being uncached also keeps the texture out of the memory manager's cache
   * sweep, so a stream of unique non-string sources relies on the eager reclaim
   * in `CoreNode.unloadTexture` rather than on cache reuse. Give a stable key to
   * any non-string source that can recur (`thumb:asset-1:42`), and no key at all
   * to one that genuinely cannot.
   *
   * `key` takes precedence over `src` when both would produce a key.
   */
  key?: string | null;
  /**
   * Width of the image to be used as a texture. If not provided, the image's
   * natural width will be used.
   */
  w?: number | null;
  /**
   * Height of the image to be used as a texture. If not provided, the image's
   * natural height will be used.
   */
  h?: number | null;
  /**
   * Type, indicate an image type for overriding type detection
   *
   * @default null
   */
  type?: 'regular' | 'compressed' | 'svg' | null;
  /**
   * The width of the rectangle from which the ImageBitmap will be extracted. This value
   * can be negative. Only works when createImageBitmap is supported on the browser.
   *
   * @default null
   */
  sw?: number | null;
  /**
   * The height of the rectangle from which the ImageBitmap will be extracted. This value
   * can be negative. Only works when createImageBitmap is supported on the browser.
   *
   * @default null
   */
  sh?: number | null;
  /**
   * The y coordinate of the reference point of the rectangle from which the ImageBitmap
   * will be extracted. Only used when `sw` and `sh` are provided. And only works when
   * createImageBitmap is available.
   *
   * @default null
   */
  sx?: number | null;
  /**
   * The x coordinate of the reference point of the rectangle from which the
   * ImageBitmap will be extracted. Only used when source `sw` width and `sh` height
   * are provided. Only works when createImageBitmap is supported on the browser.
   *
   * @default null
   */
  sy?: number | null;
  /**
   * Maximum number of times to retry loading the image if it fails.
   *
   * @default 5
   */
  maxRetryCount?: number;
}

/**
 * Texture consisting of an image loaded from a URL
 *
 * @remarks
 * The ImageTexture's {@link ImageTextureProps.src} prop defines the image URL
 * to be downloaded.
 *
 * By default, the texture's alpha values will be premultiplied into its color
 * values which is generally the desired setting before they are sent to the
 * texture's associated {@link Shader}. However, in special cases you may want
 * the Shader to receive straight (non-premultiplied) values. In that case you
 * can disable the default behavior by setting the
 * {@link ImageTextureProps.premultiplyAlpha} prop to `false`.
 */
export class ImageTexture extends Texture {
  private platform: Platform;

  public props: Required<ImageTextureProps>;
  public override type: TextureType = TextureType.image;

  constructor(
    txManager: CoreTextureManager,
    props: Required<ImageTextureProps>,
  ) {
    super(txManager);

    this.platform = txManager.platform;
    this.props = props;
    this.maxRetryCount = props.maxRetryCount as number;
  }

  async loadImageFallback(src: string | Blob, hasAlpha: boolean) {
    const img = new Image();

    if (typeof src === 'string' && isBase64Image(src) === false) {
      img.crossOrigin = 'anonymous';
    }

    return new Promise<{
      data: HTMLImageElement | null;
      premultiplyAlpha: boolean;
    }>((resolve, reject) => {
      let objectUrl: string | null = null;

      const cleanup = () => {
        if (objectUrl !== null) {
          URL.revokeObjectURL(objectUrl);
          objectUrl = null;
        }
      };

      img.onload = () => {
        cleanup();
        resolve({ data: img, premultiplyAlpha: hasAlpha });
      };

      img.onerror = (err) => {
        cleanup();
        const errorMessage =
          err instanceof Error
            ? err.message
            : err instanceof Event
            ? `Image loading failed for ${img.src}`
            : 'Unknown image loading error';
        reject(new Error(`Image loading failed: ${errorMessage}`));
      };

      if (src instanceof Blob) {
        objectUrl = URL.createObjectURL(src);
        img.src = objectUrl;
      } else {
        img.src = src;
      }
    });
  }

  async createImageBitmap(
    blob: Blob,
    premultiplyAlpha: boolean | null,
    sx: number | null,
    sy: number | null,
    sw: number | null,
    sh: number | null,
  ): Promise<{
    data: ImageBitmap | HTMLImageElement;
    premultiplyAlpha: boolean;
  }> {
    const support = this.txManager.imageBitmapSupported;
    const platform = this.platform;
    return decodeImageBlob(
      platform.createImageBitmap,
      platform,
      blob,
      premultiplyAlpha,
      sx,
      sy,
      sw,
      sh,
      support.options,
      support.full,
      support.premultiplyHonored,
    );
  }

  async loadImage(src: string) {
    const { premultiplyAlpha, sx, sy, sw, sh } = this.props;
    const isBase64 = isBase64Image(src);

    if (this.txManager.hasCreateImageBitmap === true) {
      if (
        isBase64 === false &&
        this.txManager.hasWorker === true &&
        this.txManager.imageWorkerManager !== null &&
        this.txManager.imageWorkerManager.isAvailable() === true
      ) {
        return this.txManager.imageWorkerManager.getImage(
          src,
          premultiplyAlpha,
          sx,
          sy,
          sw,
          sh,
        );
      }

      const blob = isBase64
        ? dataURIToBlob(src)
        : ((await fetchResource(src, 'blob')) as Blob);

      return this.createImageBitmap(blob, premultiplyAlpha, sx, sy, sw, sh);
    }

    return this.loadImageFallback(src, premultiplyAlpha ?? true);
  }

  override async getTextureSource(): Promise<TextureData> {
    // Compressed textures are not supported by the Canvas2D renderer.
    // Fail fast here before incurring a network fetch or binary decode.
    if (
      ENABLE_COMPRESSED_TEXTURES &&
      this.txManager.renderer?.mode === 'canvas'
    ) {
      const { src, type } = this.props;
      if (
        type === 'compressed' ||
        (typeof src === 'string' && isCompressedTextureContainer(src) === true)
      ) {
        const err = new Error(
          `ImageTexture: Compressed textures are not supported in Canvas2D render mode (src: ${String(
            src,
          )})`,
        );
        this.setState('failed', err);
        return { data: null };
      }
    }

    let resp: TextureData;
    try {
      resp = await this.determineImageTypeAndLoadImage();
    } catch (e) {
      this.setState('failed', e as Error);

      return {
        data: null,
      };
    }

    if (resp.data === null) {
      this.setState('failed', Error('ImageTexture: No image data'));
      return {
        data: null,
      };
    }

    // The loader computes whether WebGL should premultiply this source on
    // upload (it depends on the source type and on whether createImageBitmap
    // honored the premultiply option). Preserve it; fall back to the prop only
    // when the loader didn't decide.
    return {
      data: resp.data,
      premultiplyAlpha:
        resp.premultiplyAlpha ?? this.props.premultiplyAlpha ?? true,
    };
  }

  determineImageTypeAndLoadImage() {
    const { src, premultiplyAlpha, type } = this.props;
    if (src === null) {
      return {
        data: null,
      };
    }

    if (typeof src !== 'string') {
      if (src instanceof Blob) {
        if (this.txManager.hasCreateImageBitmap === true) {
          const { sx, sy, sw, sh } = this.props;
          return this.createImageBitmap(src, premultiplyAlpha, sx, sy, sw, sh);
        } else {
          return this.loadImageFallback(src, premultiplyAlpha ?? true);
        }
      }
      if (isLocalPixels(src)) {
        return {
          data: src,
          premultiplyAlpha,
        };
      }
      return {
        data: src(),
        premultiplyAlpha,
      };
    }

    const absoluteSrc = convertUrlToAbsolute(src);
    if (type === 'regular') {
      return this.loadImage(absoluteSrc);
    }

    if (type === 'svg' || isSvgImage(src) === true) {
      return loadSvg(
        absoluteSrc,
        this.props.w,
        this.props.h,
        this.props.sx,
        this.props.sy,
        this.props.sw,
        this.props.sh,
        this.txManager.pixelRatio,
      );
    }

    if (
      ENABLE_COMPRESSED_TEXTURES &&
      (type === 'compressed' || isCompressedTextureContainer(src) === true)
    ) {
      return loadCompressedTexture(absoluteSrc);
    }

    // default
    return this.loadImage(absoluteSrc);
  }

  /**
   * Generates a cache key for the ImageTexture based on the provided props.
   * @param props - The props used to generate the cache key.
   * @returns The cache key as a string, or `false` if the key cannot be generated.
   */
  static override makeCacheKey(props: ImageTextureProps): string | false {
    // Only cache key-able textures; prioritise key
    const key = props.key || props.src;
    if (typeof key !== 'string') {
      return false;
    }

    // Inline default values so the key is stable whether or not the caller
    // has run them through resolveDefaults first. Must mirror the defaults
    // in resolveDefaults below. Only props that change the decoded pixels
    // belong here: `maxRetryCount` is a load policy, and keying on it
    // uploaded the same image twice for callers with different retry counts.
    const premultiplyAlpha = props.premultiplyAlpha ?? true;

    let cacheKey = `ImageTexture,${key},${premultiplyAlpha}`;

    if (props.sh != null && props.sw != null) {
      cacheKey += `,${props.sx ?? ''},${props.sy ?? ''},${props.sw || ''},${
        props.sh || ''
      }`;
    }

    return cacheKey;
  }

  static override resolveDefaults(
    props: ImageTextureProps,
  ): Required<ImageTextureProps> {
    return {
      src: props.src ?? '',
      premultiplyAlpha: props.premultiplyAlpha ?? true, // null,
      key: props.key ?? null,
      type: props.type ?? null,
      w: props.w ?? null,
      h: props.h ?? null,
      sx: props.sx ?? null,
      sy: props.sy ?? null,
      sw: props.sw ?? null,
      sh: props.sh ?? null,
      maxRetryCount: props.maxRetryCount ?? 5,
    };
  }

  static z$__type__Props: ImageTextureProps;
}
