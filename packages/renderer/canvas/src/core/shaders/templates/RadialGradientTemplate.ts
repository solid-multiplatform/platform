import type { CoreShaderType } from '../../renderers/CoreShaderNode.js';
import { validateArrayLength4 } from '../utils.js';

/**
 * Properties of the {@link RadialGradient} shader
 */
export interface RadialGradientProps {
  /**
   * Array of colors to be used in the RadialGradient shader
   *
   * @default [0xff000000, 0xffffffff]
   */
  colors: number[];
  /**
   * Array of color stops
   */
  stops: number[];
  /**
   * radial width of the RadialGradientEffect
   *
   * @remarks from the center to the outer edge of the gradient
   */
  w: number;
  /**
   * radial height of the RadialGradientEffect
   * if not defined uses the width value
   * @remarks from the center to the outer edge of the gradient
   */
  h: number;
  /**
   * center point of where the RadialGradientEffect is drawn
   */
  pivot: [number, number];
  /**
   * The node's corner radii, in pixels: a number, or up to four from the
   * top-left clockwise. The gradient, and the node under it, is clipped to
   * them.
   *
   * @default 0
   */
  radius?: number | number[];
}

export const RadialGradientTemplate: CoreShaderType<RadialGradientProps> = {
  props: {
    colors: {
      default: [0x000000ff, 0xffffffff],
      resolve(value) {
        if (value !== undefined && value.length > 0) {
          return value;
        }
        return ([] as number[]).concat(this.default);
      },
    },
    stops: {
      default: [0, 1],
      resolve(value, props) {
        if (value !== undefined && value.length === props.colors.length) {
          return value;
        }
        if (value === undefined) {
          value = [];
        }
        const len = props.colors.length;
        for (let i = 0; i < len; i++) {
          value[i] = i * (1 / (len - 1));
        }
        return value;
      },
    },
    w: 50,
    h: 50,
    pivot: [0.5, 0.5],
    radius: {
      default: [0, 0, 0, 0],
      resolve(value) {
        return value !== undefined
          ? validateArrayLength4(value)
          : [0, 0, 0, 0];
      },
    },
  },
};
