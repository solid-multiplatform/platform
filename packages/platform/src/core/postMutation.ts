import { renderer } from './lightningInit.js';
import type { ElementNode } from './elementNode.js';
import type { SceneRenderer } from '@solid-multiplatform/renderer/contracts';
import {
  restoreFocusAfterRemoval,
  setActiveElementCore,
} from './focusManager.js';
import { flushLayout } from './layout.js';

// Unified post-mutation scheduler.
//
// Three phases run in one microtask (or one renderer-tick callback):
//   1. delete-flush — destroy nodes that were removed and not re-inserted
//   2. layout       — recompute flex layout for any dirty subtree
//   3. focus        — resolve forwardFocus on deferred elements, then apply
//
// Order matters: layout reads the rendered tree (so destroyed nodes must be
// gone), and focus reads the laid-out tree.
let postMutationQueued = false;
let nextActiveElement: ElementNode | null = null;
let deferredFocusElement: ElementNode | null = null;
/** Nodes whose layout is dirty: laid out in phase 2, deepest first. */
export const layoutQueue = new Set<ElementNode>();
const elementDeleteQueue: ElementNode[] = [];

export function enqueueDelete(node: ElementNode, n: number): void {
  if (node._queueDelete === undefined) {
    node._queueDelete = n;
    if (elementDeleteQueue.push(node) === 1) {
      schedulePostMutation();
    }
  } else {
    node._queueDelete += n;
  }
}

/** Focus `element` in the next focus phase, once its subtree has rendered. */
export function queueActiveElement(element: ElementNode): void {
  nextActiveElement = element;
  schedulePostMutation();
}

/** Run `element.setFocus()` again in the next focus phase (autofocus). */
export function queueDeferredFocus(element: ElementNode): void {
  deferredFocusElement = element;
  schedulePostMutation();
}

export function schedulePostMutation() {
  if (postMutationQueued) return;
  postMutationQueued = true;
  (renderer as SceneRenderer).reprocessUpdates?.(runPostMutation);
  queueMicrotask(runPostMutation);
}

export function runPostMutation() {
  postMutationQueued = false;

  // Phase 1: delete-flush
  if (elementDeleteQueue.length > 0) {
    for (const el of elementDeleteQueue) {
      if ((el._queueDelete ?? 0) < 0) {
        el.destroy();
      }
      el._queueDelete = undefined;
    }
    elementDeleteQueue.length = 0;
    // The focused node may have been removed. A pending programmatic focus
    // (a new screen's autofocus) is about to apply and owns the slot.
    if (nextActiveElement === null && deferredFocusElement === null) {
      restoreFocusAfterRemoval();
    }
  }

  // Phase 2: layout
  if (layoutQueue.size > 0) flushLayout();

  // Phase 3: focus.  setFocus() may have evaluated forwardFocus pre-render
  // (when no children existed yet); deferredFocusElement re-runs setFocus
  // here once the subtree has rendered, then setActiveElementCore is applied.
  if (deferredFocusElement !== null) {
    const el = deferredFocusElement;
    deferredFocusElement = null;
    el.setFocus();
  } else if (nextActiveElement !== null) {
    const element = nextActiveElement;
    nextActiveElement = null;
    setActiveElementCore(element);
  }
}

/**
 * Tests only: drop whatever a failed test left queued, and the flag of a
 * schedule that threw before its flush was queued.
 */
export function resetPostMutation(): void {
  postMutationQueued = false;
  layoutQueue.clear();
}
