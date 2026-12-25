/**
 * Layout invalidation (design: layout track, sections 2.1 and 3.1). A write
 * to a layout input marks the node whose layout it changes; the marks run
 * in the post-mutation microtask's layout phase. Nothing runs while idle.
 */
import type { ElementNode } from './elementNode.js';
import { isDev } from './env.js';
import { layoutQueue, schedulePostMutation } from './postMutation.js';

/** How many times phase 2 lays out what the previous round dirtied. */
const LAYOUT_ROUNDS = 8;
// One round's nodes, deepest first; reused, emptied after every round.
const layoutOrder: ElementNode[] = [];
const deeperFirst = (a: ElementNode, b: ElementNode) =>
  b._lbox.depth - a._lbox.depth;

/**
 * Set while the engine runs (`calculateFlex`, `constrainTextChildren`).
 * Its own writes then only store targets: they record no authored value
 * and mark nothing.
 */
export let inLayout = false;

export function beginLayout(): void {
  inLayout = true;
}

export function endLayout(): void {
  inLayout = false;
}

/**
 * Lay `node` out again in this microtask, when it lays out at all (a flex
 * container, or a node with `onLayout`). A no-op before render: rendering
 * queues the parent.
 */
export function markNeedsLayout(node: ElementNode): void {
  if (node.rendered && node._requiresLayout) {
    layoutQueue.add(node);
    schedulePostMutation();
  }
}

/**
 * Lay `node` out again in this microtask whatever its display: for changes
 * layout cannot see (`updateLayoutOn`, a measured text or image).
 */
export function requestLayout(node: ElementNode): void {
  if (node.rendered) {
    layoutQueue.add(node);
    schedulePostMutation();
  }
}

/**
 * Lays out every queued node, deepest first, so a container is laid out
 * after the children whose sizes it reads. A layout (or an `onLayout`) that
 * dirties another node queues it for the next round; a node queued again
 * in its own round is laid out once. After {@link LAYOUT_ROUNDS} rounds the
 * queue is dropped with a dev warning: something keeps writing a layout
 * input from its own layout. Returns how many layouts ran.
 */
export function flushLayout(): number {
  // A read inside a flush (`layoutRect` from an `onLayout`) gets the
  // geometry as it stands: the running flush finishes the queue.
  if (flushing) return 0;
  flushing = true;
  try {
    return flushRounds();
  } finally {
    flushing = false;
  }
}

let flushing = false;

function flushRounds(): number {
  let performed = 0;
  for (let round = 0; layoutQueue.size > 0; round++) {
    if (round === LAYOUT_ROUNDS) {
      if (isDev) {
        console.warn(
          `Layout did not settle after ${LAYOUT_ROUNDS} rounds: an onLayout or a layout write keeps invalidating these nodes:`,
          [...layoutQueue],
        );
      }
      layoutQueue.clear();
      break;
    }
    for (const node of layoutQueue) {
      let depth = 0;
      for (let p = node.parent; p !== undefined; p = p.parent) depth++;
      node._lbox.depth = depth;
      layoutOrder.push(node);
    }
    layoutQueue.clear();
    if (layoutOrder.length > 1) layoutOrder.sort(deeperFirst);
    try {
      for (let i = 0; i < layoutOrder.length; i++) {
        layoutOrder[i]!.updateLayout();
      }
      performed += layoutOrder.length;
    } finally {
      layoutOrder.length = 0;
    }
  }
  return performed;
}
