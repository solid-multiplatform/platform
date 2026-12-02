import type { CanvasShaderType } from '../../renderers/canvas/CanvasShaderNode.js';
import type { Vec4 } from '../../renderers/webgl/internal/ShaderUtils.js';
import {
  RadialGradientTemplate,
  type RadialGradientProps,
} from '../templates/RadialGradientTemplate.js';
import { clipRadius, roundRect } from './utils/render.js';

export interface ComputedRadialGradientValues {
  pivotX: number;
  pivotY: number;
  scaleX: number;
  scaleY: number;
  size: number;
  colors: string[];
  /** The corner radii to clip to; null when the node is square. */
  radius: Vec4 | null;
}

export const RadialGradient: CanvasShaderType<
  RadialGradientProps,
  ComputedRadialGradientValues
> = {
  props: RadialGradientTemplate.props,
  update(node) {
    let scaleX = 1;
    let scaleY = 1;
    const props = this.props as RadialGradientProps;
    const pWidth = props.w;
    const pHeight = props.h;
    if (pWidth > pHeight) {
      scaleX = pWidth / pHeight;
    } else if (pHeight > pWidth) {
      scaleY = pHeight / pWidth;
    }

    this.computed = {
      pivotX: props.pivot[0] * node.w,
      pivotY: props.pivot[1] * node.h,
      scaleX,
      scaleY,
      size: Math.min(pWidth, pHeight),
      colors: props.colors.map((value) => this.toColorString(value)),
      radius: clipRadius(props.radius, node.w, node.h),
    };
  },
  render(ctx, node, renderContext) {
    const { scaleX, scaleY, pivotX, pivotY, colors, size, radius } = this
      .computed as ComputedRadialGradientValues;
    const { tx, ty } = node.globalTransform!;
    const { w, h } = node.props;
    // The gradient is the node's shader, so it rounds the node's corners
    // itself: the node's own content and the gradient are both clipped.
    if (radius !== null) {
      ctx.save();
      ctx.beginPath();
      roundRect(ctx, tx, ty, w, h, radius);
      ctx.clip();
    }
    renderContext();
    let x = tx + pivotX;
    let y = ty + pivotY;
    const stops = this.props!.stops;

    if (scaleX === scaleY) {
      const gradient = ctx.createRadialGradient(x, y, 0, x, y, size);

      for (let i = 0; i < colors.length; i++) {
        gradient.addColorStop(stops[i]!, colors[i]!);
      }

      ctx.fillStyle = gradient;
      ctx.fillRect(tx, ty, w, h);
      if (radius !== null) {
        ctx.restore();
      }
      return;
    }

    ctx.save();
    ctx.scale(scaleX, scaleY);
    x = x / scaleX;
    y = y / scaleY;
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, size);

    for (let i = 0; i < colors.length; i++) {
      gradient.addColorStop(stops[i]!, colors[i]!);
    }

    ctx.fillStyle = gradient;
    ctx.fillRect(tx / scaleX, ty / scaleY, w / scaleX, h / scaleY);

    ctx.restore();
    if (radius !== null) {
      ctx.restore();
    }
  },
};
