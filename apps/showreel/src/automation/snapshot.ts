/**
 * The scene as the automation sees it (design 7.4): every node with an id,
 * where it is, whether it is focused and whether any of it can be seen. It
 * is the cross-target source of truth (Roku has no accessibility tree), and
 * it walks the public node tree only when asked: O(nodes), nothing kept.
 */
import {
  isElementNode,
  rootNode,
  type ElementNode,
} from '@solid-multiplatform/platform';
import { focusPath } from '@solid-multiplatform/platform/focusManager';
import { useViewport } from '@solid-multiplatform/platform/app';

export type Rect = [x: number, y: number, width: number, height: number];

export interface SnapNode {
  id: string;
  role?: string;
  label?: string;
  /** In root units. */
  rect: Rect;
  /** The nearest clipping ancestor's rect. */
  clip?: Rect;
  focused: boolean;
  /** Some of it is inside every clipping ancestor and the viewport, and no alpha on the way is 0. */
  visible: boolean;
  text?: string;
}

interface SceneBounds {
  absX: number;
  absY: number;
  getWorldBounds?(): { x: number; y: number; width: number; height: number };
}

/**
 * Where a node is in root units: the backend's world bounds where the scene
 * contract offers them (they include every ancestor's scale), else its
 * absolute position and own size, which ignore scale. This is the app's
 * one read of a backend node.
 */
export function rectOf(node: ElementNode): Rect {
  const scene = node.lng as unknown as SceneBounds | undefined;
  const world = scene?.getWorldBounds?.();
  if (world !== undefined) return [world.x, world.y, world.width, world.height];
  return [
    scene?.absX ?? 0,
    scene?.absY ?? 0,
    node.width ?? 0,
    node.height ?? 0,
  ];
}

const intersect = (a: Rect, b: Rect): Rect => {
  const x = Math.max(a[0], b[0]);
  const y = Math.max(a[1], b[1]);
  const right = Math.min(a[0] + a[2], b[0] + b[2]);
  const bottom = Math.min(a[1] + a[3], b[1] + b[3]);
  return [x, y, Math.max(0, right - x), Math.max(0, bottom - y)];
};

const textOf = (node: ElementNode): string | undefined => {
  if (node._type !== 'textNode') return undefined;
  const text = (node as unknown as { getText(): string }).getText();
  return text !== '' ? text : undefined;
};

/** Every id'd node under `root`, in tree order. */
export function snapshot(root: ElementNode = rootNode): SnapNode[] {
  const view = useViewport();
  const screen: Rect = [0, 0, view.width, view.height];
  const focused = focusPath()[0];
  const out: SnapNode[] = [];
  const walk = (
    node: ElementNode,
    visibleArea: Rect,
    clip: Rect | undefined,
    shown: boolean,
  ) => {
    const rect = rectOf(node);
    const alive = shown && (node.alpha ?? 1) > 0;
    const id = node.id;
    if (typeof id === 'string' && id !== '') {
      const seen = intersect(rect, visibleArea);
      const entry: SnapNode = {
        id,
        rect,
        focused: node === focused,
        visible: alive && seen[2] > 0 && seen[3] > 0,
      };
      if (clip !== undefined) entry.clip = clip;
      const role = (node as { role?: unknown }).role;
      if (typeof role === 'string') entry.role = role;
      const label = (node as { ariaLabel?: unknown }).ariaLabel;
      if (typeof label === 'string') entry.label = label;
      const text = textOf(node);
      if (text !== undefined) entry.text = text;
      out.push(entry);
    }
    const clips = node.clipping === true;
    for (const child of node.children)
      if (isElementNode(child))
        walk(
          child,
          clips ? intersect(visibleArea, rect) : visibleArea,
          clips ? rect : clip,
          alive,
        );
  };
  walk(root, screen, undefined, true);
  return out;
}

/** The ids from the root to the focused node. */
export function focusIds(): string[] {
  const ids: string[] = [];
  const path = focusPath();
  for (let i = path.length - 1; i >= 0; i--) {
    const id = path[i]!.id;
    if (typeof id === 'string' && id !== '') ids.push(id);
  }
  return ids;
}

/** The node with `id`, if one is mounted. */
export function findById(
  id: string,
  root: ElementNode = rootNode,
): ElementNode | undefined {
  return root.searchChildrenById(id);
}
