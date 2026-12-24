import type { Dimensions } from '../../../common/CommonTypes.js';
import { assertTruthy } from '../../../utils.js';
import type { IParsedColor } from '../../lib/colorParser.js';
import { CoreContextTexture } from '../CoreContextTexture.js';
import { closeImageBitmap, type Texture } from '../../textures/Texture.js';

type CanvasImage = ImageBitmap | HTMLCanvasElement | HTMLImageElement;

/**
 * Tinted copies one texture keeps. A colour tween steps through more tints
 * than this: it redraws into the least recently used canvas rather than
 * creating one per step.
 */
const MAX_TINTS = 4;

interface Tint {
  /** The 24-bit RGB this copy is tinted with (alpha is not part of a tint). */
  rgb: number;
  canvas: HTMLCanvasElement;
}

export class CanvasTexture extends CoreContextTexture {
  protected image: CanvasImage | undefined;
  /** Tinted copies of `image`, most recently used first. */
  protected tints: Tint[] = [];

  load(): void {
    const textureData = this.textureSource.textureData;

    this.textureSource.setState('loading');

    try {
      // Inside the try on purpose: `assertTruthy` throws in dev and is a no-op
      // in prod, so asserting outside would make `load` throw on one build and
      // silently continue on the other. Here both end on the same failed state.
      assertTruthy(textureData?.data, 'Texture data is null before load');
      const size = this.onLoadRequest(textureData.data);

      // `updateMemSize` below can drive the memory manager to free this very
      // texture, and `onLoadRequest` can too, so the freed check stays even
      // though nothing is awaited.
      if (this.textureSource.state === 'freed') {
        this.image = undefined;
        return;
      }

      // Detach rather than free: `onLoadRequest` retained the bitmap as
      // `this.image` and every frame draws from it, so closing it here would
      // make later drawImage calls throw. `release` closes it instead.
      this.textureSource.setState('loaded', size);
      this.textureSource.detachTextureData();
      this.updateMemSize();
    } catch (err) {
      this.textureSource.setState('failed', err as Error);
      this.textureSource.freeTextureData();
      // Not re-thrown: `load` runs inside the frame, so callers read `state`
      // rather than having a texture failure unwind a frame.
    }
  }

  release(): void {
    // This backend took ownership of the bitmap at load (see `load`), so it
    // closes it here to release the native pixel memory deterministically.
    closeImageBitmap(this.image);
    this.image = undefined;
    // Free the tinted copies' pixels now, not at some later GC.
    const tints = this.tints;
    for (let i = 0; i < tints.length; i++) {
      tints[i]!.canvas.width = tints[i]!.canvas.height = 0;
    }
    tints.length = 0;
  }

  free(): void {
    this.release();
    this.textureSource.setState('freed');
    this.setTextureMemUse(0);
    this.textureSource.freeTextureData();
  }

  updateMemSize(): void {
    // 4 bytes a pixel for the image and for each tinted copy held.
    const dimensions = this.textureSource.dimensions;
    if (dimensions) {
      this.setTextureMemUse(
        dimensions.w * dimensions.h * 4 * (1 + this.tints.length),
      );
    }
  }

  hasImage(): boolean {
    return this.image !== undefined;
  }

  /**
   * The image to draw for a quad of `color`. Only the RGB channels select a
   * tinted copy: the caller applies the alpha with `globalAlpha`, so white at
   * any alpha draws the image itself and a fade never re-tints.
   */
  getImage(color: IParsedColor): CanvasImage | null {
    const image = this.image;
    if (image === undefined) {
      return null;
    }
    if (color.isWhite === true) {
      return image;
    }

    const tints = this.tints;
    const rgb = color.rgb;
    const count = tints.length;
    let at = 0;
    while (at < count && tints[at]!.rgb !== rgb) {
      at++;
    }
    let tint: Tint;
    if (at < count) {
      tint = tints[at]!;
      if (at === 0) {
        return tint.canvas;
      }
    } else {
      if (count < MAX_TINTS) {
        tint = { rgb, canvas: document.createElement('canvas') };
        tints.push(tint);
        this.updateMemSize();
      } else {
        at = count - 1;
        tint = tints[at]!;
        tint.rgb = rgb;
      }
      this.tintTexture(image, tint.canvas, color);
    }
    // Most recently used first.
    for (; at > 0; at--) {
      tints[at] = tints[at - 1]!;
    }
    tints[0] = tint;
    return tint.canvas;
  }

  /**
   * Draw `source` multiplied by the opaque RGB of `color` into `canvas`,
   * keeping the source's own alpha. The node's alpha is not baked in: a tint
   * filled at alpha a would keep (1 - a) of the untinted image.
   */
  protected tintTexture(
    source: CanvasImage,
    canvas: HTMLCanvasElement,
    color: IParsedColor,
  ): void {
    const { width, height } = source;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const ctx = canvas.getContext('2d');
    if (ctx === null) {
      return;
    }
    // fill with target color, replacing whatever the canvas held
    ctx.globalCompositeOperation = 'copy';
    ctx.fillStyle = `rgb(${color.r},${color.g},${color.b})`;
    ctx.fillRect(0, 0, width, height);

    // multiply with image, resulting in non-transparent tinted image
    ctx.globalCompositeOperation = 'multiply';
    ctx.drawImage(source, 0, 0, width, height);

    // apply original image alpha
    ctx.globalCompositeOperation = 'destination-in';
    ctx.drawImage(source, 0, 0, width, height);
  }

  private onLoadRequest(
    data: NonNullable<Texture['textureData']>['data'],
  ): Dimensions {
    if (data === null) {
      throw new Error('CanvasTexture: Texture data is null');
    }

    // CompressedData objects (KTX, PVR, ASTC) carry GPU-format mipmap buffers
    // that cannot be decoded by Canvas2D. Reject explicitly rather than falling
    // through silently and leaving this.image unassigned.
    if (typeof data === 'object' && 'mipmaps' in data) {
      throw new Error(
        'CanvasTexture: Compressed texture data is not supported in Canvas2D render mode',
      );
    }

    if (data instanceof ImageData) {
      const canvas = document.createElement('canvas');
      canvas.width = data.width;
      canvas.height = data.height;
      const ctx = canvas.getContext('2d');
      if (ctx !== null) ctx.putImageData(data, 0, 0);
      this.image = canvas;
      return { w: data.width, h: data.height };
    } else if (
      (typeof ImageBitmap !== 'undefined' && data instanceof ImageBitmap) ||
      data instanceof HTMLImageElement ||
      // Canvas text hands over the canvas it rasterized into.
      data instanceof HTMLCanvasElement
    ) {
      this.image = data;
      return { w: data.width, h: data.height };
    }

    return { w: 0, h: 0 };
  }
}
