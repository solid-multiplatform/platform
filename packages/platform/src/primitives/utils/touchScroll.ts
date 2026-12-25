/**
 * Touch scrolling for `Row` and `Column`.
 *
 * The physics live in one engine (`src/sdk/scroll.ts`). This module binds an
 * engine to a scene node and refreshes its bounds after layout. Which
 * scroller a drag moves is the scene pointer's choice alone: the node
 * declares its axis (`dragAxis`), and a press that leaves the slop along it
 * reaches this binding's `drag`. A horizontal rail inside a vertical page
 * therefore needs no per-screen code.
 */
import { supports, useCapabilities } from '../../sdk/capabilities.js';
import { createScrollEngine, type ScrollEngine } from '../../sdk/scroll.js';
import type { ElementNode, ScenePoint } from '../../core/elementNode.js';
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
  /**
   * A pointer drag from the scene pointer, with event times. A mouse does
   * not drag content: `start` declines it (returns false).
   */
  drag(
    phase: 'start' | 'move' | 'end' | 'cancel',
    point: ScenePoint,
  ): boolean | void;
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
  /**
   * Move the content by a wheel delta (scene units, already normalised).
   * False when it cannot: a zero delta, or the content is at its edge in the
   * delta's direction, so the wheel goes on to the scroller around it.
   */
  wheel(delta: number): boolean;
  /**
   * Adopt a position written by something else, before a drag claims it.
   * Does nothing while the engine is moving or holding the content: it knows
   * where the content is, in bounds or not.
   */
  sync(): void;
  dispose(): void;
}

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

  function drag(phase: 'start' | 'move' | 'end' | 'cancel', point: ScenePoint) {
    if (phase === 'start') {
      // Desktop content views do not drag-scroll with a mouse: the wheel and
      // the keys scroll them. Declined, the press stays a press.
      if (point.pointerType === 'mouse') return false;
      // Take the current position from the view: focus scrolling may have
      // moved it since the engine last wrote it.
      sync();
    }
    engine.drag(phase, point);
  }

  return {
    axis,
    engine,
    drag,
    layout,
    reveal,
    stop: () => engine.stop(),
    catch: () => engine.catch(),
    release: () => engine.release(),
    wheel(delta) {
      if (delta === 0) return false;
      // A wheel is direct manipulation, like a finger: it takes over a
      // flight, the content moves at once, and the platform's own momentum
      // is the event stream that follows. No animation of our own.
      engine.stop();
      const from = engine.offset();
      const max = engine.max();
      if (from >= 0 && from <= max && (delta < 0 ? from <= 0 : from >= max))
        return false;
      engine.to(from + delta, 0);
      return true;
    },
    sync,
    dispose() {
      engine.stop();
    },
  };
}
