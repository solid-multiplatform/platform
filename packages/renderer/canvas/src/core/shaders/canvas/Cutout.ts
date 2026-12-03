import { calcFactoredRadiusArray } from '../../lib/utils.js';
import type { CanvasShaderType } from '../../renderers/canvas/CanvasShaderNode.js';
import type { Vec4 } from '../../renderers/webgl/internal/ShaderUtils.js';
import { validateArrayLength4 } from '../utils.js';
import { roundRect } from './utils/render.js';

export interface CutoutProps {
  /** Corner radius of the cut: a number or up to four. */
  radius: number | number[];
}

export interface ComputedCutoutValues {
  radius: Vec4;
}

/**
 * Erases the scene inside the node's box: everything painted before the
 * node is taken away there, and the page behind the canvas shows through.
 * The node itself draws nothing. The cut is as strong as the node's alpha.
 */
export const Cutout: CanvasShaderType<CutoutProps, ComputedCutoutValues> = {
  props: {
    radius: {
      default: [0, 0, 0, 0],
      resolve(value) {
        if (value !== undefined) {
          return validateArrayLength4(value);
        }
        return ([] as number[]).concat(this.default);
      },
    },
  },
  saveAndRestore: true,
  update(node) {
    this.computed.radius = calcFactoredRadiusArray(
      this.props!.radius as Vec4,
      node.w,
      node.h,
    );
  },
  render(ctx, node) {
    ctx.beginPath();
    roundRect(
      ctx,
      node.globalTransform!.tx,
      node.globalTransform!.ty,
      node.props.w,
      node.props.h,
      this.computed.radius!,
    );
    ctx.closePath();
    ctx.globalAlpha = node.worldAlpha;
    ctx.fillStyle = 'black';
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fill();
  },
};
