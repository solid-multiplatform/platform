import { factorRadius, toVec4, type Vec4 } from '../borderGeometry.js';
import { PRECISION, defaultVertex, edgeWidthDefine } from '../glsl.js';
import type { ShaderType } from '../ShaderType.js';

export interface CutoutProps {
  /** Corner radius of the cut: a number or up to four. */
  radius: number | number[];
}

/**
 * Erases the scene inside the node's box: everything painted before the
 * node, by its ancestors and earlier siblings, is taken away there, and the
 * page behind the canvas shows through. What is painted after it is drawn
 * over the cut as usual. HolePunch only empties its own node.
 *
 * Row 0: node size; row 1: radius. The fragment's alpha is the cut's
 * coverage times the node's alpha, so a node that fades in opens the cut
 * gradually. The node needs a colour with alpha, or no quad is drawn.
 */
export const Cutout: ShaderType<CutoutProps> = {
  erase: true,
  props: {
    radius: {
      default: [0, 0, 0, 0],
      resolve: (value: unknown) =>
        value !== undefined ? toVec4(value) : [0, 0, 0, 0],
    },
  } as unknown as ShaderType<CutoutProps>['props'],
  vertex: (ctx) =>
    defaultVertex(
      ctx.viewport,
      'uniform vec4 u_params[2];varying vec2 v_box;',
      'v_box=(a_nodeCoords-0.5)*u_params[0].xy;',
    ),
  fragment: (ctx) =>
    PRECISION +
    edgeWidthDefine(ctx.pixelRatio, ctx.resizable) +
    'uniform vec4 u_params[2];varying vec4 v_color;varying vec2 v_box;\n' +
    'void main(){vec2 p=v_box;vec2 stepVal=step(vec2(0.0),p);vec4 r4=u_params[1];' +
    'float r=mix(mix(r4.x,r4.y,stepVal.x),mix(r4.w,r4.z,stepVal.x),stepVal.y);' +
    'p=abs(p)-u_params[0].xy*0.5+r;' +
    'float dist=min(max(p.x,p.y),0.0)+length(max(p,0.0))-r;' +
    'gl_FragColor=vec4(0.0,0.0,0.0,clamp(0.5-dist*INV_EDGE_WIDTH,0.0,1.0)*v_color.a);}',
  pack(props, w, h, u) {
    u.row(0, w, h, 0, 0);
    const r = factorRadius(props.radius as Vec4, w, h);
    u.row(1, r[0], r[1], r[2], r[3]);
  },
};
