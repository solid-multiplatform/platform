/**
 * Touch scrolling for `Row` and `Column`.
 *
 * The physics live in one engine (`src/sdk/scroll.ts`). This module binds an
 * engine to a scene node, refreshes its bounds after layout, and routes a
 * pointer drag through nested scrollers: the innermost scroller on the
 * gesture's dominant axis claims it after a small slop, and the axis stays
 * locked for the rest of that drag. A horizontal rail inside a vertical page
 * therefore needs no per-screen code.
 */
import { supports, useCapabilities } from '../../sdk/capabilities.js';
import {
  AXIS_LOCK_SLOP,
  createScrollEngine,
  lockDragAxis,
  type DragSample,
  type ScrollEngine,
} from '../../sdk/scroll.js';
import type { ElementNode } from '../../core/elementNode.js';
import { focusBleed, type FocusBleed } from '../../sdk/reveal.js';

export interface TouchScrollOptions {
  axis: 'x' | 'y';
  /**
   * Snap slots in scene units, or a getter (a horizontal rail passes its item
   * width + gap). Omitted scrolls continuously.
   */
  snap?: number | (() => number);
  onPullToRefresh?: () => void;
}

export interface TouchScrollBinding {
  readonly axis: 'x' | 'y';
  readonly engine: ScrollEngine;
  /** A pointer drag from the scene's gesture recogniser, with event times. */
  drag(
    phase: 'start' | 'move' | 'end' | 'cancel',
    point: DragSample,
    origin: DragSample,
  ): void;
  /** Re-read the content and viewport sizes after a layout pass. */
  layout(): void;
  /** Bring a child on the focus path into view, only as far as needed. */
  reveal(child: ElementNode | undefined, duration?: number): void;
  /** Stop any fling or settle. */
  stop(): void;
  /**
   * A press landed inside the scroller (`onPointerDownCapture`): moving
   * content stops where it is drawn and is held. True when the press caught
   * it, so it is not a tap.
   */
  catch(): boolean;
  /** The press that caught the content ended (`onPointerUpCapture`). */
  release(): void;
  /** Move the content by a wheel delta (scene units, already normalised). */
  wheel(delta: number): void;
  /**
   * Adopt a position written by something else, before a drag claims it.
   * Does nothing while the engine is moving or holding the content: it knows
   * where the content is, in bounds or not.
   */
  sync(): void;
  dispose(): void;
}

/** A pointer sample from the scene pointer: a `ScenePoint`. */
type Point = DragSample;

const bindings = new WeakMap<ElementNode, TouchScrollBinding>();
/** The scrollers a finger is driving now. */
const driven = new WeakSet<TouchScrollBinding>();

/** Targets where focus movement, not direct manipulation, is the model. */
const TELEVISION_TARGETS = new Set([
  'tizen',
  'webos',
  'vizio',
  'roku',
  'android-tv',
  'apple-tv',
  // The console's pointer is a remote: its UI is the television's, d-pad
  // first, so direct-manipulation scrolling is not bound there.
  'ps4',
]);

/**
 * Whether the current host should honour `scroll="touch"`: a pointer-touch
 * host (mobile, web touch, the PS4's pointer remote) and never a television,
 * where the focus model stays the default even if its browser reports a
 * mouse (webOS does).
 */
export function supportsTouchScroll(): boolean {
  if (TELEVISION_TARGETS.has(useCapabilities().target)) return false;
  return supports('touch') || supports('mouse');
}

function clippingAncestor(node: ElementNode): ElementNode | undefined {
  let parent = node.parent;
  while (parent !== undefined) {
    if (parent.clipping) return parent;
    parent = parent.parent;
  }
  return undefined;
}

function treeRoot(node: ElementNode): ElementNode {
  let root = node;
  while (root.parent !== undefined) root = root.parent;
  return root;
}

const bleed: FocusBleed = { start: 0, end: 0 };

/**
 * Bind a scroll engine to `node`. The caller wires `binding.drag` to the
 * node's `onPointerDrag` and calls `layout` from `onLayout`.
 */
export function bindTouchScroll(
  node: ElementNode,
  options: TouchScrollOptions,
): TouchScrollBinding {
  const { axis } = options;
  const dimension = axis === 'x' ? 'width' : 'height';
  let base = 0;
  let inset = 0;
  let viewportSize = 0;
  let ready = false;

  // Direct manipulation writes the position every frame. A transition on the
  // node (focus navigation sets one for x/y) would make the renderer chase
  // each write with a 180 ms ease, lagging the finger and the settle; bypass
  // it for the engine's own writes and put it back for everything else.
  function writeAxis(value: number) {
    node.setImmediate(axis, value);
  }

  const engine = createScrollEngine({
    axis,
    snap: options.snap,
    onPullToRefresh: options.onPullToRefresh,
    onOffset(value) {
      if (ready) writeAxis(base - value);
    },
    // The renderer moves the node during a fling, glide or bounce. Direct
    // manipulation and changes to the logical offset use onOffset.
    // `role` tells Reduced Motion apart: a gesture's continuation keeps
    // moving, a programmatic scroll follows the motion policy.
    driver: {
      animate: (offset, duration, easing, role) =>
        node
          .animate({ [axis]: base - offset }, { duration, easing, role })
          .start(),
      read: () => base - (node[axis] || 0),
    },
  });

  function sync() {
    // A clamping sync during a flight or a catch would jump the content to
    // the edge (scroll-physics-08).
    if (ready && engine.settled()) engine.sync(base - (node[axis] || 0));
  }

  function layout() {
    if (!ready) {
      base = node[axis] || 0;
      ready = true;
    }
    const clip = clippingAncestor(node);
    const root = treeRoot(node);
    const viewport = clip ?? root;
    const visible = viewport[dimension] || 0;
    const content = node[dimension] || 0;
    const parent = node.parent;
    const parentStart = parent
      ? ((axis === 'x' ? parent.absX : parent.absY) as number) || 0
      : 0;
    const clipStart = clip
      ? ((axis === 'x' ? clip.absX : clip.absY) as number) || 0
      : 0;
    inset = parentStart - clipStart + base;
    viewportSize = visible;
    engine.layout(content, visible, inset);
    // Layout may run again with the same bounds during a flight. The
    // engine already handles a flight whose destination no longer fits.
    if (engine.settled()) sync();
  }

  function reveal(child: ElementNode | undefined, duration = 180) {
    if (!ready || child === undefined) return;
    // The child as its declared focus scale draws it, about its pivot.
    focusBleed(child, axis, bleed);
    const at = inset + ((child[axis] as number) || 0);
    engine.reveal(
      at - bleed.start,
      at + ((child[dimension] as number) || 0) + bleed.end,
      viewportSize,
      duration,
    );
  }

  // ---- Nested routing. The scene's pointer hands the drag to the nearest
  // node with `onPointerDrag`; this router walks out to the scrollers around
  // it and lets the gesture's dominant axis choose one. The lock lasts for
  // the drag, so a vertical page cannot steal a horizontal rail mid-gesture.
  let active: TouchScrollBinding | undefined;
  let origin: Point | undefined;
  let decided = false;

  function chainFrom(start: ElementNode): TouchScrollBinding[] {
    const chain: TouchScrollBinding[] = [];
    let current: ElementNode | undefined = start;
    while (current !== undefined) {
      const binding = bindings.get(current);
      if (binding !== undefined) chain.push(binding);
      current = current.parent;
    }
    return chain;
  }

  function decide(point: Point) {
    if (decided || origin === undefined) return;
    const dx = point.x - origin.x;
    const dy = point.y - origin.y;
    if (dx * dx + dy * dy < AXIS_LOCK_SLOP * AXIS_LOCK_SLOP) return;
    const chain = chainFrom(node);
    const index = lockDragAxis(
      chain.map((binding) => binding.axis),
      dx,
      dy,
      AXIS_LOCK_SLOP,
    );
    const target = index < 0 ? undefined : chain[index];
    // One finger drives a scroller. The scene's pointer gives a node's drag
    // to one finger, but two nodes can route to the same scroller (two rails
    // in one page, both dragged along the page): a second `start` would
    // restart the engine from that finger and throw the content between the
    // two. This drag waits, and takes the scroller where it is once the
    // other finger has lifted.
    if (target !== undefined && driven.has(target)) return;
    decided = true;
    if (target === undefined) return;
    active = target;
    driven.add(active);
    // Take the current position from the view: focus scrolling may have
    // moved it since the engine last wrote it.
    active.sync();
    active.engine.drag('start', point);
  }

  function drag(
    phase: 'start' | 'move' | 'end' | 'cancel',
    point: Point,
    at: Point,
  ) {
    if (phase === 'start') {
      release();
      decided = false;
      origin = { x: at.x, y: at.y };
      decide(point);
      return;
    }
    if (phase === 'move') {
      if (!decided) decide(point);
      if (active !== undefined) active.engine.drag('move', point);
      return;
    }
    if (active !== undefined) active.engine.drag(phase, point);
    release();
    decided = false;
    origin = undefined;
  }

  /** Give up the scroller this router drives, so another finger can. */
  function release() {
    if (active !== undefined) driven.delete(active);
    active = undefined;
  }

  const binding: TouchScrollBinding = {
    axis,
    engine,
    drag,
    layout,
    reveal,
    stop: () => engine.stop(),
    catch: () => engine.catch(),
    release: () => engine.release(),
    wheel(delta) {
      if (delta === 0) return;
      // A wheel is direct manipulation, like a finger: the content moves at
      // once, and the platform's own momentum is the event stream that
      // follows. No animation of our own.
      engine.stop();
      engine.to(engine.offset() + delta, 0);
    },
    sync,
    dispose() {
      if (bindings.get(node) === binding) bindings.delete(node);
      engine.stop();
      release();
      driven.delete(binding);
    },
  };
  bindings.set(node, binding);
  return binding;
}
