import type { CoreNode } from '../../CoreNode.js';
import type { SubTexture } from '../../textures/SubTexture.js';
import { TextureType, type Texture } from '../../textures/Texture.js';
import type { CoreContextTexture } from '../CoreContextTexture.js';
import {
  CoreRenderer,
  type CoreRendererOptions,
  type RendererCapabilities,
} from '../CoreRenderer.js';
import { CanvasTexture } from './CanvasTexture.js';
import { parseColor } from '../../lib/colorParser.js';
import { resolveUvRect } from '../uvRect.js';
import { CanvasShaderNode, type CanvasShaderType } from './CanvasShaderNode.js';
import { normalizeCanvasColor } from '../../lib/colorCache.js';

/**
 * A node's two-colour (colorTop/colorBottom, colorLeft/colorRight) gradient,
 * built in the node's own space so that moving the node keeps it.
 */
interface CornerGradient {
  /** The gradient's end point: (0, h) when vertical, (w, 0) when horizontal. */
  x1: number;
  y1: number;
  /** RGBA stop colours, before the node's alpha. */
  start: number;
  end: number;
  gradient: CanvasGradient;
}

export class CanvasRenderer extends CoreRenderer {
  private context: CanvasRenderingContext2D;
  private canvas: HTMLCanvasElement;

  // The clip rect of the current run of quads (see `addQuad`): one
  // save/clip for the run, one restore when it ends.
  private clipActive = false;
  private clipX = 0;
  private clipY = 0;
  private clipW = 0;
  private clipH = 0;

  private cornerGradients = new WeakMap<CoreNode, CornerGradient>();

  private clearColor: string;
  private clearColorAlpha: number;
  // Scratch state for the preallocated shader renderContext callback below —
  // valid only for the duration of the shader render() call in addQuad.
  private shaderContextNode: CoreNode | null = null;
  private shaderContextTexture: Texture | null = null;
  private shaderRenderContext = () => {
    this.renderContext(this.shaderContextNode!, this.shaderContextTexture!);
  };

  constructor(options: CoreRendererOptions) {
    super(options);

    this.mode = 'canvas';
    const { canvas } = options;
    this.canvas = canvas as HTMLCanvasElement;
    this.context = canvas.getContext('2d') as CanvasRenderingContext2D;

    this.clearColor = normalizeCanvasColor(this.stage.clearColor);
    this.clearColorAlpha = (this.stage.clearColor >>> 24) & 0xff;
  }

  reset(): void {
    const ctx = this.context;
    const w = this.canvas.width;
    const h = this.canvas.height;

    // `render` closes the last clip run; a frame that threw before it must
    // not leave a clip that would limit the clear below.
    this.endClipRun();

    // The frame's save/restore pairs are balanced, so resetting the transform
    // and clearing is equivalent to the `canvas.width = canvas.width` trick
    // without tearing down the backing store every frame.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);

    if (this.clearColorAlpha !== 0) {
      ctx.fillStyle = this.clearColor;
      ctx.fillRect(0, 0, w, h);
    }

    ctx.scale(this.stage.pixelRatio, this.stage.pixelRatio);
  }

  render(): void {
    // Every quad of the frame was drawn as it was added: close the last run.
    this.endClipRun();
  }

  /**
   * Clip what follows to the rect, unless the current run is already clipped
   * to it: a rail of posters under one clipping parent is clipped once, not
   * once per poster. A quad's own save/restore nests inside the run's.
   */
  private clipTo(rect: { x: number; y: number; w: number; h: number }): void {
    const { x, y, w, h } = rect;
    if (this.clipActive === true) {
      if (
        x === this.clipX &&
        y === this.clipY &&
        w === this.clipW &&
        h === this.clipH
      ) {
        return;
      }
      this.context.restore();
    }
    const ctx = this.context;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    this.clipActive = true;
    this.clipX = x;
    this.clipY = y;
    this.clipW = w;
    this.clipH = h;
  }

  private endClipRun(): void {
    if (this.clipActive === true) {
      this.context.restore();
      this.clipActive = false;
    }
  }

  addQuad(node: CoreNode, renderTexture?: Texture): void {
    const ctx = this.context;
    const { tx, ty, ta, tb, tc, td } = node.globalTransform!;
    const clippingRect = node.clippingRect;
    // Already resolved by CoreNode.renderQuads on the frame path (it needs the
    // texture for its own `state` check). While a placeholder is showing,
    // render the color-rect path (the default ColorTexture) tinted by the
    // node's premultiplied placeholder color.
    let texture = (
      renderTexture !== undefined
        ? renderTexture
        : node.placeholderActive === true
        ? this.stage.defaultTexture
        : node.props.texture || this.stage.defaultTexture
    ) as Texture;
    // The Canvas2D renderer only supports image textures, no textures are used for color blocks
    if (texture !== null) {
      const textureType = texture.type;
      if (
        textureType !== TextureType.image &&
        textureType !== TextureType.subTexture &&
        textureType !== TextureType.color &&
        textureType !== TextureType.noise
      ) {
        return;
      }
    }

    const hasTransform = ta !== 1 || td !== 1 || tb !== 0 || tc !== 0;
    const clippingValid = clippingRect.valid === true;

    // A valid clip of no area (a clipping node of zero width or height,
    // windows that do not meet) clips the node away: skip rendering. With
    // either side 0 and the other not, the node used to draw unclipped.
    if (
      clippingValid === true &&
      (clippingRect.w === 0 || clippingRect.h === 0)
    ) {
      return;
    }

    const hasClipping = clippingValid;
    const shader = node.props.shader;
    const hasShader = shader !== null;

    if (hasClipping === true) {
      this.clipTo(clippingRect);
    } else {
      this.endClipRun();
    }

    let saveAndRestore = hasTransform;
    if (hasShader === true) {
      saveAndRestore = saveAndRestore || (shader as CanvasShaderNode).applySNR;
    }

    if (saveAndRestore) {
      ctx.save();
    }

    if (hasTransform === true) {
      // Quad transform:
      // | ta tb tx |
      // | tc td ty |
      // | 0  0  1  |
      // C2D transform:
      // | a  c  e  |
      // | b  d  f  |
      // | 0  0  1  |
      const scale = this.stage.pixelRatio;
      ctx.setTransform(ta, tc, tb, td, tx * scale, ty * scale);
      ctx.scale(scale, scale);
      ctx.translate(-tx, -ty);
    }

    if (hasShader === true) {
      this.shaderContextNode = node;
      this.shaderContextTexture = texture;
      (shader as CanvasShaderNode).render(ctx, node, this.shaderRenderContext);
      this.shaderContextNode = null;
      this.shaderContextTexture = null;
    } else {
      this.renderContext(node, texture);
    }

    if (saveAndRestore) {
      ctx.restore();
    }
  }

  renderContext(node: CoreNode, texture: Texture) {
    const color = node.premultipliedColorTl;
    const textureType = texture.type;
    const tx = node.globalTransform!.tx;
    const ty = node.globalTransform!.ty;
    const width = node.props.w;
    const height = node.props.h;

    if (textureType !== TextureType.color) {
      const tintColor = parseColor(color);
      let image: ImageBitmap | HTMLCanvasElement | HTMLImageElement | null;

      if (textureType === TextureType.subTexture) {
        image = (
          (texture as SubTexture).parentTexture.ctxTexture as CanvasTexture
        ).getImage(tintColor);
      } else {
        image = (texture.ctxTexture as CanvasTexture).getImage(tintColor);
      }

      // The texture can disappear while an async load/fetch is racing (e.g. 404);
      // skip drawing this frame instead of dereferencing an invalid image object.
      if (image === null || image === undefined) {
        return;
      }

      const imageWidth = image.width;
      const imageHeight = image.height;
      if (
        typeof imageWidth !== 'number' ||
        typeof imageHeight !== 'number' ||
        imageWidth <= 0 ||
        imageHeight <= 0
      ) {
        return;
      }

      this.context.globalAlpha = tintColor.a ?? node.worldAlpha;

      const txCoords = node.textureCoords;
      if (txCoords) {
        const ix = imageWidth;
        const iy = imageHeight;

        let sx = txCoords.x1 * ix;
        let sy = txCoords.y1 * iy;
        let sw = (txCoords.x2 - txCoords.x1) * ix;
        let sh = (txCoords.y2 - txCoords.y1) * iy;

        let flipX = false;
        let flipY = false;

        if (sw < 0) {
          flipX = true;
          sx += sw;
          sw = Math.abs(sw);
        }
        if (sh < 0) {
          flipY = true;
          sy += sh;
          sh = Math.abs(sh);
        }

        if (flipX || flipY) {
          this.context.save();
          this.context.translate(
            tx + (flipX ? width : 0),
            ty + (flipY ? height : 0),
          );
          this.context.scale(flipX ? -1 : 1, flipY ? -1 : 1);
          this.context.drawImage(image, sx, sy, sw, sh, 0, 0, width, height);
          this.context.restore();
        } else {
          this.context.drawImage(image, sx, sy, sw, sh, tx, ty, width, height);
        }
      } else {
        this.context.drawImage(image, tx, ty, width, height);
      }
      this.context.globalAlpha = 1;
      return;
    }
    const hasGradient =
      node.premultipliedColorTl !== node.premultipliedColorTr ||
      node.premultipliedColorTl !== node.premultipliedColorBr;
    if (hasGradient === true) {
      const ctx = this.context;
      ctx.fillStyle = this.cornerGradient(node, width, height);
      // The node's alpha is applied here, not baked into the stops, so a fade
      // keeps the cached gradient too.
      ctx.globalAlpha = node.worldAlpha;
      ctx.translate(tx, ty);
      ctx.fillRect(0, 0, width, height);
      ctx.translate(-tx, -ty);
      ctx.globalAlpha = 1;
    } else {
      this.context.fillStyle = normalizeCanvasColor(color);
      this.context.fillRect(tx, ty, width, height);
    }
  }

  /**
   * The node's two-colour gradient in its own space, built again only when
   * its size, direction or colours change.
   */
  private cornerGradient(
    node: CoreNode,
    width: number,
    height: number,
  ): CanvasGradient {
    // A colour rect with a gradient is never a placeholder (that is one
    // colour), so its corners are the node's colour props.
    const props = node.props;
    let x1 = 0;
    let y1 = 0;
    let start = props.colorTl;
    let end: number;
    if (node.premultipliedColorTl === node.premultipliedColorTr) {
      // vertical
      y1 = height;
      end = props.colorBr;
    } else {
      // horizontal
      x1 = width;
      end = props.colorTr;
    }

    const startAlpha = start & 0xff;
    const endAlpha = end & 0xff;

    // if one of the colors has 0 alpha, we want to match the RGB channels
    // to the other color to prevent white bleed during zero alpha interpolation.
    if (startAlpha === 0 && endAlpha > 0) {
      start = (end & 0xffffff00) >>> 0;
    } else if (endAlpha === 0 && startAlpha > 0) {
      end = (start & 0xffffff00) >>> 0;
    }

    let cached = this.cornerGradients.get(node);
    if (
      cached !== undefined &&
      cached.x1 === x1 &&
      cached.y1 === y1 &&
      cached.start === start &&
      cached.end === end
    ) {
      return cached.gradient;
    }
    const gradient = this.context.createLinearGradient(0, 0, x1, y1);
    gradient.addColorStop(0, normalizeCanvasColor(start, true));
    gradient.addColorStop(1, normalizeCanvasColor(end, true));
    if (cached === undefined) {
      cached = { x1, y1, start, end, gradient };
      this.cornerGradients.set(node, cached);
    } else {
      cached.x1 = x1;
      cached.y1 = y1;
      cached.start = start;
      cached.end = end;
      cached.gradient = gradient;
    }
    return gradient;
  }

  /**
   * Renders a node's content (texture or color rect) into an arbitrary 2D
   * context instead of the main canvas. Used by shaders that need to
   * composite the node's content offscreen (e.g. EdgeFade alpha masks).
   *
   * The content is drawn at the node's global position — the caller is
   * responsible for setting a transform on `target` that maps it to the
   * desired location.
   */
  renderNodeContent(node: CoreNode, target: CanvasRenderingContext2D): void {
    let texture = node.props.texture;
    if (node.placeholderActive === true || texture === null) {
      texture = this.stage.defaultTexture as Texture;
    }
    const prev = this.context;
    this.context = target;
    this.renderContext(node, texture);
    this.context = prev;
  }

  createShaderNode(
    shaderKey: string,
    shaderType: Readonly<CanvasShaderType>,
    props?: Record<string, any>,
  ) {
    return new CanvasShaderNode(shaderKey, shaderType, this.stage, props);
  }

  createShaderProgram(_shaderConfig) {
    return null;
  }

  override supportsShaderType(shaderType: Readonly<CanvasShaderType>): boolean {
    return shaderType.render !== undefined;
  }

  createCtxTexture(textureSource: Texture): CoreContextTexture {
    return new CanvasTexture(this.stage.txMemManager, textureSource);
  }

  getBufferInfo(): null {
    return null;
  }

  getQuadCount(): null {
    return null;
  }

  getRenderOpCount(): null {
    return null;
  }

  getCapabilities(): RendererCapabilities {
    return {
      renderMode: 'canvas',
      webGlVersion: null,
      vertexArrayObject: false,
      maxTextureSize: 0,
      maxTextureUnits: 0,
    };
  }

  // Canvas2D has no GPU out-of-memory signal to probe.
  checkForOutOfMemory(): boolean {
    return false;
  }

  /**
   * Updates the clear color of the canvas renderer.
   *
   * @param color - The color to set as the clear color.
   */
  updateClearColor(color: number) {
    this.clearColor = normalizeCanvasColor(color);
    this.clearColorAlpha = (color >>> 24) & 0xff;
  }

  override getTextureCoords(
    node: CoreNode,
  ): import('../../textures/Texture.js').TextureCoords | undefined {
    const texture = node.texture;
    if (texture === null) {
      return undefined;
    }

    const ctxTexture =
      texture.type === TextureType.subTexture
        ? (texture as SubTexture).parentTexture.ctxTexture
        : texture.ctxTexture;
    if (ctxTexture === undefined) {
      return undefined;
    }

    const textureOptions = node.props.textureOptions;

    // early exit for textures with no options unless its a subtexture
    if (
      texture.type !== TextureType.subTexture &&
      textureOptions === undefined
    ) {
      return { x1: 0, y1: 0, x2: 1, y2: 1 };
    }

    // Fresh object: the result is stored on the node.
    return resolveUvRect(node, texture, 0, 0, 1, 1, {
      x1: 0,
      y1: 0,
      x2: 1,
      y2: 1,
    });
  }

  getDefaultShaderNode() {
    return null;
  }
}
