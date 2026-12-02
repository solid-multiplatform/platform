import { PRECISION, defaultVertex, edgeWidthDefine } from '../glsl.js';
import type { ShaderType } from '../ShaderType.js';
import {
  MASK_VARYING,
  colorCount,
  colorsProp,
  gradientGlsl,
  gradientRows,
  isRounded,
  maskFragmentGlsl,
  maskVertexGlsl,
  packGradient,
  packRadius,
  paramsUniform,
  radiusProp,
  stopsProp,
} from './gradient.js';

export interface LinearGradientProps {
  /**
   * 0xRRGGBBAA colours, at most 9, or 8 when `radius` rounds a corner: one
   * more takes 17 fragment uniform vectors, past the 16 of the GPU floor.
   * Colours past the cap are not drawn (tests/gradient-uniforms.test.mjs
   * holds the count).
   */
  colors: number[];
  /**
   * The node's corner radii, in pixels: a number, or up to four from the
   * top-left clockwise. The gradient is masked to them.
   */
  radius?: number | number[];
  /** Angle in radians (0: top to bottom). */
  angle: number;
  /** One per colour, in [0, 1]; spread evenly when they do not match. */
  stops: number[];
}

/**
 * A linear gradient blended over the node's colour by the gradient's alpha
 * (1.10 LinearGradient). The gradient distance is affine in the texture
 * coordinates, `dot(uv, a) + b`, with `a` and `b` from the angle and size:
 * linear across the quad, so the vertex stage computes it and the fragment
 * clamps the interpolated value (1.10 rebuilt it per fragment). Row 0: a
 * (xy) and b (z); then the stops. One program per colour count.
 *
 * A node with a corner radius takes a second program per count, which masks
 * the result to the rounded box: two more rows, half the node size (xy) and
 * the radii. A square gradient keeps the program without the mask, so it
 * pays nothing for it.
 */
const rounded = (props: LinearGradientProps): boolean =>
  isRounded(props.radius);
const count = (props: LinearGradientProps): number =>
  colorCount(props.colors, rounded(props));
const rows = (n: number, mask: boolean): number =>
  1 + gradientRows(n) + (mask ? 2 : 0);

export const LinearGradient: ShaderType<LinearGradientProps> = {
  props: {
    colors: colorsProp([0x000000ff, 0xffffffff]),
    stops: stopsProp([0, 1]),
    angle: 0,
    radius: radiusProp(),
  } as ShaderType<LinearGradientProps>['props'],
  variant: (props) => (rounded(props) ? 'r' : '') + count(props),
  // A colors write that changes the count switches the program, and so does
  // a radius write that adds or removes the mask.
  variantProps: ['colors', 'radius'],
  vertex: (ctx, props) => {
    const n = count(props);
    const mask = rounded(props);
    return defaultVertex(
      ctx.viewport,
      paramsUniform(rows(n, mask)) +
        'varying float v_dist;' +
        (mask ? MASK_VARYING : ''),
      'v_dist=dot(a_textureCoords,u_params[0].xy)+u_params[0].z;' +
        (mask ? maskVertexGlsl(`u_params[${1 + gradientRows(n)}].xy`) : ''),
    );
  },
  fragment: (ctx, props) => {
    const n = count(props);
    const mask = rounded(props);
    const half = 1 + gradientRows(n);
    return (
      PRECISION +
      (mask ? edgeWidthDefine(ctx.pixelRatio, ctx.resizable) : '') +
      'uniform float u_alpha;uniform sampler2D u_texture;' +
      paramsUniform(rows(n, mask)) +
      'varying vec4 v_color;varying vec2 v_textureCoords;varying float v_dist;' +
      (mask ? MASK_VARYING : '') +
      '\n' +
      'void main(){vec4 color=texture2D(u_texture,v_textureCoords)*v_color;' +
      'float dist=clamp(v_dist,0.0,1.0);' +
      gradientGlsl(n, 1, 'dist') +
      'gl_FragColor=mix(color,colorOut*u_alpha,clamp(colorOut.a,0.0,1.0));' +
      (mask ? maskFragmentGlsl(`u_params[${half}].xy`, half + 1) : '') +
      '}'
    );
  },
  pack(props, w, h, u) {
    const angle = props.angle - (Math.PI / 180) * 90;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const lineDist = Math.abs(w * c) + Math.abs(h * s);
    // Gradient axis (from -> to) and origin.
    const gx = -lineDist * c;
    const gy = -lineDist * s;
    const gg = gx * gx + gy * gy;
    const invGG = gg > 0 ? 1 / gg : 0;
    const fx = lineDist * 0.5 * c + w * 0.5;
    const fy = lineDist * 0.5 * s + h * 0.5;
    u.row(0, w * gx * invGG, h * gy * invGG, -(fx * gx + fy * gy) * invGG, 0);
    const n = count(props);
    packGradient(u, 1, props.colors, props.stops, n);
    if (rounded(props)) {
      const half = 1 + gradientRows(n);
      u.row(half, w * 0.5, h * 0.5, 0, 0);
      packRadius(u, half + 1, props.radius, w, h);
    }
  },
};
