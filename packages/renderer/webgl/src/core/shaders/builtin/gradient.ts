import { factorRadius, toVec4, type Vec4 } from '../borderGeometry.js';
import { rampScale, rgbaRow } from '../glsl.js';
import type { AdvancedProp, UniformWriter } from '../ShaderType.js';

/**
 * Rows the stops of `n` colours take. LinearGradient, RadialGradient and
 * RadialProgress keep their stops in `u_params` from a row `first`: the
 * colours, then the stop ramps two to a row (stop i, from 1, in row
 * `first + n + (i - 1) / 2`, xy for odd i and zw for even).
 */
export const gradientRows = (n: number): number => n + (n >> 1);

/** `uniform vec4 u_params[rows];` */
export const paramsUniform = (rows: number): string =>
  `uniform vec4 u_params[${rows}];`;

/**
 * Branchless stop evaluation (1.10 genGradientColors): evaluates the stops
 * at `x` (a float expression in [0, 1]), leaving the colour in
 * `vec4 colorOut`. Segment i is
 * `smoothstep(stop[i - 1], stop[i], dist)` with its reciprocal span
 * precomputed, evaluated as `(dist - edge) * scale` (exact near the stop on
 * binary16, where a multiply-add is not).
 */
export const gradientGlsl = (n: number, first: number, x: string): string => {
  let glsl = `vec4 colorOut=u_params[${first}];`;
  for (let i = 1; i < n; i++) {
    const ramp = `u_params[${first + n + ((i - 1) >> 1)}]`;
    const color = `u_params[${first + i}]`;
    const xy = (i & 1) === 1 ? 'x' : 'z';
    const yw = (i & 1) === 1 ? 'y' : 'w';
    glsl +=
      `float t${i}=clamp((${x}-${ramp}.${xy})*${ramp}.${yw},0.0,1.0);` +
      `colorOut=mix(colorOut,${color},t${i}*t${i}*(3.0-2.0*t${i}));`;
  }
  return glsl;
};

/**
 * Stop `i` of `n` colours (n > 1): the given one, or spread evenly (as
 * `stopsProp` spreads them) when the stops do not match the colours, as
 * after a `colors` write that changed the count: the node switches to the
 * program of the new count, and its stops follow until `stops` is written.
 */
const stopAt = (stops: number[], n: number, i: number): number =>
  stops.length === n ? stops[i]! : i * (1 / (n - 1));

/**
 * Write the colours and stop ramps from row `first`: the first `n` colours,
 * with their own stops when every colour has one.
 */
export const packGradient = (
  u: UniformWriter,
  first: number,
  colors: number[],
  stops: number[],
  n = colors.length,
): void => {
  if (stops.length === colors.length && n < stops.length) {
    stops = stops.slice(0, n);
  }
  for (let i = 0; i < n; i++) {
    rgbaRow(u, first + i, colors[i]!);
  }
  for (let i = 1; i < n; i += 2) {
    const e0 = stopAt(stops, n, i - 1);
    const s0 = rampScale(e0, stopAt(stops, n, i));
    let e1 = 0;
    let s1 = 0;
    if (i + 1 < n) {
      e1 = stopAt(stops, n, i);
      s1 = rampScale(e1, stopAt(stops, n, i + 1));
    }
    u.row(first + n + ((i - 1) >> 1), e0, s0, e1, s1);
  }
};

/**
 * `radius`: the node's corner radii, in node pixels (a number or up to four,
 * top-left first). A gradient is the node's shader, so it draws the node's
 * quad itself: without a mask of its own the node's `borderRadius` would be
 * ignored.
 */
export const radiusProp = (): AdvancedProp<unknown> => ({
  default: [0, 0, 0, 0],
  resolve: (value) => (value === undefined ? [0, 0, 0, 0] : toVec4(value)),
});

/** Any corner is rounded: the gradient takes its masked program. */
export const isRounded = (radius: unknown): boolean => {
  const r = radius as Vec4;
  return r[0] > 0 || r[1] > 0 || r[2] > 0 || r[3] > 0;
};

/**
 * The colours a gradient can draw. A fragment shader is only promised 16
 * uniform vectors: `u_alpha` takes one, a linear gradient's axis one (a
 * radial gradient's size and centre two), and each colour one and a half.
 * The corner mask takes two more rows (one for a radial gradient, which
 * already holds the node size), which is one colour's worth.
 */
export const MAX_COLORS = 9;
export const MAX_ROUNDED_COLORS = 8;

let warned = false;

/**
 * How many of `colors` the program draws: all of them up to the cap, the
 * first ones past it (reported once, since the rest are silently missing).
 */
export const colorCount = (colors: number[], rounded: boolean): number => {
  const max = rounded ? MAX_ROUNDED_COLORS : MAX_COLORS;
  if (colors.length <= max) return colors.length;
  if (warned === false) {
    warned = true;
    console.warn(
      `A gradient draws at most ${MAX_COLORS} colours, ${MAX_ROUNDED_COLORS} with rounded corners: the rest are not drawn.`,
    );
  }
  return max;
};

/** The mask's varying: the pixel position from the node's centre. */
export const MASK_VARYING = 'varying vec2 v_mask;';

/** Vertex stage of the mask; `half` is half the node size, in pixels. */
export const maskVertexGlsl = (half: string): string =>
  `v_mask=(a_nodeCoords*2.0-1.0)*${half};`;

/**
 * Fragment stage of the mask: the rounded box's distance at `v_mask`, with
 * the corner's radius from row `radiusRow` (already factored), and the
 * half-pixel edge the rounded shaders use. Runs after `gl_FragColor` is set.
 */
export const maskFragmentGlsl = (half: string, radiusRow: number): string =>
  `vec4 r=u_params[${radiusRow}];` +
  'vec2 s=step(vec2(0.0),v_mask);' +
  'float rad=mix(mix(r.x,r.y,s.x),mix(r.w,r.z,s.x),s.y);' +
  `vec2 q=abs(v_mask)-${half}+rad;` +
  'float d=min(max(q.x,q.y),0.0)+length(max(q,0.0))-rad;' +
  'gl_FragColor*=clamp(0.5-d*INV_EDGE_WIDTH,0.0,1.0);';

/** Write the factored radii of a `w` x `h` node to row `i`. */
export const packRadius = (
  u: UniformWriter,
  i: number,
  radius: unknown,
  w: number,
  h: number,
): void => {
  const r = factorRadius(radius as Vec4, w, h);
  u.row(i, r[0], r[1], r[2], r[3]);
};

/** `colors`: a non-empty array, else the default (1.10). */
export const colorsProp = (def: number[]): AdvancedProp<unknown> => ({
  default: def,
  resolve: (value) =>
    value !== undefined && (value as number[]).length > 0
      ? (value as number[]).slice()
      : def.slice(),
});

/** `stops`: one per colour, else spread evenly (1.10). */
export const stopsProp = (def: number[]): AdvancedProp<unknown> => ({
  default: def,
  resolve(value, props) {
    const colors = props.colors as number[];
    const len = colors.length;
    if (value !== undefined && (value as number[]).length === len) {
      return (value as number[]).slice();
    }
    const stops: number[] = [];
    if (len === 1) {
      stops.push(0);
      return stops;
    }
    for (let i = 0; i < len; i++) {
      stops.push(i * (1 / (len - 1)));
    }
    return stops;
  },
});
