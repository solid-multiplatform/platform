// Utilities extracted from domRenderer.ts for clarity
import * as lng from '../webgl/exports/index.js';
import { Config } from './config.js';
import { DOMNode } from './domRenderer.js';

// #region Color & Gradient Utils

export const colorToRgba = (c: number) =>
  `rgba(${(c >> 24) & 0xff},${(c >> 16) & 0xff},${(c >> 8) & 0xff},${(c & 0xff) / 255})`;

export function buildGradientStops(colors: number[], stops?: number[]): string {
  if (!Array.isArray(colors) || colors.length === 0) return '';
  const positions: number[] = [];
  if (Array.isArray(stops) && stops.length === colors.length) {
    for (const v of stops) {
      if (typeof v !== 'number' || !isFinite(v)) {
        positions.push(0);
        continue;
      }
      let pct = v <= 1 ? v * 100 : v;
      if (pct < 0) pct = 0;
      if (pct > 100) pct = 100;
      positions.push(pct);
    }
  } else {
    const lastIndex = colors.length - 1;
    for (let i = 0; i < colors.length; i++) {
      positions.push(lastIndex === 0 ? 0 : (i / lastIndex) * 100);
    }
  }
  if (positions.length !== colors.length) {
    while (positions.length < colors.length)
      positions.push(positions.length === 0 ? 0 : 100);
  }
  return colors
    .map((color, idx) => `${colorToRgba(color)} ${positions[idx]!.toFixed(2)}%`)
    .join(', ');
}

export function getNodeLineHeight(props: {
  lineHeight?: number;
  fontSize: number;
}): number {
  return (
    props.lineHeight || Config.fontSettings.lineHeight || 1.2 * props.fontSize
  );
}

/** Legacy object-fit fall back for unsupported browsers */
export function computeLegacyObjectFit(
  node: DOMNode,
  img: HTMLImageElement,
  resizeMode: ({ type?: string } & Record<string, any>) | undefined,
  clipX: number,
  clipY: number,
  srcPos: null | { x: number; y: number },
  supportsObjectFit: boolean,
  supportsObjectPosition: boolean,
) {
  if (supportsObjectFit && supportsObjectPosition) return;
  const containerW = node.props.w || img.naturalWidth;
  const containerH = node.props.h || img.naturalHeight;
  const naturalW = img.naturalWidth || 1;
  const naturalH = img.naturalHeight || 1;
  const fitType = resizeMode?.type || (srcPos ? 'none' : 'fill');
  let drawW = naturalW;
  let drawH = naturalH;
  switch (fitType) {
    case 'cover': {
      const scale = Math.max(containerW / naturalW, containerH / naturalH);
      drawW = naturalW * scale;
      drawH = naturalH * scale;
      break;
    }
    case 'contain': {
      const scale = Math.min(containerW / naturalW, containerH / naturalH);
      drawW = naturalW * scale;
      drawH = naturalH * scale;
      break;
    }
    case 'fill': {
      drawW = containerW;
      drawH = containerH;
      break;
    }
  }
  let offsetX = (containerW - drawW) * clipX;
  let offsetY = (containerH - drawH) * clipY;
  if (srcPos) {
    offsetX = -srcPos.x;
    offsetY = -srcPos.y;
  }
  const styleParts = [
    'position: absolute',
    `width: ${Math.round(drawW)}px`,
    `height: ${Math.round(drawH)}px`,
    `left: ${Math.round(offsetX)}px`,
    `top: ${Math.round(offsetY)}px`,
    'display: block',
    'pointer-events: none',
  ];
  img.style.removeProperty('object-fit');
  img.style.removeProperty('object-position');
  if (resizeMode?.type === 'none') {
    styleParts[1] = `width: ${naturalW}px`;
    styleParts[2] = `height: ${naturalH}px`;
  }
  img.setAttribute('style', styleParts.join('; ') + ';');
}

export function applySubTextureScaling(
  node: DOMNode,
  img: HTMLImageElement,
  srcPos: InstanceType<lng.TextureMap['SubTexture']>['props'] | null,
) {
  if (!srcPos) return;
  const regionW = node.props.srcWidth ?? srcPos.w;
  const regionH = node.props.srcHeight ?? srcPos.h;
  if (!regionW || !regionH) return;
  const targetW = node.props.w || regionW;
  const targetH = node.props.h || regionH;
  const naturalW = img.naturalWidth || regionW;
  const naturalH = img.naturalHeight || regionH;
  const scaleX = targetW / regionW;
  const scaleY = targetH / regionH;
  img.style.width = naturalW + 'px';
  img.style.height = naturalH + 'px';
  img.style.objectFit = 'none';
  img.style.objectPosition = '0 0';
  img.style.transformOrigin = '0 0';
  const translateX = Math.round(-srcPos.x * scaleX);
  const translateY = Math.round(-srcPos.y * scaleY);
  img.style.transform = `translate(${translateX}px, ${translateY}px) scale(${scaleX}, ${scaleY})`;
  img.style.setProperty('-webkit-transform', img.style.transform);
  if (node.divBg) {
    const styleEl = node.divBg.style;
    if (
      styleEl.maskImage ||
      styleEl.webkitMaskImage ||
      /mask-image:/.test(node.divBg.getAttribute('style') || '')
    ) {
      img.style.display = 'none';
      const maskW = Math.round(naturalW * scaleX);
      const maskH = Math.round(naturalH * scaleY);
      const maskPosX = translateX;
      const maskPosY = translateY;
      styleEl.setProperty?.('mask-size', `${maskW}px ${maskH}px`);
      styleEl.setProperty?.('mask-position', `${maskPosX}px ${maskPosY}px`);
      styleEl.setProperty?.('-webkit-mask-size', `${maskW}px ${maskH}px`);
      styleEl.setProperty?.(
        '-webkit-mask-position',
        `${maskPosX}px ${maskPosY}px`,
      );
    }
  }
}
function interpolate(start: number, end: number, t: number): number {
  return start + (end - start) * t;
}

function interpolateColor(start: number, end: number, t: number): number {
  return (
    ((interpolate((start >> 24) & 0xff, (end >> 24) & 0xff, t) << 24) |
      (interpolate((start >> 16) & 0xff, (end >> 16) & 0xff, t) << 16) |
      (interpolate((start >> 8) & 0xff, (end >> 8) & 0xff, t) << 8) |
      interpolate(start & 0xff, end & 0xff, t)) >>>
    0
  );
}

export function interpolateProp(
  name: string,
  start: number,
  end: number,
  t: number,
): number {
  return name.startsWith('color')
    ? interpolateColor(start, end, t)
    : interpolate(start, end, t);
}

export function compactString(input: string): string {
  return input.replace(/\s*\n\s*/g, ' ');
}

// #region Renderer State Utils

export function isRenderStateInBounds(state: lng.CoreNodeRenderState): boolean {
  return state === 4 || state === 8;
}

export function nodeHasTextureSource(node: DOMNode): boolean {
  const textureType = node.props.texture?.type;
  return (
    !!node.props.src ||
    textureType === lng.TextureType.image ||
    textureType === lng.TextureType.subTexture
  );
}

/**
 * Normalize a `boundsMargin` value (scalar or per-side tuple) into a
 * `[top, right, bottom, left]` tuple.
 */
export function normalizeBoundsMargin(
  margin: number | number[] | null | undefined,
): [number, number, number, number] {
  if (margin == null) return [0, 0, 0, 0];
  if (Array.isArray(margin) === false) {
    const m = (margin as number) || 0;
    return [m, m, m, m];
  }
  const arr = margin as number[];
  return [arr[0] || 0, arr[1] || 0, arr[2] || 0, arr[3] || 0];
}

/**
 * The scene contract's `renderState` of `node` from its current geometry,
 * as WebGL's ScenePass.classify derives it: the node's box against the
 * viewport (the root's box) intersected with the clip window of every
 * clipping ancestor; a clipping ancestor rotated in place does not clip.
 * Geometry is this backend's: position, render offset and mount, as `absX`
 * (scale and rotation are not applied). Clip windows intersect as the WebGL
 * clip store does: windows that do not meet leave one of no area where they
 * cross, and nothing is InViewport through a window of no area. A node not
 * attached to the root is `Init`; the root is `InViewport`.
 */
export function computeRenderStateForNode(
  node: DOMNode,
): lng.CoreNodeRenderState {
  const root = node.stage.root as DOMNode | undefined;
  if (!root) return 0;
  if (node === root) return 8;
  const chain: DOMNode[] = [];
  let ancestor = node.props.parent;
  while (ancestor !== root) {
    if (!(ancestor instanceof DOMNode)) return 0;
    chain.push(ancestor);
    ancestor = ancestor.props.parent;
  }

  const rootProps = root.props;
  let ax = (rootProps.x ?? 0) - (rootProps.w ?? 0) * (rootProps.mountX ?? 0);
  let ay = (rootProps.y ?? 0) - (rootProps.h ?? 0) * (rootProps.mountY ?? 0);
  // The viewport.
  const vx1 = ax;
  const vy1 = ay;
  const vx2 = ax + (rootProps.w ?? 0);
  const vy2 = ay + (rootProps.h ?? 0);
  // The clip window the ancestors close, when one does.
  let clipped = false;
  let cx1 = 0;
  let cy1 = 0;
  let cx2 = 0;
  let cy2 = 0;
  for (let i = chain.length - 1; i >= 0; i--) {
    const props = chain[i]!.props;
    const w = props.w ?? 0;
    const h = props.h ?? 0;
    ax += (props.x ?? 0) + (props.translateX ?? 0) - w * (props.mountX ?? 0);
    ay += (props.y ?? 0) + (props.translateY ?? 0) - h * (props.mountY ?? 0);
    const clipping = props.clipping;
    if (!clipping || (props.rotation ?? 0) !== 0) continue;
    let x1 = ax;
    let y1 = ay;
    let x2 = ax + w;
    let y2 = ay + h;
    if (Array.isArray(clipping)) {
      // Margins [top, right, bottom, left] grow the window past the box.
      y1 -= clipping[0] || 0;
      x2 += clipping[1] || 0;
      y2 += clipping[2] || 0;
      x1 -= clipping[3] || 0;
    }
    if (clipped) {
      x1 = Math.max(x1, cx1);
      y1 = Math.max(y1, cy1);
      x2 = Math.min(x2, cx2);
      y2 = Math.min(y2, cy2);
      // Windows that do not meet leave one of no area where they cross.
      if (x2 < x1) x2 = x1;
      if (y2 < y1) y2 = y1;
    }
    clipped = true;
    cx1 = x1;
    cy1 = y1;
    cx2 = x2;
    cy2 = y2;
  }

  // The window: the viewport and the clip, uncapped, so that a window that
  // left the viewport crosses itself as WebGL's does.
  let x1 = vx1;
  let y1 = vy1;
  let x2 = vx2;
  let y2 = vy2;
  if (clipped) {
    if (cx1 > x1) x1 = cx1;
    if (cy1 > y1) y1 = cy1;
    if (cx2 < x2) x2 = cx2;
    if (cy2 < y2) y2 = cy2;
  }

  const props = node.props;
  const width = props.w ?? 0;
  const height = props.h ?? 0;
  const left =
    ax + (props.x ?? 0) + (props.translateX ?? 0) - width * (props.mountX ?? 0);
  const top =
    ay +
    (props.y ?? 0) +
    (props.translateY ?? 0) -
    height * (props.mountY ?? 0);
  const right = left + width;
  const bottom = top + height;

  // A window of no area shows nothing; the margin test reads its edges.
  if (
    x1 < x2 &&
    y1 < y2 &&
    left <= x2 &&
    right >= x1 &&
    top <= y2 &&
    bottom >= y1
  )
    return 8;

  const margin = normalizeBoundsMargin(node.stage.renderer.boundsMargin);
  if (
    left <= x2 + margin[1] &&
    right >= x1 - margin[3] &&
    top <= y2 + margin[2] &&
    bottom >= y1 - margin[0]
  ) {
    return 4;
  }

  // A node of zero size takes its parent's state.
  if (width === 0 || height === 0) {
    const parent = props.parent as DOMNode;
    return parent === root ? 8 : computeRenderStateForNode(parent);
  }
  return 2;
}
