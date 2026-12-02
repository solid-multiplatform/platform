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

export interface RadialGradientProps {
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
  stops: number[];
  /** Radial width, from the centre to the outer edge. */
  w: number;
  /** Radial height. */
  h: number;
  /** The centre, as a fraction of the node size (copied). */
  pivot: [number, number];
}

/**
 * A radial gradient blended over the node's colour (1.10 RadialGradient).
 * `(point - centre) / size` is linear across the quad, so it is
 * interpolated and the fragment takes its length. Row 0: node size (xy) and
 * centre (zw); row 1: radial size; then the stops.
 *
 * A node with a corner radius takes a second program per count, which masks
 * the result to the rounded box: one more row, the radii (row 0 already has
 * the node size). A square gradient keeps the program without the mask.
 */
const rounded = (props: RadialGradientProps): boolean =>
  isRounded(props.radius);
const count = (props: RadialGradientProps): number =>
  colorCount(props.colors, rounded(props));
const rows = (n: number, mask: boolean): number =>
  2 + gradientRows(n) + (mask ? 1 : 0);
const HALF = '(u_params[0].xy*0.5)';

export const RadialGradient: ShaderType<RadialGradientProps> = {
  props: {
    colors: colorsProp([0x000000ff, 0xffffffff]),
    stops: stopsProp([0, 1]),
    w: 50,
    h: 50,
    // Copied, as the other array props are: a pivot changed in place and
    // written back is a new value, and repacks (1.10).
    pivot: {
      default: [0.5, 0.5],
      resolve: (value: unknown) =>
        value === undefined
          ? [0.5, 0.5]
          : [(value as number[])[0], (value as number[])[1]],
    },
    radius: radiusProp(),
  } as ShaderType<RadialGradientProps>['props'],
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
        'varying vec2 v_gradient;' +
        (mask ? MASK_VARYING : ''),
      'v_gradient=(a_nodeCoords*u_params[0].xy-u_params[0].zw)/u_params[1].xy;' +
        (mask ? maskVertexGlsl(HALF) : ''),
    );
  },
  fragment: (ctx, props) => {
    const n = count(props);
    const mask = rounded(props);
    return (
      PRECISION +
      (mask ? edgeWidthDefine(ctx.pixelRatio, ctx.resizable) : '') +
      'uniform float u_alpha;uniform sampler2D u_texture;' +
      paramsUniform(rows(n, mask)) +
      'varying vec4 v_color;varying vec2 v_textureCoords;varying vec2 v_gradient;' +
      (mask ? MASK_VARYING : '') +
      '\n' +
      'void main(){vec4 color=texture2D(u_texture,v_textureCoords)*v_color;' +
      'float dist=clamp(length(v_gradient),0.0,1.0);' +
      gradientGlsl(n, 2, 'dist') +
      'gl_FragColor=mix(color,colorOut*u_alpha,clamp(colorOut.a,0.0,1.0));' +
      (mask ? maskFragmentGlsl(HALF, 2 + gradientRows(n)) : '') +
      '}'
    );
  },
  pack(props, w, h, u) {
    u.row(0, w, h, props.pivot[0] * w, props.pivot[1] * h);
    u.row(1, props.w, props.h, 0, 0);
    const n = count(props);
    packGradient(u, 2, props.colors, props.stops, n);
    if (rounded(props)) {
      packRadius(u, 2 + gradientRows(n), props.radius, w, h);
    }
  },
};
