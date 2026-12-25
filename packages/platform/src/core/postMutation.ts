import { renderer } from './lightningInit.js';
import { Config } from './config.js';
import { runDevOverflowAudit } from './overflowAudit.js';
import type { ElementNode } from './elementNode.js';
import type { SceneRenderer } from '@solid-multiplatform/renderer/contracts';
import {
  restoreFocusAfterRemoval,
  setActiveElementCore,
} from './focusManager.js';
import { activeElement } from './activeElement.js';
import { flushLayout } from './layout.js';
import { leftScene } from './leftScene.js';
import { isElementNode } from './utils.js';

// Unified post-mutation scheduler.
//
// Four phases run in one microtask (or one renderer-tick callback):
//   1. delete-flush — destroy nodes that were removed and not re-inserted
//   2. layout       — recompute flex layout for any dirty subtree
//   3. focus        — apply the pending focus request
//   4. after layout — the one-shot `onAfterLayout` callbacks
//
// Order matters: layout reads the rendered tree (so destroyed nodes must be
// gone), and focus and motion read the laid-out tree.
let postMutationQueued = false;
// One pending focus request: the latest setFocus() or autofocus wins.
let pendingFocus: ElementNode | null = null;
// The request still has its forwardFocus to resolve (autofocus, or a
// setFocus() before the node rendered): the focus phase calls setFocus()
// again, once the node's children have rendered.
let pendingResolve = false;
// The last node that asked before it rendered. A node takes the slot when it
// renders, so one whose Suspense is still waiting holds nothing up; of several
// that asked and render together, the last to ask keeps it.
let lastUnrendered: ElementNode | null = null;
/**
 * An element left the scene, and the focused element has not been looked for
 * in the scene since.
 */
let checkFocused = false;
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
  // Also for a preserved node, which is not queued here: focus leaves it too.
  if (n < 0) queueFocusCheck();
  if (node._queueDelete === undefined) {
    node._queueDelete = n;
    if (elementDeleteQueue.push(node) === 1) {
      schedulePostMutation();
    }
  } else {
    node._queueDelete += n;
  }
}

function queueFocusCheck(): void {
  if (checkFocused) return;
  checkFocused = true;
  schedulePostMutation();
}

/**
 * Marks a view that starts its exit while it stays in the tree, or that turned
 * round and stays. Focus moves off it now, not when the exit has run, and
 * arrows, Tab and the pointer pass it over meanwhile. One that turns round
 * after focus left it asks for focus as one that mounts does.
 */
export function markLeaving(node: ElementNode, leaving: boolean): void {
  node._leaving = leaving;
  if (leaving) queueFocusCheck();
  else if (!node._inFocusPath) requestAutofocus(node);
}

/**
 * The `autofocus` requests under `node`, in the order a render makes them.
 * Returns whether there is one.
 */
export function requestAutofocus(node: ElementNode): boolean {
  let found = !!node._autofocus;
  for (const child of node.children) {
    if (isElementNode(child) && requestAutofocus(child)) found = true;
  }
  if (node._autofocus) requestFocus(node, true);
  return found;
}

/**
 * Asks for focus on `element` in the next focus phase. One request is pending
 * at a time and the latest replaces it, whichever kind each is: a setFocus()
 * made after an autofocus wins, and so does an autofocus made after a
 * setFocus(). With `resolve` the focus phase runs `element.setFocus()` again,
 * so that its forwardFocus sees the children rendered by then. A node that
 * has not rendered asks when it does ({@link requestFocusOnRender}).
 */
export function requestFocus(element: ElementNode, resolve: boolean): void {
  if (element.rendered) {
    pendingFocus = element;
    pendingResolve = resolve;
  } else {
    lastUnrendered = element;
  }
  schedulePostMutation();
}

/**
 * The request of a node with `autofocus` (or a setFocus() made before it
 * rendered), made now that it is in the scene.
 */
export function requestFocusOnRender(element: ElementNode): void {
  if (pendingFocus === null || pendingFocus !== lastUnrendered)
    requestFocus(element, true);
}

/** Whether a request is pending for a node that is in the scene. */
export function focusRequested(): boolean {
  return pendingFocus !== null && !leftScene(pendingFocus);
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
  }
  lastUnrendered = null;
  // The focused node may have been removed. A pending request (a new screen's
  // autofocus, a dialog's restore) is newer and wins: it applies below, and
  // the next pass looks whether it moved focus (a focus trap refuses one, a
  // forwardFocus may name nothing).
  if (checkFocused && pendingFocus === null) {
    checkFocused = false;
    restoreFocusAfterRemoval();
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

  // Phase 3: focus.
  const element = pendingFocus;
  if (element !== null) {
    const resolve = pendingResolve;
    pendingFocus = null;
    pendingResolve = false;
    // A node out of the scene never takes focus.
    if (leftScene(element)) restoreFocusAfterRemoval(element);
    else if (resolve) element.setFocus();
    else {
      const focused = activeElement();
      if (focused !== element) {
        // Focus moving to a node in the scene answers the check, so a step in
        // a windowed list, which removes the item it scrolls off, costs one
        // pass. A focus trap can refuse the move.
        const check = checkFocused;
        checkFocused = false;
        setActiveElementCore(element);
        if (check && activeElement() === focused) checkFocused = true;
      }
    }
  }
  if (checkFocused) schedulePostMutation();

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
  pendingFocus = null;
  pendingResolve = false;
  lastUnrendered = null;
  checkFocused = false;
}
