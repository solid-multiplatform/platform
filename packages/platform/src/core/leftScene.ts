import type { ElementNode } from './elementNode.js';

/**
 * Whether `node` cannot be reached from its parent: it was taken out of the
 * tree, or its exit is running (`markLeaving`).
 */
const cutOff = (node: ElementNode, parent: ElementNode): boolean =>
  node._leaving || parent.children.indexOf(node) === -1;

/**
 * Whether `node`, or an ancestor of it, has left the scene. A removed node
 * keeps its `parent`, and keeps its backend node while an `onDestroy` promise
 * runs (a screen's exit), so neither `parent` nor `destroyed` can tell.
 */
export function leftScene(node: ElementNode): boolean {
  let child = node;
  for (let parent = node.parent; parent !== undefined; parent = parent.parent) {
    if (cutOff(child, parent)) return true;
    child = parent;
  }
  return false;
}

/** The nearest ancestor of `node`, which has left the scene, that has not. */
export function nearestLiveAncestor(
  node: ElementNode,
): ElementNode | undefined {
  // Above the topmost cut every node is in the scene.
  let live = node.parent;
  let child = node;
  for (let parent = node.parent; parent !== undefined; parent = parent.parent) {
    if (cutOff(child, parent)) live = parent;
    child = parent;
  }
  return live;
}
