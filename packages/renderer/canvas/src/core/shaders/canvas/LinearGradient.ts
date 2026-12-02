import type { CanvasShaderType } from '../../renderers/canvas/CanvasShaderNode.js';
import type { Vec4 } from '../../renderers/webgl/internal/ShaderUtils.js';
import {
  LinearGradientTemplate,
  type LinearGradientProps,
} from '../templates/LinearGradientTemplate.js';
import { clipRadius, roundRect } from './utils/render.js';

export interface ComputedLinearGradientValues {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  colors: string[];
  /** The corner radii to clip to; null when the node is square. */
  radius: Vec4 | null;
}

export const LinearGradient: CanvasShaderType<
  LinearGradientProps,
  ComputedLinearGradientValues
> = {
  props: LinearGradientTemplate.props,
  update(node) {
    const angle = this.props!.angle - (Math.PI / 180) * 90;
    const nWidth = node.w;
    const nHeight = node.h;
    const line =
      (Math.abs(nWidth * Math.sin(angle)) +
        Math.abs(nHeight * Math.cos(angle))) *
      0.5;

    this.computed = {
      x0: line * Math.cos(angle) + nWidth * 0.5,
      y0: line * Math.sin(angle) + nHeight * 0.5,
      x1: line * Math.cos(angle + Math.PI) + nWidth * 0.5,
      y1: line * Math.sin(angle + Math.PI) + nHeight * 0.5,
      colors: this.props!.colors.map((value) => this.toColorString(value)),
      radius: clipRadius(this.props!.radius, nWidth, nHeight),
    };
  },
  render(ctx, node, renderContext) {
    const computed = this.computed as ComputedLinearGradientValues;
    const { tx, ty } = node.globalTransform!;
    const { w, h } = node.props;
    // The gradient is the node's shader, so it rounds the node's corners
    // itself: the node's own content and the gradient are both clipped.
    const radius = computed.radius;
    if (radius !== null) {
      ctx.save();
      ctx.beginPath();
      roundRect(ctx, tx, ty, w, h, radius);
      ctx.clip();
    }
    renderContext();
    const gradient = ctx.createLinearGradient(
      tx + computed.x0,
      ty + computed.y0,
      tx + computed.x1,
      ty + computed.y1,
    );
    const colors = computed.colors;
    const stops = this.props!.stops;
    for (let i = 0; i < colors.length; i++) {
      gradient.addColorStop(stops[i]!, colors[i]!);
    }
    ctx.fillStyle = gradient;
    ctx.fillRect(tx, ty, w, h);
    if (radius !== null) {
      ctx.restore();
    }
  },
};
