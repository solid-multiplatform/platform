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
// One round's nodes by depth in the tree, laid out deepest first; reused,
// emptied after every round.
const byDepth: ElementNode[][] = [];
// Stamps `LayoutBox.round`: the node is in the round under way.
let roundId = 0;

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
 * after the children whose sizes it reads. A layout that changes a node's
 * size lays its parent out in the same round, after the rest of the node's
 * depth, so a size reaches the top of any tree in one round. Anything else a
 * layout (or an `onLayout`) dirties is laid out in the next round; a node
 * queued again in its own round is laid out once. After
 * {@link LAYOUT_ROUNDS} rounds the queue is dropped with a dev warning:
 * something keeps writing a layout input from its own layout. Returns how
 * many layouts ran.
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
    const id = ++roundId;
    let deepest = -1;
    for (const node of layoutQueue) {
      let depth = 0;
      for (let p = node._parent; p !== undefined; p = p._parent) depth++;
      enterRound(node, depth, id);
      if (depth > deepest) deepest = depth;
    }
    layoutQueue.clear();
    try {
      for (let depth = deepest; depth >= 0; depth--) {
        const nodes = byDepth[depth];
        if (nodes === undefined) continue;
        for (let i = 0; i < nodes.length; i++) {
          const node = nodes[i]!;
          node.updateLayout();
          performed++;
          // Its size changed, so its layout queued the parent: one depth up,
          // still in this round.
          const parent = node._parent;
          if (
            depth > 0 &&
            parent !== undefined &&
            parent._lbox.round !== id &&
            layoutQueue.delete(parent)
          ) {
            enterRound(parent, depth - 1, id);
          }
        }
        nodes.length = 0;
      }
    } finally {
      for (let depth = 0; depth < byDepth.length; depth++) {
        const nodes = byDepth[depth];
        if (nodes !== undefined) nodes.length = 0;
      }
    }
  }
  return performed;
}

function enterRound(node: ElementNode, depth: number, id: number): void {
  node._lbox.round = id;
  (byDepth[depth] ??= []).push(node);
}
