/**
 * Leaving a screen edge's swipe to the app. With gesture navigation,
 * Android takes a swipe in from the left or right edge as Back: a slider or
 * a carousel that starts at the edge cannot be dragged there unless the app
 * asks the system to leave that part of the edge alone.
 */
import type { ElementNode } from '../core/elementNode.js';
import { getRenderer } from '../core/lightningInit.js';
import { visibleSceneRect } from '../core/utils.js';
import type { Rect } from './input.js';
import { peekService, serviceAvailable } from './registry.js';

/**
 * Service `systemGestures`: where the system should leave its edge
 * gestures to the app. Android 10 and later only.
 */
export interface SystemGesturesPort {
  /**
   * The rects, in scene units, where an edge swipe is the app's. Each call
   * replaces the last; `[]` gives every edge back to the system.
   */
  exclude(rects: readonly Rect[]): void;
}

declare module './registry.js' {
  interface ServiceProviders {
    systemGestures: SystemGesturesPort;
  }
}

/** The registered nodes, one entry per call. */
const nodes = new Set<() => ElementNode | undefined>();
/** What the port was last given. */
let sent: readonly Rect[] = [];
/** The renderer whose `idle` event recomputes the rects. */
let listening: object | undefined;

const sameRects = (a: readonly Rect[], b: readonly Rect[]) =>
  a.length === b.length &&
  a.every(
    (rect, i) =>
      rect.x === b[i]!.x &&
      rect.y === b[i]!.y &&
      rect.width === b[i]!.width &&
      rect.height === b[i]!.height,
  );

/**
 * Whether `node` is in the drawn tree. A removed node keeps its `parent`
 * and its last world bounds: it is not on screen, so it does not keep an
 * edge from the system.
 */
function inScene(node: ElementNode): boolean {
  let top = node;
  for (let parent = node.parent; parent !== undefined; parent = parent.parent) {
    if (!parent.children.includes(top)) return false;
    top = parent;
  }
  return top.lng === getRenderer()?.root;
}

/** Sends the registered nodes' drawn rects, when they changed. */
function sync(): void {
  const port = peekService('systemGestures');
  if (port === undefined) return;
  const rects: Rect[] = [];
  for (const node of nodes) {
    const element = node();
    if (element === undefined || !element.rendered || !inScene(element))
      continue;
    const rect = visibleSceneRect(element);
    if (rect.width > 0 && rect.height > 0) rects.push(rect);
  }
  if (sameRects(rects, sent)) return;
  sent = rects;
  port.exclude(rects);
}

/**
 * Asks the system to leave its edge gestures (Back, on Android with gesture
 * navigation) to `node` where it touches the screen's edge, so a swipe that
 * starts on it drags it instead. Returns a function that gives the edge
 * back; call it with `onCleanup`. Use it for a control that is dragged
 * sideways at the edge (a slider, a drawing surface, a carousel flush with
 * the edge), not for a whole screen.
 *
 * The rect is where the node is drawn, recomputed when the scene has
 * finished drawing a change (never per frame), and sent only when it moved.
 * Android honours at most 200 dp of exclusion along the left and right
 * edges (the lowest 200 dp when more is asked), and the gestures an app
 * cannot exclude (`insets('mandatorySystemGestures')`, the home swipe at
 * the bottom) stay the system's.
 * Does nothing on a host without the `systemGestures` service (iOS, where
 * the app cannot exclude the home swipe, the web, TVs, desktop).
 */
export function excludeSystemGestures(
  node: () => ElementNode | undefined,
): () => void {
  if (serviceAvailable('systemGestures') === 'unavailable') return () => {};
  const entry = () => node();
  nodes.add(entry);
  const renderer = getRenderer();
  if (renderer !== undefined && listening !== renderer) {
    // The scene contract has no `off`: the listener stays and returns at
    // once while no node is registered.
    listening = renderer;
    renderer.on('idle', () => {
      if (nodes.size > 0) sync();
    });
  }
  // A node already drawn counts now; one not drawn yet, after its frame.
  sync();
  return () => {
    if (nodes.delete(entry)) sync();
  };
}
