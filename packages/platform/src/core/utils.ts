import type { SceneNode } from '@solid-multiplatform/renderer/contracts';
import { Config, isDev } from './config.js';
import type { ElementText } from './intrinsicTypes.js';
import { ElementNode } from './elementNode.js';
import { flushLayout } from './layout.js';
import { NodeType, TextNode } from './nodeTypes.js';

function hasDebug(node: any) {
  return isObject(node) && node.debug;
}

export function log(
  msg: string,
  node: ElementNode | ElementText | TextNode,
  ...args: any[]
) {
  if (isDev) {
    if (Config.debug || hasDebug(node) || hasDebug(args[0])) {
      console.log(msg, node, ...args);
    }
  }
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
export const isFunction = (obj: unknown): obj is Function =>
  typeof obj === 'function';

export function isObject(
  item: unknown,
): item is Record<string | number | symbol, unknown> {
  return item !== null && typeof item === 'object';
}

export function isArray(item: unknown): item is any[] {
  return Array.isArray(item);
}

export function isString(item: unknown): item is string {
  return typeof item === 'string';
}

export function isNumber(item: unknown): item is number {
  return typeof item === 'number';
}

export function isInteger(item: unknown): item is number {
  return Number.isInteger(item);
}

export function isINode(node: object): node is SceneNode {
  return 'destroy' in node && typeof node.destroy === 'function';
}

export function isElementNode(node: unknown): node is ElementNode {
  return node instanceof ElementNode;
}

export function isElementText(
  node: ElementNode | ElementText | TextNode,
): node is ElementText {
  return node._type === NodeType.TextNode;
}

export function isTextNode(
  node: ElementNode | ElementText | TextNode,
): node is TextNode {
  return node._type === NodeType.Text;
}

export function keyExists(
  obj: Record<string, unknown>,
  keys: (string | number | symbol)[],
) {
  for (const key of keys) {
    if (key in obj) {
      return true;
    }
  }
  return false;
}

export function spliceItem<T>(
  arr: T[],
  item: T,
  deleteCount: number,
  ...insert: T[]
): number {
  const index = arr.indexOf(item);
  if (index > -1) {
    arr.splice(index, deleteCount, ...insert);
  }
  return index;
}

export function logRenderTree(node: ElementNode) {
  const tree = [node];
  let parent = node.parent;
  while (parent) {
    tree.push(parent);
    parent = parent.parent;
  }
  tree.reverse();

  let output = `
function convertEffectsToShader(styleEffects) {
  const effects = [];
  let index = 0;

  for (const [type, props] of Object.entries(styleEffects)) {
    effects.push({ type, props });
    index++;
  }
  return createShader('DynamicShader', { effects });
}
`;
  tree.forEach((node, i) => {
    if (!node._rendererProps) {
      return;
    }
    node._rendererProps.parent = undefined;
    node._rendererProps.shader = undefined;
    const props = JSON.stringify(node._rendererProps, null, 2);
    const effects = node._effects
      ? `props${i}.shader = convertEffectsToShader(${JSON.stringify(node._effects, null, 2)});`
      : '';
    const parent = i === 0 ? 'rootNode' : `node${i - 1}`;
    output += `
const props${i} = ${props};
props${i}.parent = ${parent};
${effects}
const node${i} = renderer.createNode(props${i});
`;
  });

  return output;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Calculates the rectangle of an element on the screen,
 * taking into account its position, size, and scaling.
 *
 * @param el   - The element to calculate the rectangle for.
 * @param from - Optional ancestor element to calculate the rectangle relative to.
 * @param out  - Optional output rectangle to fill with the result.
 * @returns The rectangle of the element on the screen.
 */
export function getElementScreenRect(
  el: ElementNode | ElementText,
  from?: ElementNode,
  out: Rect = { x: 0, y: 0, width: 0, height: 0 },
): Rect {
  out.x = 0;
  out.y = 0;
  out.width = el.width;
  out.height = el.height;

  if (el.scaleX != null) out.width *= el.scaleX;
  if (el.scaleY != null) out.height *= el.scaleY;

  let curr = el as ElementNode | undefined | null;
  while (curr != null && curr !== from) {
    out.x += curr.x;
    out.y += curr.y;

    if (curr.scaleX != null) {
      out.x += (curr.width / 2) * (1 - curr.scaleX);
    }
    if (curr.scaleY != null) {
      out.y += (curr.height / 2) * (1 - curr.scaleY);
    }

    curr = curr.parent;
  }

  if (Config.rendererOptions != null) {
    const dpr = Config.rendererOptions.deviceLogicalPixelRatio;
    if (dpr != null) {
      out.x *= dpr;
      out.y *= dpr;
      out.width *= dpr;
      out.height *= dpr;
    }
  }

  return out;
}

/**
 * Where `node` is drawn, in scene units: its box after every ancestor's
 * translation, mount, scale and pivot (and, where the backend reports it,
 * rotation). This is what an overlay anchors to; `absX`/`absY` are
 * translation only.
 *
 * A backend that composes world bounds reports them (as of its last frame);
 * otherwise each node's box is composed from the root down, scaling about
 * the node's pivot (the centre by default). Read it when it is needed (when
 * a menu opens), never per frame.
 */
export function sceneRect(node: ElementNode): Rect {
  const lng = node.lng as Partial<SceneNode> | undefined;
  if (node.rendered && typeof lng?.getWorldBounds === 'function')
    return lng.getWorldBounds();
  return layoutRect(node);
}

/**
 * Where the props `node` and its ancestors have now put it, in scene units:
 * each box composed from the root down, with mount and a scale about the
 * pivot, without rotation. Unlike {@link sceneRect} on a backend that
 * composes world bounds, it needs no frame: a prop written a moment ago
 * (a layout, a move set at once) and a node not yet drawn count already.
 * A layout input written since the last layout runs the pending layouts
 * first, rather than at the end of the microtask.
 */
export function layoutRect(node: ElementNode): Rect {
  flushLayout();
  let x0 = 0;
  let y0 = 0;
  let x1 = node.width || 0;
  let y1 = node.height || 0;
  for (
    let current: ElementNode | undefined = node;
    current != null;
    current = current.parent
  ) {
    const scene = current.lng as Partial<SceneNode> | undefined;
    const w = current.width || 0;
    const h = current.height || 0;
    const scale = scene?.scale ?? 1;
    const sx = scene?.scaleX ?? scale;
    const sy = scene?.scaleY ?? scale;
    // The node's top-left in its parent, then a scale about its pivot.
    const left = (current.x || 0) - w * (scene?.mountX ?? 0);
    const top = (current.y || 0) - h * (scene?.mountY ?? 0);
    const px = w * (scene?.pivotX ?? scene?.pivot ?? 0.5);
    const py = h * (scene?.pivotY ?? scene?.pivot ?? 0.5);
    x0 = left + px + (x0 - px) * sx;
    x1 = left + px + (x1 - px) * sx;
    y0 = top + py + (y0 - py) * sy;
    y1 = top + py + (y1 - py) * sy;
  }
  return {
    x: Math.min(x0, x1),
    y: Math.min(y0, y1),
    width: Math.abs(x1 - x0),
    height: Math.abs(y1 - y0),
  };
}

/**
 * The part of `rect` (by default `sceneRect(node)`) that `node`'s clipping
 * ancestors leave drawn: its intersection with each one's scene rect, grown
 * by its clip margins (`clipping: [top, right, bottom, left]`), in scene
 * units. Width or height 0 when a clip hides all of it. Like `sceneRect`,
 * read it when it is needed: it schedules nothing.
 */
export function visibleSceneRect(
  node: ElementNode,
  rect: Rect = sceneRect(node),
): Rect {
  let x0 = rect.x;
  let y0 = rect.y;
  let x1 = rect.x + rect.width;
  let y1 = rect.y + rect.height;
  for (
    let ancestor: ElementNode | undefined = node.parent;
    ancestor != null;
    ancestor = ancestor.parent
  ) {
    const clipping = ancestor.clipping as unknown;
    if (!clipping) continue;
    const clip = sceneRect(ancestor);
    const margins = Array.isArray(clipping)
      ? (clipping as number[])
      : undefined;
    x0 = Math.max(x0, clip.x - (margins?.[3] || 0));
    y0 = Math.max(y0, clip.y - (margins?.[0] || 0));
    x1 = Math.min(x1, clip.x + clip.width + (margins?.[1] || 0));
    y1 = Math.min(y1, clip.y + clip.height + (margins?.[2] || 0));
  }
  return {
    x: x0,
    y: y0,
    width: Math.max(0, x1 - x0),
    height: Math.max(0, y1 - y0),
  };
}

/**
 * Whether nothing of `node` is drawn for its alpha: its own, or one it
 * inherits, is 0 now. A fade out counts once it has ended, a fade in no
 * longer from its start.
 */
export function isFadedOut(node: ElementNode): boolean {
  for (
    let current: ElementNode | undefined = node;
    current != null;
    current = current.parent
  ) {
    // The getter gives what a fade is heading to, the backend's node what it
    // draws (or, where the compositor runs the fade, where that started).
    const drawn = current.lng as Partial<SceneNode> | undefined;
    if (current.alpha === 0 && drawn?.alpha === 0) return true;
    if (current.ignoreParentAlpha) return false;
  }
  return false;
}

/**
 * Whether the element is on the focus path: focused itself, or containing the
 * focused element. True whether or not the focus is drawn: a pointer-first
 * host hides the ring (the `$focus` state) after a click, and the element
 * still has focus.
 */
export function isFocused(el: ElementNode | ElementText): boolean {
  return el?._inFocusPath === true;
}
export const hasFocus = isFocused;
