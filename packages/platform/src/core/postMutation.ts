import { renderer } from './lightningInit.js';
import { Config } from './config.js';
import { runDevOverflowAudit } from './overflowAudit.js';
import type { ElementNode } from './elementNode.js';
import type { SceneRenderer } from '@solid-multiplatform/renderer/contracts';
import {
  restoreFocusAfterRemoval,
  setActiveElementCore,
} from './focusManager.js';
import { flushLayout } from './layout.js';

// Unified post-mutation scheduler.
//
// Four phases run in one microtask (or one renderer-tick callback):
//   1. delete-flush — destroy nodes that were removed and not re-inserted
//   2. layout       — recompute flex layout for any dirty subtree
//   3. focus        — resolve forwardFocus on deferred elements, then apply
//   4. after layout — the one-shot `onAfterLayout` callbacks
//
// Order matters: layout reads the rendered tree (so destroyed nodes must be
// gone), and focus and motion read the laid-out tree.
let postMutationQueued = false;
let nextActiveElement: ElementNode | null = null;
let deferredFocusElement: ElementNode | null = null;
/** Nodes whose layout is dirty: laid out in phase 2, deepest first. */
export const layoutQueue = new Set<ElementNode>();
const elementDeleteQueue: ElementNode[] = [];
/**
 * Development builds: the nodes laid out since the last flush, for the
 * overflow audit. updateLayout records them, so the layouts a text's
 * `loaded` event and Virtual run outside phase 2 are audited at the next
 * flush too.
 */
export const laidOut: ElementNode[] = [];

/** One-shot callbacks for after the next layout (`onAfterLayout`). */
let afterLayoutQueue: (() => void)[] = [];

/**
 * Run `fn` once, after the next layout pass and its focus change: in the
 * pass a mutation has queued, or in one queued now. With `wait` it queues
 * none: it runs in the next pass something else queues (a text's
 * measurement queues one). An empty queue costs the pass nothing. Motion
 * starts here from poses resolved against the laid-out size
 * (core/motion/presence.ts).
 */
export function onAfterLayout(fn: () => void, wait = false): void {
  afterLayoutQueue.push(fn);
  if (!wait) schedulePostMutation();
}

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
  // Development builds report what this layout left outside its clip or
  // panel (core/overflowAudit.ts). The guard is spelled out, not isDev:
  // Vite 8 does not fold isDev across modules, so with isDev here the
  // audit would ship in production bundles (checks/prod-strip.mjs).
  if (import.meta.env && import.meta.env.DEV && laidOut.length > 0) {
    if (Config.overflowAudit) runDevOverflowAudit(laidOut);
    laidOut.length = 0;
  }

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

  // Phase 4: after layout. A callback that registers another one gets the
  // next pass.
  if (afterLayoutQueue.length > 0) {
    const queue = afterLayoutQueue;
    afterLayoutQueue = [];
    for (let i = 0; i < queue.length; i++) queue[i]!();
  }
}

/**
 * Tests only: drop whatever a failed test left queued, and the flag of a
 * schedule that threw before its flush was queued.
 */
export function resetPostMutation(): void {
  postMutationQueued = false;
  layoutQueue.clear();
  afterLayoutQueue = [];
}
