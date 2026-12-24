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
  /**
   * The gradient in the node's own space (divided by the scale when the
   * gradient is elliptical), built on first draw and kept until the props or
   * the size change (`update` clears it).
   */
  gradient: CanvasGradient | null;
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
      gradient: null,
    };
  },
  render(ctx, node, renderContext) {
    const computed = this.computed as ComputedRadialGradientValues;
    const { scaleX, scaleY, radius } = computed;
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
    let gradient = computed.gradient;
    if (gradient === null) {
      const x = computed.pivotX / scaleX;
      const y = computed.pivotY / scaleY;
      gradient = computed.gradient = ctx.createRadialGradient(
        x,
        y,
        0,
        x,
        y,
        computed.size,
      );
      const colors = computed.colors;
      const stops = this.props!.stops;
      for (let i = 0; i < colors.length; i++) {
        gradient.addColorStop(stops[i]!, colors[i]!);
      }
    }
    ctx.fillStyle = gradient;

    if (scaleX === scaleY) {
      ctx.translate(tx, ty);
      ctx.fillRect(0, 0, w, h);
      ctx.translate(-tx, -ty);
    } else {
      ctx.save();
      ctx.translate(tx, ty);
      ctx.scale(scaleX, scaleY);
      ctx.fillRect(0, 0, w / scaleX, h / scaleY);
      ctx.restore();
    }
    if (radius !== null) {
      ctx.restore();
    }
  },
};
