/**
 * Behaviour every scene backend must share, checked through the contract
 * alone. A backend's test file builds a {@link ConformanceHarness} and runs
 * each returned case with its own test runner:
 *
 *   for (const c of sceneConformance(harness)) test(c.name, c.run);
 *
 * The cases use no test-runner API, so the same list runs under Vitest in a
 * browser, Vitest in jsdom, node:test and Jest.
 */
import {
  RenderState,
  type RenderStateValue,
  type SceneAnimationController,
  type SceneEffectKind,
  type SceneNode,
  type SceneRenderer,
  type SceneTextNode,
} from '../contracts.js';
import { imageConformance } from './images.js';

export interface ConformanceHarness {
  /** A fresh renderer with an empty root. */
  create(): SceneRenderer;
  /** Resolves once the backend has applied pending updates (a frame). */
  settle(): Promise<void>;
  /**
   * The children of `node` in paint order for equal zIndex. The contract has
   * no child list, so each backend reads its own.
   */
  childrenOf(node: SceneNode): SceneNode[];
  /**
   * How many frame or timer callbacks the backend has scheduled so far. When
   * given, an idle scene must not add to it.
   */
  scheduled?(): number;
  /**
   * The backend's known gaps: a case name to the id of the finding that
   * tracks it. Such a case is returned with its `gap` set, and the runner
   * expects it to fail, so the gap stays visible and the run turns red the
   * day it is fixed. A name that is no case throws.
   */
  gaps?: Record<string, string>;
  /**
   * Image URLs the backend can load, for the image cases (images.ts): a
   * 64 x 32 PNG, a 1 x 1 PNG, a .png that answers 404, and a .png of bytes
   * that are no image. Without them only the capability case runs.
   */
  images?: { wide: string; pixel: string; missing: string; corrupt: string };
}

export interface ConformanceCase {
  name: string;
  run(): Promise<void>;
  /** The finding id of a known gap (`ConformanceHarness.gaps`): it fails. */
  gap?: string;
}

function fail(message: string): never {
  throw new Error('scene conformance: ' + message);
}
function equal(actual: unknown, expected: unknown, what: string): void {
  if (actual !== expected)
    fail(`${what}: expected ${String(expected)}, got ${String(actual)}`);
}
/** `renderState` is not InViewport: InBounds or OutOfBounds, by the margin. */
function notShown(node: SceneNode, what: string): void {
  if (node.renderState === RenderState.InViewport)
    fail(`${what}: renderState is InViewport`);
}
function order(
  h: ConformanceHarness,
  parent: SceneNode,
  expected: SceneNode[],
  what: string,
): void {
  const actual = h.childrenOf(parent);
  const same =
    actual.length === expected.length &&
    actual.every((node, i) => node === expected[i]);
  if (!same)
    fail(
      `${what}: paint order is [${actual.map((n) => n.x).join(', ')}], expected [${expected.map((n) => n.x).join(', ')}] (by x)`,
    );
}

function near(
  actual: number,
  expected: number,
  tolerance: number,
  what: string,
): void {
  if (!(Math.abs(actual - expected) <= tolerance))
    fail(`${what}: expected ${expected} within ${tolerance}, got ${actual}`);
}
const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));
/** `promise`, or a failure when it has not settled after `ms`. */
function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () =>
        reject(
          new Error(`scene conformance: ${what} did not happen in ${ms} ms`),
        ),
      ms,
    );
    promise.then((value) => {
      clearTimeout(timer);
      resolve(value);
    }, reject);
  });
}

/**
 * The y of a CSS cubic-bezier at x = `progress`, by bisection. The suite's
 * own reference: it shares no code with any backend's easing.
 */
function cubicBezier(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  progress: number,
): number {
  const at = (a: number, b: number, t: number) =>
    3 * (1 - t) * (1 - t) * t * a + 3 * (1 - t) * t * t * b + t * t * t;
  let low = 0;
  let high = 1;
  for (let i = 0; i < 40; i++) {
    const mid = (low + high) / 2;
    if (at(x1, x2, mid) < progress) low = mid;
    else high = mid;
  }
  return at(y1, y2, (low + high) / 2);
}

/**
 * Where a spring of the scene contract is, and how fast it moves (units per
 * second), `ms` after it began at `from` with `velocity` units per second,
 * pulled to `to`: the equation of motion
 * `mass * x'' = -stiffness * x - damping * x'`, integrated in steps of half
 * a millisecond (Runge-Kutta). The suite's own reference: it shares no code
 * with the solver the backends use.
 */
function springAt(
  spring: { stiffness: number; damping: number; mass: number },
  from: number,
  to: number,
  velocity: number,
  ms: number,
): [position: number, velocity: number] {
  const { stiffness, damping, mass } = spring;
  const pull = (x: number, v: number) => (-stiffness * x - damping * v) / mass;
  const steps = Math.ceil(ms / 0.5);
  const h = ms / 1000 / (steps || 1);
  let x = from - to;
  let v = velocity;
  for (let i = 0; i < steps; i++) {
    const a1 = pull(x, v);
    const a2 = pull(x + (h / 2) * v, v + (h / 2) * a1);
    const a3 = pull(x + (h / 2) * v + ((h * h) / 4) * a1, v + (h / 2) * a2);
    const a4 = pull(x + h * v + ((h * h) / 2) * a2, v + h * a3);
    x += h * v + ((h * h) / 6) * (a1 + a2 + a3);
    v += (h / 6) * (a1 + 2 * a2 + 2 * a3 + a4);
  }
  return [to + x, v];
}

/**
 * The physics of SwiftUI's `Spring(duration:bounce:)`, the duration in ms:
 * with mass 1 and `w = 2 * pi / duration`, stiffness `w^2` and damping
 * `2 * zeta * w`, where `zeta` is `1 - bounce`, or `1 / (1 + bounce)` below
 * 0. `.spring(response:dampingFraction:)` is the one whose `zeta` is the
 * fraction.
 */
function apple(duration: number, bounce: number) {
  const w = (2 * Math.PI) / (duration / 1000);
  const zeta = bounce >= 0 ? 1 - bounce : 1 / (1 + bounce);
  return { stiffness: w * w, damping: 2 * zeta * w, mass: 1 };
}

/**
 * The curve names every backend knows, as CSS cubic-bezier control points,
 * and one `cubic-bezier()` string. `linear`, `step-start` and `step-end`
 * are the other names.
 */
const EASINGS: Record<string, [number, number, number, number]> = {
  ease: [0.25, 0.1, 0.25, 1],
  'ease-in': [0.42, 0, 1, 1],
  'ease-out': [0, 0, 0.58, 1],
  'ease-in-out': [0.42, 0, 0.58, 1],
  'ease-in-sine': [0.12, 0, 0.39, 0],
  'ease-out-sine': [0.61, 1, 0.88, 1],
  'ease-in-out-sine': [0.37, 0, 0.63, 1],
  'ease-in-cubic': [0.32, 0, 0.67, 0],
  'ease-out-cubic': [0.33, 1, 0.68, 1],
  'ease-in-out-cubic': [0.65, 0, 0.35, 1],
  'ease-in-circ': [0.55, 0, 1, 0.45],
  'ease-out-circ': [0, 0.55, 0.45, 1],
  'ease-in-out-circ': [0.85, 0, 0.15, 1],
  'ease-in-back': [0.36, 0, 0.66, -0.56],
  'ease-out-back': [0.34, 1.56, 0.64, 1],
  'ease-in-out-back': [0.68, -0.6, 0.32, 1.6],
  'cubic-bezier(0.2, 0, 0, 1)': [0.2, 0, 0, 1],
};

const EFFECT_KINDS: SceneEffectKind[] = [
  'rounded',
  'roundedWithBorder',
  'roundedWithShadow',
  'roundedWithBorderWithShadow',
  'linearGradient',
  'radialGradient',
  'cutout',
];
/** The props `animate` takes. */
const ANIMATABLE = [
  'x',
  'y',
  'w',
  'h',
  'alpha',
  'color',
  'colorTop',
  'colorBottom',
  'colorLeft',
  'colorRight',
  'colorTl',
  'colorTr',
  'colorBl',
  'colorBr',
  'scale',
  'scaleX',
  'scaleY',
  'rotation',
  'mount',
  'mountX',
  'mountY',
  'pivot',
  'pivotX',
  'pivotY',
  'translateX',
  'translateY',
  'zIndex',
];

/** How long a case waits for something an animation should do, in ms. */
const PATIENCE = 3000;

export function sceneConformance(h: ConformanceHarness): ConformanceCase[] {
  const cases: ConformanceCase[] = [];
  const add = (
    name: string,
    body: (renderer: SceneRenderer) => Promise<void> | void,
  ) =>
    cases.push({
      name,
      async run() {
        const renderer = h.create();
        try {
          await body(renderer);
        } finally {
          renderer.destroy();
        }
      },
    });
  // Children carry their index in `x` so a wrong order prints readably.
  const box = (renderer: SceneRenderer, parent: SceneNode | null, x: number) =>
    renderer.createNode({ x, y: 0, w: 10, h: 10, color: 0xffffffff, parent });

  add('a node reads back the props it was created with', (renderer) => {
    const node = renderer.createNode({
      x: 12,
      y: 34,
      w: 56,
      h: 78,
      alpha: 0.5,
      color: 0x11223344,
      zIndex: 3,
      parent: renderer.root,
    });
    equal(node.x, 12, 'x');
    equal(node.y, 34, 'y');
    equal(node.w, 56, 'w');
    equal(node.h, 78, 'h');
    equal(node.alpha, 0.5, 'alpha');
    equal(node.color, 0x11223344, 'color');
    equal(node.zIndex, 3, 'zIndex');
    equal(node.parent, renderer.root, 'parent');
  });

  add('a prop write reads back', (renderer) => {
    const node = box(renderer, renderer.root, 0);
    node.x = 40;
    node.alpha = 0.25;
    node.color = 0xff0000ff;
    equal(node.x, 40, 'x');
    equal(node.alpha, 0.25, 'alpha');
    equal(node.color, 0xff0000ff, 'color');
  });

  add('mount, pivot and scale shorthands set both axes', (renderer) => {
    const node = box(renderer, renderer.root, 0);
    node.mount = 0.5;
    equal(node.mountX, 0.5, 'mountX');
    equal(node.mountY, 0.5, 'mountY');
    node.pivot = 0.25;
    equal(node.pivotX, 0.25, 'pivotX');
    equal(node.pivotY, 0.25, 'pivotY');
    node.scale = 2;
    equal(node.scaleX, 2, 'scaleX');
    equal(node.scaleY, 2, 'scaleY');
  });

  add('children created with a parent paint in creation order', (renderer) => {
    const parent = box(renderer, renderer.root, 0);
    const a = box(renderer, parent, 1);
    const b = box(renderer, parent, 2);
    const c = box(renderer, parent, 3);
    order(h, parent, [a, b, c], 'after creation');
  });

  add('insertBefore appends, inserts and moves', (renderer) => {
    const parent = box(renderer, renderer.root, 0);
    const a = box(renderer, parent, 1);
    const b = box(renderer, parent, 2);
    const c = box(renderer, null, 3);
    parent.insertBefore(c, null);
    equal(c.parent, parent, 'appended child parent');
    order(h, parent, [a, b, c], 'append');
    const d = box(renderer, null, 4);
    parent.insertBefore(d, b);
    order(h, parent, [a, d, b, c], 'insert before a sibling');
    parent.insertBefore(c, a);
    order(h, parent, [c, a, d, b], 'move to the front');
    parent.insertBefore(c, null);
    order(h, parent, [a, d, b, c], 'move to the end');
  });

  add('insertBefore takes a child from another parent', (renderer) => {
    const first = box(renderer, renderer.root, 0);
    const second = box(renderer, renderer.root, 0);
    const a = box(renderer, first, 1);
    const b = box(renderer, second, 2);
    second.insertBefore(a, b);
    equal(a.parent, second, 'parent after the move');
    order(h, first, [], 'old parent');
    order(h, second, [a, b], 'new parent');
  });

  add('a destroyed node leaves its parent', async (renderer) => {
    const parent = box(renderer, renderer.root, 0);
    const a = box(renderer, parent, 1);
    const b = box(renderer, parent, 2);
    a.destroy();
    await h.settle();
    order(h, parent, [b], 'after destroy');
  });

  add('absX and absY add every ancestor offset', async (renderer) => {
    const parent = renderer.createNode({
      x: 100,
      y: 20,
      w: 200,
      h: 200,
      parent: renderer.root,
    });
    const child = renderer.createNode({ x: 5, y: 7, w: 10, h: 10, parent });
    await h.settle();
    equal(child.absX, 105, 'absX');
    equal(child.absY, 27, 'absY');
  });

  add(
    'translateX and translateY offset the node and its children, not x and y',
    async (renderer) => {
      const parent = renderer.createNode({
        x: 100,
        y: 20,
        w: 200,
        h: 200,
        translateY: 30,
        parent: renderer.root,
      });
      // Scaled about its top-left corner: the offset is not scaled with it.
      const child = renderer.createNode({
        x: 5,
        y: 7,
        w: 10,
        h: 10,
        scale: 2,
        pivot: 0,
        color: 0xffffffff,
        parent,
      });
      equal(child.translateX, 0, 'translateX by default');
      equal(child.translateY, 0, 'translateY by default');
      equal(parent.translateY, 30, 'translateY as created');
      child.translateX = 40;
      equal(child.translateX, 40, 'translateX as written');
      await h.settle();
      equal(parent.y, 20, 'parent y');
      equal(child.x, 5, 'child x');
      equal(child.absX, 145, 'absX');
      equal(child.absY, 57, 'absY');
      const world = child.getWorldBounds?.();
      if (world !== undefined) {
        equal(world.x, 145, 'world x');
        equal(world.y, 57, 'world y');
        equal(world.width, 20, 'world width (scaled 2)');
      }
      const run = child.animate(
        { translateX: -10, translateY: 4 },
        { duration: 1 },
      );
      run.start();
      await within(run.waitUntilStopped(), PATIENCE, 'the translate animation');
      await h.settle();
      equal(child.translateX, -10, 'translateX after the animation');
      equal(child.translateY, 4, 'translateY after the animation');
      equal(child.x, 5, 'x after the animation');
      equal(child.absX, 95, 'absX after the animation');
      equal(child.absY, 61, 'absY after the animation');
      // Visibility follows where the node is painted.
      parent.translateX = -10000;
      await h.settle();
      notShown(child, 'a child offset off screen with its parent');
      parent.translateX = 0;
      await h.settle();
      equal(child.renderState, RenderState.InViewport, 'the child back');
    },
  );

  add('renderState is one of the RenderState values', async (renderer) => {
    const node = box(renderer, renderer.root, 0);
    await h.settle();
    const values: number[] = Object.values(RenderState);
    if (values.indexOf(node.renderState) === -1)
      fail('renderState ' + node.renderState + ' is not a RenderState value');
  });

  // Visibility (contracts.ts, SceneNode.renderState). The root is 1920 x
  // 1080. A node expected out of the window is only asserted not to be
  // InViewport: whether it is InBounds depends on each backend's margin.
  const block = (
    r: SceneRenderer,
    parent: SceneNode,
    x: number,
    y: number,
    w = 100,
    h = 100,
  ) => r.createNode({ x, y, w, h, color: 0xffffffff, parent });

  add('a clip window bounds the renderState of the children', async (r) => {
    const clip = r.createNode({
      x: 100,
      y: 100,
      w: 400,
      h: 300,
      clipping: true,
      parent: r.root,
    });
    const inside = block(r, clip, 20, 20);
    const edge = block(r, clip, 250, 20);
    // On screen, past the clip's right edge.
    const past = block(r, clip, 1000, 20);
    await h.settle();
    equal(clip.renderState, RenderState.InViewport, 'the clipping node');
    equal(inside.renderState, RenderState.InViewport, 'a child inside');
    equal(edge.renderState, RenderState.InViewport, 'a child inside, right');
    notShown(past, 'a child on screen past the clip');
    clip.w = 150;
    await h.settle();
    notShown(edge, 'a child past the edge of the clip made narrower');
    equal(inside.renderState, RenderState.InViewport, 'a child still inside');
    clip.clipping = false;
    await h.settle();
    equal(past.renderState, RenderState.InViewport, 'once the parent stops');
    clip.clipping = true;
    clip.x = -10000;
    await h.settle();
    notShown(clip, 'the clipping node moved off screen');
    notShown(inside, 'a child of the clipping node moved off screen');
  });

  add('clip margins widen the clip window', async (r) => {
    // [top, right, bottom, left]: 150 more on the left, nothing elsewhere.
    const clip = r.createNode({
      x: 400,
      y: 300,
      w: 200,
      h: 200,
      clipping: [0, 0, 0, 150],
      parent: r.root,
    });
    // x 300 to 350: left of the box, inside the margin.
    const bleed = block(r, clip, -100, 50, 50, 50);
    // x 0 to 50: on screen, left of the margin.
    const left = block(r, clip, -400, 50, 50, 50);
    // x 650 to 700: right of the box, which has no margin there.
    const right = block(r, clip, 250, 50, 50, 50);
    await h.settle();
    equal(bleed.renderState, RenderState.InViewport, 'a child in the margin');
    notShown(left, 'a child past the margin');
    notShown(right, 'a child past the side without a margin');
  });

  add('nested clip windows intersect', async (r) => {
    const outer = r.createNode({
      x: 100,
      y: 100,
      w: 500,
      h: 400,
      clipping: true,
      parent: r.root,
    });
    // x 400 to 1000, clipped by the outer window to 400 to 600.
    const inner = r.createNode({
      x: 300,
      y: 0,
      w: 600,
      h: 400,
      clipping: true,
      parent: outer,
    });
    const shown = block(r, inner, 20, 20, 50, 50);
    // x 800 to 850: inside the inner box, outside the outer one.
    const hidden = block(r, inner, 400, 20, 50, 50);
    await h.settle();
    equal(inner.renderState, RenderState.InViewport, 'the inner clip');
    equal(shown.renderState, RenderState.InViewport, 'a child in both');
    notShown(hidden, 'a child in the inner window only');
  });

  add('nothing is in the viewport through an empty clip window', async (r) => {
    // Its window, x -3000 to -1000, has left the viewport.
    const gone = r.createNode({
      x: -3000,
      y: 100,
      w: 2000,
      h: 300,
      clipping: true,
      parent: r.root,
    });
    // x -1500 to 500: its box crosses the viewport's left edge.
    const across = block(r, gone, 1500, 20, 2000, 100);
    // Nested windows that do not meet: an empty intersection.
    const outer = r.createNode({
      x: 400,
      y: 400,
      w: 400,
      h: 300,
      clipping: true,
      parent: r.root,
    });
    const inner = r.createNode({
      x: 3000,
      y: 0,
      w: 400,
      h: 300,
      clipping: true,
      parent: outer,
    });
    // Back at the screen's origin, where the box of the inner window is not.
    const origin = block(r, inner, -3400, -400, 100, 100);
    await h.settle();
    await h.settle();
    notShown(across, 'a child of a window that left the viewport');
    notShown(origin, 'a child of an empty nested window, at the origin');
  });

  add('clip margins past the bounds margin keep their children', async (r) => {
    // Its box, x -900 to -700, is out of bounds; its right margin reaches
    // x 400, into the viewport.
    const clip = r.createNode({
      x: -900,
      y: 300,
      w: 200,
      h: 200,
      clipping: [0, 1100, 0, 0],
      parent: r.root,
    });
    // x 100 to 200: in the margin and in the viewport.
    const bleed = block(r, clip, 1000, 50);
    await h.settle();
    await h.settle();
    notShown(clip, 'the clipping node');
    equal(bleed.renderState, RenderState.InViewport, 'a child in the margin');
    // The window leaves with the node; the child goes with it.
    clip.x = -20000;
    await h.settle();
    await h.settle();
    notShown(bleed, 'the child once the window has left');
    clip.x = -900;
    await h.settle();
    await h.settle();
    equal(bleed.renderState, RenderState.InViewport, 'the child back');
  });

  add(
    'a child is classified by its own box when its non-clipping parent is out',
    async (r) => {
      // A scroller's content moved far past the window: the parent's own
      // box is off screen, its child is painted back on screen.
      const parent = r.createNode({
        x: -10000,
        y: 100,
        w: 300,
        h: 300,
        parent: r.root,
      });
      const child = block(r, parent, 10100, 0);
      await h.settle();
      notShown(parent, 'the parent');
      equal(child.renderState, RenderState.InViewport, 'its child on screen');
      parent.x = -20000;
      await h.settle();
      notShown(child, 'the child moved off screen with its parent');
      parent.x = -10050;
      await h.settle();
      equal(child.renderState, RenderState.InViewport, 'the child back');
    },
  );

  add(
    'a node of zero size out of the window has its parent state',
    async (r) => {
      const parent = block(r, r.root, 100, 100, 200, 200);
      // Far past the window, whichever way the parent moves.
      const anchor = r.createNode({ x: 20000, y: 0, w: 0, h: 0, parent });
      await h.settle();
      equal(parent.renderState, RenderState.InViewport, 'the parent');
      equal(anchor.renderState, RenderState.InViewport, 'the zero-size child');
      parent.x = -50000;
      await h.settle();
      notShown(parent, 'the parent moved off screen');
      equal(
        anchor.renderState,
        parent.renderState,
        "the zero-size child of the parent off screen: its parent's state",
      );
    },
  );

  add('inViewport and outOfViewport fire once per change', async (r) => {
    const node = block(r, r.root, 100, 100);
    const seen: string[] = [];
    // Attached at creation, as the platform does: the first classification
    // is a change from Init.
    type Change = { previous: RenderStateValue; current: RenderStateValue };
    node.on('inViewport', (_target, data: Change) => {
      equal(data.current, RenderState.InViewport, 'inViewport current');
      seen.push('in from ' + String(data.previous));
    });
    node.on('outOfViewport', (_target, data: Change) => {
      equal(data.previous, RenderState.InViewport, 'outOfViewport previous');
      if (data.current === RenderState.InViewport)
        fail('outOfViewport current is InViewport');
      seen.push('out');
    });
    await h.settle();
    await h.settle();
    equal(seen.join(', '), 'in from ' + RenderState.Init, 'after creation');
    node.x = 50000;
    await h.settle();
    await h.settle();
    equal(seen.join(', '), 'in from 0, out', 'after a move off screen');
    node.x = 600;
    await h.settle();
    node.x = 700;
    await h.settle();
    await h.settle();
    equal(
      seen.join(', '),
      'in from 0, out, in from ' + String(RenderState.OutOfBounds),
      'after a move back and one inside the viewport',
    );
  });

  add('animate returns a controller that runs to its target', async (r) => {
    const node = box(r, r.root, 0);
    const controller = node.animate({ x: 50 }, { duration: 1 });
    for (const method of [
      'start',
      'stop',
      'pause',
      'restore',
      'waitUntilStopped',
    ] as const)
      if (typeof controller[method] !== 'function')
        fail('animation controller has no ' + method + '()');
    controller.start();
    await controller.waitUntilStopped();
    equal(node.x, 50, 'x after the animation');
    equal(controller.state, 'stopped', 'state after the animation');
  });

  add('animateProp starts at once and lands on its target', async (r) => {
    const node = box(r, r.root, 0);
    const controller = node.animateProp('alpha', 0.5, { duration: 1 });
    if (controller.state === 'stopped' && node.alpha !== 0.5)
      fail('animateProp returned a controller that was not started');
    await controller.waitUntilStopped();
    equal(node.alpha, 0.5, 'alpha after animateProp');
  });

  /** Frames until `done()` holds; fails when it never does. */
  const until = async (done: () => boolean, what: string) => {
    const started = Date.now();
    while (!done()) {
      if (Date.now() - started > PATIENCE)
        fail(`${what} did not happen in ${PATIENCE} ms`);
      await h.settle();
    }
  };
  /**
   * A linear easing that counts how often progress went back: once per lap
   * of a loop, a repeat or a reverse. A frame that takes a whole lap in one
   * step hides it, so the count is never too high and may be too low.
   */
  const lapCounter = () => {
    let last = 0;
    const counter = {
      laps: 0,
      easing(progress: number) {
        if (progress < last) counter.laps++;
        last = progress;
        return progress;
      },
    };
    return counter;
  };

  // No case below reads a wall clock, and none fails because frames came
  // late. Where a case needs to know how far an animation should be, a
  // linear animation started in the same turn tells it: the two step
  // together, whatever the frames do, and a backend's animation clock may
  // run ahead of the wall clock (one that steps in whole display frames
  // does). Where a case needs an animation in mid-flight, the animation is
  // far longer than any wait.

  /** The duration of an animation that a case catches in mid-flight, in ms. */
  const LONG = 20000;
  /** How far short of a wait, in ms, a frame still counts as inside it. */
  const MARGIN = 40;

  /**
   * Runs `check(elapsed)` on each sampled frame of a linear animation of
   * `duration` ms, with the ms it has run. `make` returns the animations
   * under test, not started: they are started with the linear one, one
   * call after the other, so a backend that reads a clock at `start()`
   * starts them together too. When no frame fell inside the run, the whole
   * of it is run again, three times at most.
   */
  const alongside = async (
    r: SceneRenderer,
    duration: number,
    make: () => SceneAnimationController[],
    check: (elapsed: number) => void,
  ) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const linear = box(r, r.root, 0);
      const reference = linear.animate(
        { x: 1000 },
        { duration, easing: 'linear' },
      );
      const made = make();
      reference.start();
      for (const controller of made) controller.start();
      let samples = 0;
      await until(() => {
        const progress = linear.x / 1000;
        if (progress > 0 && progress < 1) {
          samples++;
          check(progress * duration);
        }
        return reference.state === 'stopped';
      }, 'a linear animation ending');
      if (samples > 0) return;
      for (const controller of made) controller.stop();
    }
    fail(`no frame fell inside a ${duration} ms animation, three times over`);
  };

  add('animate moves nothing until start()', async (r) => {
    const waiting = box(r, r.root, 0);
    const idle = waiting.animate({ x: 50 }, { duration: 1 });
    equal(idle.state, 'stopped', 'state before start()');
    const other = box(r, r.root, 0);
    await within(
      other.animate({ x: 50 }, { duration: 1 }).start().waitUntilStopped(),
      PATIENCE,
      'another animation ending',
    );
    await h.settle();
    equal(waiting.x, 0, 'x of a node whose animation was never started');
    await within(idle.start().waitUntilStopped(), PATIENCE, 'its own end');
    equal(waiting.x, 50, 'x after it was started');
  });

  add('a run takes its props at start(), not before', async (r) => {
    const node = box(r, r.root, 0);
    const moving = node.animate({ x: 1000 }, { duration: LONG }).start();
    await until(() => node.x > 0, 'x leaving 0');
    // Made, never started: the run that moves x goes on.
    const idle = node.animate({ x: -100 }, { duration: 100 });
    const x = node.x;
    await until(() => node.x > x, `x going on from ${x}`);
    equal(moving.state, 'running', 'state of the run x was not taken from');
    // Started, it takes x.
    await within(idle.start().waitUntilStopped(), PATIENCE, 'its own end');
    equal(moving.state, 'stopped', 'state of the run x was taken from');
    equal(node.x, -100, 'x after the run that took it');
  });

  add('a named easing follows its CSS curve', async (r) => {
    const names = Object.keys(EASINGS);
    let eased: SceneNode[] = [];
    let stepStart!: SceneNode;
    let stepEnd!: SceneNode;
    let controllers: SceneAnimationController[] = [];
    await alongside(
      r,
      600,
      () => {
        eased = names.map(() => box(r, r.root, 0));
        stepStart = box(r, r.root, 0);
        stepEnd = box(r, r.root, 0);
        const run = (node: SceneNode, easing: string) =>
          node.animate({ x: 1000 }, { duration: 600, easing });
        controllers = eased.map((node, i) => run(node, names[i]!));
        controllers.push(
          run(stepStart, 'step-start'),
          run(stepEnd, 'step-end'),
        );
        return controllers;
      },
      (elapsed) => {
        const progress = elapsed / 600;
        const at = ' at progress ' + progress.toFixed(3);
        for (let i = 0; i < names.length; i++) {
          const [x1, y1, x2, y2] = EASINGS[names[i]!]!;
          near(
            eased[i]!.x,
            1000 * cubicBezier(x1, y1, x2, y2, progress),
            10,
            names[i] + at,
          );
        }
        equal(stepStart.x, 1000, 'step-start' + at);
        equal(stepEnd.x, 0, 'step-end' + at);
      },
    );
    for (const controller of controllers)
      await within(controller.waitUntilStopped(), PATIENCE, 'an eased end');
    for (const node of [...eased, stepStart, stepEnd])
      equal(node.x, 1000, 'x at the end of an eased animation');
  });

  add('an easing function maps progress to eased progress', async (r) => {
    let eased!: SceneNode;
    let controller!: SceneAnimationController;
    let outside = NaN;
    const square = (progress: number) => {
      if (!(progress >= 0 && progress <= 1)) outside = progress;
      return progress * progress;
    };
    await alongside(
      r,
      400,
      () => {
        eased = box(r, r.root, 0);
        controller = eased.animate(
          { x: 1000 },
          { duration: 400, easing: square },
        );
        return [controller];
      },
      (elapsed) => {
        const progress = elapsed / 400;
        near(eased.x, 1000 * progress * progress, 10, 'x at ' + progress);
      },
    );
    await within(controller.waitUntilStopped(), PATIENCE, 'the eased end');
    equal(eased.x, 1000, 'x at the end');
    if (outside === outside)
      fail('the easing function was called with progress ' + outside);
  });

  add('a colour animates channel by channel', async (r) => {
    let node!: SceneNode;
    let controller!: SceneAnimationController;
    await alongside(
      r,
      400,
      () => {
        node = box(r, r.root, 0);
        node.color = 0xff0000ff;
        controller = node.animate(
          { color: 0x0000ffff },
          { duration: 400, easing: 'linear' },
        );
        return [controller];
      },
      (elapsed) => {
        const progress = elapsed / 400;
        const color = node.color;
        const at = ' at progress ' + progress.toFixed(3);
        near(color >>> 24, 255 * (1 - progress), 6, 'red' + at);
        equal((color >>> 16) & 0xff, 0, 'green' + at);
        near((color >>> 8) & 0xff, 255 * progress, 6, 'blue' + at);
        equal(color & 0xff, 0xff, 'alpha' + at);
      },
    );
    await within(controller.waitUntilStopped(), PATIENCE, 'the colour end');
    equal(node.color, 0x0000ffff, 'color at the end');
  });

  for (const same of [true, false])
    add(
      'animateProp on a moving prop goes on from where it is, ' +
        (same ? 'with the same settings object' : 'with new settings'),
      async (r) => {
        const node = box(r, r.root, 0);
        const settings = { duration: 400, easing: 'linear' };
        const first = node.animateProp('x', 1000, settings);
        await until(() => node.x > 100, 'x passing 100');
        const at = node.x;
        const second = node.animateProp(
          'x',
          0,
          same ? settings : { duration: 400, easing: 'linear' },
        );
        equal(node.x, at, 'x right after the second animateProp');
        if (second !== first && first.state !== 'stopped')
          fail('the replaced controller is ' + first.state + ', not stopped');
        // The way back starts at the speed x had, away from 0: x turns
        // round, and never passes its new target.
        await until(() => {
          if (node.x < 0) fail(`x passed its new target 0: ${node.x}`);
          return second.state === 'stopped';
        }, 'the second end');
        equal(node.x, 0, 'x at the end');
        await h.settle();
        equal(node.x, 0, 'x a frame after the end');
      },
    );

  add('waitUntilStopped waits for each run of a reused prop', async (r) => {
    const node = box(r, r.root, 0);
    const settings = { duration: 100, easing: 'linear' };
    await within(
      node.animateProp('x', 100, settings).waitUntilStopped(),
      PATIENCE,
      'the first run ending',
    );
    equal(node.x, 100, 'x after the first run');
    const second = node.animateProp('x', 200, settings);
    let stopped = false;
    const wait = second.waitUntilStopped().then(() => {
      stopped = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    if (stopped && node.x !== 200)
      fail('waitUntilStopped resolved while x was still ' + node.x);
    await within(wait, PATIENCE, 'the second run ending');
    equal(node.x, 200, 'x after the second run');
  });

  add('pause holds the value and start resumes from it', async (r) => {
    const node = box(r, r.root, 0);
    const controller = node
      .animate({ x: 1000 }, { duration: LONG, easing: 'linear' })
      .start();
    let stopped = false;
    void controller.waitUntilStopped().then(() => {
      stopped = true;
    });
    await until(() => node.x > 0, 'x leaving 0');
    equal(controller.state, 'running', 'state while x moves');
    controller.pause();
    equal(controller.state, 'paused', 'state after pause()');
    const held = node.x;
    await sleep(100);
    await h.settle();
    equal(node.x, held, 'x while paused');
    if (stopped) fail('waitUntilStopped resolved while paused');
    controller.start();
    await until(() => {
      if (node.x < held) fail(`x resumed from ${node.x}, behind ${held}`);
      return node.x > held;
    }, 'x moving on after the resume');
    equal(controller.state, 'running', 'state after the resume');
    controller.stop();

    // Paused before its first frame, a run still plays in full.
    const short = node.animate({ x: 50 }, { duration: 100 }).start();
    short.pause();
    const at = node.x;
    await h.settle();
    equal(node.x, at, 'x of a run paused before its first frame');
    await within(
      short.start().waitUntilStopped(),
      PATIENCE,
      'the end of a run resumed',
    );
    equal(node.x, 50, 'x at the end of the resumed run');
  });

  add('stop leaves the props where they are', async (r) => {
    const node = box(r, r.root, 0);
    const controller = node
      .animate({ x: 1000 }, { duration: LONG, easing: 'linear' })
      .start();
    const wait = controller.waitUntilStopped();
    await until(() => node.x > 0, 'x leaving 0');
    controller.stop();
    const at = node.x;
    equal(controller.state, 'stopped', 'state after stop()');
    await within(wait, PATIENCE, 'waitUntilStopped resolving after stop()');
    await h.settle();
    equal(node.x, at, 'x a frame after stop()');
    if (!(at > 0 && at < 1000)) fail('stop() moved x to ' + at);
  });

  add('restore puts the props back and stops', async (r) => {
    const node = box(r, r.root, 20);
    const controller = node
      .animate({ x: 1000, alpha: 0.2 }, { duration: LONG, easing: 'linear' })
      .start();
    const wait = controller.waitUntilStopped();
    await until(() => node.x > 20, 'x leaving 20');
    controller.restore();
    equal(node.x, 20, 'x after restore()');
    equal(node.alpha, 1, 'alpha after restore()');
    equal(controller.state, 'stopped', 'state after restore()');
    await within(wait, PATIENCE, 'waitUntilStopped resolving after restore()');
    await h.settle();
    equal(node.x, 20, 'x a frame after restore()');

    const ended = node.animate({ x: 500 }, { duration: 1 }).start();
    await within(ended.waitUntilStopped(), PATIENCE, 'a second run ending');
    equal(node.x, 500, 'x after the second run');
    ended.restore();
    equal(node.x, 20, 'x after restore() on a run that had ended');
  });

  add('a looping animation runs until it is stopped', async (r) => {
    const node = box(r, r.root, 0);
    const counter = lapCounter();
    const controller = node
      .animate({ x: 100 }, { duration: 60, loop: true, easing: counter.easing })
      .start();
    let stopped = false;
    void controller.waitUntilStopped().then(() => {
      stopped = true;
    });
    await until(() => counter.laps >= 2 || stopped, 'a third lap starting');
    if (stopped) fail('a looping animation stopped by itself');
    controller.stop();
    equal(controller.state, 'stopped', 'state after stop()');
    await within(controller.waitUntilStopped(), PATIENCE, 'the loop stopping');
  });

  add('repeat is the number of plays', async (r) => {
    let node!: SceneNode;
    let controller!: SceneAnimationController;
    let counter = lapCounter();
    // Three plays of 100 ms: not over before 300 ms, and started over twice
    // at most.
    await alongside(
      r,
      400,
      () => {
        counter = lapCounter();
        node = box(r, r.root, 0);
        controller = node.animate(
          { x: 100 },
          { duration: 100, repeat: 3, easing: counter.easing },
        );
        return [controller];
      },
      (elapsed) => {
        if (elapsed < 300 - MARGIN && controller.state === 'stopped')
          fail(`three 100 ms plays were over after ${elapsed.toFixed(0)} ms`);
      },
    );
    await within(controller.waitUntilStopped(), PATIENCE, 'the third play');
    if (counter.laps > 2)
      fail(`repeat: 3 started over ${counter.laps} times, not twice`);
    equal(node.x, 100, 'x at the end');
  });

  add('stopMethod reverse plays back to the start, then stops', async (r) => {
    const node = box(r, r.root, 20);
    const counter = lapCounter();
    // Read in the easing call, which every step makes: the way back reads
    // the x the way out ended on.
    let furthest = 20;
    const easing = (progress: number) => {
      if (node.x > furthest) furthest = node.x;
      return counter.easing(progress);
    };
    const controller = node
      .animate({ x: 100 }, { duration: 120, stopMethod: 'reverse', easing })
      .start();
    await within(controller.waitUntilStopped(), PATIENCE, 'the way back');
    equal(furthest, 100, 'the furthest x on the way');
    equal(node.x, 20, 'x at the end');
    if (counter.laps > 1)
      fail(`the animation turned round ${counter.laps} times, not once`);
  });

  add('delay holds the animation at its start', async (r) => {
    let node!: SceneNode;
    let controller!: SceneAnimationController;
    await alongside(
      r,
      400,
      () => {
        node = box(r, r.root, 20);
        controller = node.animate({ x: 100 }, { duration: 100, delay: 300 });
        return [controller];
      },
      (elapsed) => {
        if (elapsed >= 300 - MARGIN) return;
        equal(node.x, 20, `x ${elapsed.toFixed(0)} ms into a 300 ms delay`);
        if (controller.state === 'stopped')
          fail(`stopped ${elapsed.toFixed(0)} ms into a 300 ms delay`);
      },
    );
    await within(controller.waitUntilStopped(), PATIENCE, 'the delayed end');
    equal(node.x, 100, 'x at the end');
  });

  // pause() measures what is left of the delay on real time: a clock that
  // stood still while the scene slept through the delay would leave all of
  // it to wait again.
  add('a run paused inside its delay waits only the rest of it', async (r) => {
    const node = box(r, r.root, 20);
    const controller = node
      .animate({ x: 100 }, { duration: 50, delay: 1000 })
      .start();
    await sleep(800);
    controller.pause();
    const t0 = Date.now();
    controller.start();
    await within(controller.waitUntilStopped(), PATIENCE, 'the end');
    const took = Date.now() - t0;
    equal(node.x, 100, 'x at the end');
    if (took < 200 - MARGIN || took > 200 + 50 + 300)
      fail(`the run ended ${took} ms after start(), 200 ms of delay were left`);
  });

  add('repeatDelay holds the next play back', async (r) => {
    let node!: SceneNode;
    let controller!: SceneAnimationController;
    let counter = lapCounter();
    await alongside(
      r,
      400,
      () => {
        counter = lapCounter();
        node = box(r, r.root, 0);
        controller = node.animate(
          { x: 100 },
          {
            duration: 50,
            repeat: 2,
            repeatDelay: 300,
            easing: counter.easing,
          },
        );
        return [controller];
      },
      (elapsed) => {
        if (elapsed >= 50 + 300 - MARGIN) return;
        const at = `${elapsed.toFixed(0)} ms into a 50 ms play and a 300 ms wait`;
        equal(counter.laps, 0, 'plays begun after the first, ' + at);
        if (controller.state === 'stopped') fail('stopped ' + at);
        // Between the plays the prop rests where the first one ended.
        if (elapsed > 50 + MARGIN) equal(node.x, 100, 'x ' + at);
      },
    );
    await within(controller.waitUntilStopped(), PATIENCE, 'the second play');
    equal(node.x, 100, 'x at the end');
  });

  add('delay comes before every lap and before the way back', async (r) => {
    let looping!: SceneNode;
    let turning!: SceneNode;
    let loop!: SceneAnimationController;
    let turn!: SceneAnimationController;
    let held: number | undefined;
    // Each plays 50 ms after a 300 ms delay, then waits 300 ms again: the
    // loop before its second lap, the other before it comes back.
    await alongside(
      r,
      650,
      () => {
        held = undefined;
        looping = box(r, r.root, 0);
        turning = box(r, r.root, 20);
        loop = looping.animate(
          { x: 100 },
          { duration: 50, delay: 300, loop: true },
        );
        turn = turning.animate(
          { x: 100 },
          { duration: 50, delay: 300, stopMethod: 'reverse' },
        );
        return [loop, turn];
      },
      (elapsed) => {
        if (elapsed < 350 + MARGIN || elapsed > 650 - MARGIN) return;
        const at = `${elapsed.toFixed(0)} ms in, during the second delay`;
        if (held === undefined) held = looping.x;
        equal(looping.x, held, 'x of the loop ' + at);
        equal(turning.x, 100, 'x before the way back, ' + at);
      },
    );
    loop.stop();
    await within(turn.waitUntilStopped(), PATIENCE, 'the way back');
    equal(turning.x, 20, 'x after the way back');
  });

  add('start() on a run that is over plays it again', async (r) => {
    const node = box(r, r.root, 0);
    const controller = node
      .animate({ x: 1000 }, { duration: LONG, easing: 'linear' })
      .start();
    await until(() => node.x > 0, 'x leaving 0');
    controller.stop();
    // Moved away while stopped: the second run begins where the first did.
    node.x = 500;
    controller.start();
    if (controller.state === 'stopped')
      fail('start() left a stopped controller stopped');
    await until(() => node.x !== 500, 'x moving again');
    if (!(node.x < 100)) fail(`the second run began at ${node.x}, not at 0`);
    controller.stop();

    // One that ran to its end, too.
    const short = node.animate({ y: 50 }, { duration: 1 }).start();
    await within(short.waitUntilStopped(), PATIENCE, 'the first end');
    equal(node.y, 50, 'y after the first run');
    short.start();
    if (short.state === 'stopped')
      fail('start() left a finished controller stopped');
    await within(short.waitUntilStopped(), PATIENCE, 'the second end');
    equal(node.y, 50, 'y after the second run');
  });

  add('a spring follows its equation and lands on the target', async (r) => {
    // `{}` is SwiftUI's `.smooth`: Spring(duration: 0.5, bounce: 0).
    const standard = apple(500, 0);
    const springs = [
      // `{}` is the default spring; `duration` and `easing` are not used.
      {
        from: 0,
        to: 1000,
        velocity: 0,
        is: standard,
        settings: { duration: 1, easing: 'step-start', spring: {} },
      },
      // The Apple forms: duration and bounce (over and under 0), and
      // response and dampingFraction, each the spring of its physics.
      ...[
        { spring: { duration: 500, bounce: 0.3 }, is: apple(500, 0.3) },
        { spring: { duration: 300, bounce: -0.5 }, is: apple(300, -0.5) },
        {
          spring: { response: 400, dampingFraction: 0.6 },
          is: apple(400, 0.4),
        },
      ].map(({ spring, is }) => ({
        from: 0,
        to: 1000,
        velocity: 0,
        is,
        settings: { spring },
      })),
      // One that bounces, one that creeps, one thrown at its target, and
      // one thrown from its target, which comes back.
      ...[
        {
          from: 0,
          to: 1000,
          stiffness: 400,
          damping: 20,
          mass: 1,
          velocity: 0,
        },
        {
          from: 0,
          to: 1000,
          stiffness: 800,
          damping: 120,
          mass: 2,
          velocity: 0,
        },
        { from: 0, to: 1000, ...standard, velocity: 3000 },
        { from: 400, to: 400, ...standard, velocity: 2000 },
      ].map(({ from, to, ...spring }) => ({
        from,
        to,
        velocity: spring.velocity,
        is: spring,
        settings: { spring },
      })),
    ];
    let nodes: SceneNode[] = [];
    let controllers: SceneAnimationController[] = [];
    let delayed!: SceneNode;
    await alongside(
      r,
      500,
      () => {
        nodes = springs.map((spring) => box(r, r.root, spring.from));
        controllers = springs.map((spring, i) =>
          nodes[i]!.animate({ x: spring.to }, spring.settings),
        );
        delayed = box(r, r.root, 20);
        return [
          ...controllers,
          delayed.animate({ x: 100 }, { spring: {}, delay: 300 }),
        ];
      },
      (elapsed) => {
        if (elapsed < 300 - MARGIN)
          equal(
            delayed.x,
            20,
            `x of a spring ${elapsed.toFixed(0)} ms into a 300 ms delay`,
          );
        for (let i = 0; i < springs.length; i++) {
          const { is, from, to, velocity } = springs[i]!;
          const [position, speed] = springAt(is, from, to, velocity, elapsed);
          const what = `spring ${i} (stiffness ${is.stiffness}, damping ${is.damping}, mass ${is.mass}, velocity ${velocity}) after ${elapsed.toFixed(0)} ms`;
          near(nodes[i]!.x, position, 10, 'x of ' + what);
          near(controllers[i]!.velocity, speed, 60, 'velocity of ' + what);
        }
      },
    );
    for (let i = 0; i < springs.length; i++) {
      await within(
        controllers[i]!.waitUntilStopped(),
        PATIENCE,
        'a spring resting',
      );
      equal(nodes[i]!.x, springs[i]!.to, `x of spring ${i} at rest`);
    }
  });

  add('progress and velocity follow the run', async (r) => {
    const node = box(r, r.root, 0);
    // 1000 units in LONG ms, and back.
    const speed = (1000 / LONG) * 1000;
    for (const to of [1000, 0]) {
      const controller = node.animate(
        { x: to },
        { duration: LONG, easing: 'linear' },
      );
      equal(controller.progress, 0, 'progress before start()');
      equal(controller.velocity, 0, 'velocity before start()');
      controller.start();
      const from = node.x;
      await until(() => node.x !== from, 'x moving');
      // Two more frames: the speed is read from one frame to the next.
      await h.settle();
      near(
        controller.progress,
        Math.abs(node.x - from) / 1000,
        0.0001,
        'progress while x moves',
      );
      near(
        controller.velocity,
        to > from ? speed : -speed,
        speed / 50,
        'velocity of a linear run to ' + to,
      );
      controller.pause();
      equal(controller.velocity, 0, 'velocity while paused');
      controller.stop();
      equal(controller.velocity, 0, 'velocity after stop()');
      equal(controller.progress, 0, 'progress after stop()');
      node.x = to;
    }
  });

  for (const same of [true, false])
    add(
      'a spring that replaces a moving animation goes on at its speed, ' +
        (same ? 'with the same settings object' : 'with new settings'),
      async (r) => {
        // A slow spring: seven seconds to rest, so it is caught on its way.
        const slow = () => ({ spring: { stiffness: 10, damping: 10 } });
        const settings = slow();
        const node = box(r, r.root, 0);
        const first = node.animateProp('x', 1000, settings);
        await until(() => node.x > 100, 'x passing 100');
        const before = first.velocity;
        if (!(before > 0)) fail('a spring on its way has velocity ' + before);
        const second = node.animateProp('x', 0, same ? settings : slow());
        near(
          second.velocity,
          before,
          before / 50,
          'velocity right after the second animateProp',
        );
        second.stop();

        // An eased run hands its speed to a spring too.
        const linear = node.animateProp('y', 1000, {
          duration: LONG,
          easing: 'linear',
        });
        await until(() => node.y > 0, 'y moving');
        await h.settle();
        const eased = linear.velocity;
        near(eased, (1000 / LONG) * 1000, 1, 'velocity of the linear run');
        const spring = node.animateProp('y', 0, slow());
        near(spring.velocity, eased, 1, 'velocity of the spring replacing it');
        spring.stop();

        // At rest, a spring starts at the `velocity` of its settings.
        const thrown = node.animateProp('alpha', 0.5, {
          spring: { velocity: 3 },
        });
        equal(thrown.velocity, 3, 'velocity of a spring started at rest');
        thrown.stop();
      },
    );

  add(
    'a prop has one run: animateProp takes it from animate(), which keeps its other props',
    async (r) => {
      const node = box(r, r.root, 0);
      const first = node
        .animate({ x: 1000, y: 1000 }, { duration: LONG, easing: 'linear' })
        .start();
      await until(() => node.x > 0, 'x leaving 0');
      const second = node.animateProp('x', -100, {
        duration: 100,
        easing: 'linear',
      });
      await within(second.waitUntilStopped(), PATIENCE, 'the animateProp end');
      const y = node.y;
      // A frame or more later (a backend whose clock is a timer may take none
      // in one settle): y goes on, x stays where its own run left it.
      await until(() => node.y > y, `y going on from ${y} once x was taken`);
      equal(
        node.x,
        -100,
        'x after animateProp ended, the animate() run going on',
      );
      equal(first.state, 'running', 'state of the run x was taken from');
      first.stop();
    },
  );

  add(
    'a prop has one run: animate() takes it from animateProp, which then stops',
    async (r) => {
      const node = box(r, r.root, 0);
      const first = node.animateProp('x', 1000, {
        duration: LONG,
        easing: 'linear',
      });
      await until(() => node.x > 0, 'x leaving 0');
      let stopped = false;
      void first.waitUntilStopped().then(() => {
        stopped = true;
      });
      const second = node
        .animate({ x: -100, y: 50 }, { duration: 100, easing: 'linear' })
        .start();
      equal(first.state, 'stopped', 'state of a run whose only prop was taken');
      await Promise.resolve();
      if (!stopped) fail('waitUntilStopped of a run whose only prop was taken');
      await within(second.waitUntilStopped(), PATIENCE, 'the animate() end');
      await h.settle();
      equal(node.x, -100, 'x after animate() ended');
      equal(node.y, 50, 'y after animate() ended');
    },
  );

  /**
   * Starts `make()`'s run and, in the same turn, a linear one of 1000 units
   * in 1000 ms on another node; resolves, a frame or more later, with the
   * ms the linear one has run, which the other has run too.
   */
  const raced = async (r: SceneRenderer, make: () => void) => {
    const clock = box(r, r.root, 0);
    const reference = clock.animate(
      { x: 1000 },
      { duration: 1000, easing: 'linear' },
    );
    make();
    reference.start();
    await until(() => clock.x > 0, 'a frame of the linear run');
    reference.stop();
    return clock.x;
  };

  for (const same of [true, false])
    add(
      'an eased run that takes a moving prop over starts at its speed, ' +
        (same ? 'with the same settings object' : 'with new settings'),
      async (r) => {
        const node = box(r, r.root, 0);
        // An ease-in-out leg restarted from where x is would start at
        // speed 0.
        const settings = { duration: 2000, easing: 'ease-in-out' };
        const first = node.animateProp('x', 2000, settings);
        await until(() => node.x > 200, 'x passing 200');
        const before = first.velocity;
        if (!(before > 100))
          fail('an eased run on its way has velocity ' + before);
        const at = node.x;
        let second!: SceneAnimationController;
        const elapsed = await raced(r, () => {
          second = node.animateProp(
            'x',
            at + 4000,
            same ? settings : { duration: 2000, easing: 'ease-in-out' },
          );
          near(
            second.velocity,
            before,
            before / 50,
            'velocity right after the second animateProp',
          );
        });
        // The first frames move x on at about that speed.
        const moved = node.x - at;
        if (!(moved >= (0.5 * before * elapsed) / 1000))
          fail(
            `x moved ${moved.toFixed(2)} in ${elapsed.toFixed(0)} ms, at ${before.toFixed(0)} per second before`,
          );
        second.stop();
      },
    );

  add(
    'a run that takes two moving props over carries the speed of each',
    async (r) => {
      const node = box(r, r.root, 0);
      // x moves on at 1000 units per second, y back at 500.
      const first = node
        .animate({ x: 2000, y: -1000 }, { duration: 2000, easing: 'linear' })
        .start();
      await until(() => node.x > 100, 'x passing 100');
      const x = node.x;
      const y = node.y;
      let second!: SceneAnimationController;
      // Both targets are ahead: x goes on, y turns round.
      const elapsed = await raced(r, () => {
        second = node
          .animate(
            { x: x + 2000, y: y + 2000 },
            { duration: 4000, easing: 'ease-in-out' },
          )
          .start();
      });
      equal(
        first.state,
        'stopped',
        'state of a run both props were taken from',
      );
      const dx = node.x - x;
      const dy = node.y - y;
      if (!(dx >= 0.5 * elapsed))
        fail(
          `x moved ${dx.toFixed(2)} in ${elapsed.toFixed(0)} ms, at 1000 per second before`,
        );
      if (!(-dy >= 0.25 * elapsed))
        fail(
          `y moved ${dy.toFixed(2)} in ${elapsed.toFixed(0)} ms, at -500 per second before`,
        );
      second.stop();
    },
  );

  // ease-out-cubic absorbs no more than its start speed; linear and
  // ease-in-cubic absorb more, and a leg carrying more than that turned back
  // short of its target and came again.
  for (const easing of ['ease-out-cubic', 'linear', 'ease-in-cubic'])
    add(
      'a run that takes over a prop faster than it can absorb never passes its target nor turns back, ' +
        easing,
      async (r) => {
        const node = box(r, r.root, 0);
        node.animateProp('x', 100000, { duration: 10000, easing: 'linear' });
        await until(() => node.x > 200, 'x passing 200');
        // 10000 units per second toward a target 50 units on.
        const target = node.x + 50;
        let previous = node.x;
        const second = node.animateProp('x', target, {
          duration: 400,
          easing,
        });
        await until(() => {
          if (node.x > target + 0.05)
            fail(`x passed its target ${target}: ${node.x}`);
          if (node.x < previous - 0.05)
            fail(`x went back from ${previous} to ${node.x}`);
          previous = node.x;
          return second.state === 'stopped';
        }, 'the carried run ending');
        equal(node.x, target, 'x at the end');
      },
    );

  add('a 24-unit spring rests before 500 ms', async (r) => {
    // Rest is absolute: within half a unit, not a share of the way. A
    // frame that takes the two over their ends at once is run again.
    for (let attempt = 0; attempt < 3; attempt++) {
      const node = box(r, r.root, 0);
      const clock = box(r, r.root, 0);
      const reference = clock.animate(
        { x: 1000 },
        { duration: 500, easing: 'linear' },
      );
      const spring = node.animate({ x: 24 }, { spring: {} });
      reference.start();
      spring.start();
      await within(spring.waitUntilStopped(), PATIENCE, 'the spring resting');
      const running = reference.state !== 'stopped';
      equal(node.x, 24, 'x at rest');
      reference.stop();
      if (running) return;
    }
    fail('a 24-unit {} spring ran 500 ms or more, three times over');
  });

  add('a text node reads back its text props', (renderer) => {
    const text: SceneTextNode = renderer.createTextNode({
      text: 'Hello',
      fontSize: 32,
      maxLines: 2,
      parent: renderer.root,
    });
    equal(text.text, 'Hello', 'text');
    equal(text.fontSize, 32, 'fontSize');
    equal(text.maxLines, 2, 'maxLines');
    text.text = 'World';
    equal(text.text, 'World', 'text after a write');
  });

  add('capabilities says which effects createShader makes', (renderer) => {
    const { effects, compositorProps } = renderer.capabilities;
    for (const kind of EFFECT_KINDS) {
      const declared = effects.indexOf(kind) !== -1;
      const made = renderer.createShader(kind, {}) !== null;
      if (declared !== made)
        fail(
          `${kind} is ${declared ? '' : 'not '}in capabilities.effects, and createShader ${made ? 'made one' : 'gave null'}`,
        );
    }
    for (const kind of effects)
      if (EFFECT_KINDS.indexOf(kind) === -1)
        fail(`capabilities.effects has ${String(kind)}, no SceneEffectKind`);
    for (const prop of compositorProps)
      if (ANIMATABLE.indexOf(prop) === -1)
        fail(`capabilities.compositorProps has ${prop}, no animatable prop`);
  });

  add('a rounded shader is created and attaches to a node', (renderer) => {
    if (renderer.capabilities.effects.indexOf('rounded') === -1) return;
    const shader = renderer.createShader('rounded', { radius: 8 });
    if (shader === null) fail('createShader gave null for a declared effect');
    if (!('shaderType' in shader)) fail('shader has no shaderType');
    const node = box(renderer, renderer.root, 0);
    node.shader = shader;
    if (node.shader === null) fail('node.shader is null after assignment');
  });

  add('listeners can be added and removed', (renderer) => {
    const node = box(renderer, renderer.root, 0);
    const listener = () => {};
    node.on('loaded', listener);
    node.once('failed', listener);
    node.off('loaded', listener);
    renderer.on('idle', listener);
  });

  if (h.scheduled) {
    const scheduled = h.scheduled;
    add('an idle scene schedules nothing', async (renderer) => {
      box(renderer, renderer.root, 0);
      await h.settle();
      await h.settle();
      const before = scheduled();
      await new Promise((resolve) => setTimeout(resolve, 150));
      // The wait above is this test's own timer.
      const added = scheduled() - before - 1;
      if (added > 0)
        fail(added + ' callbacks were scheduled while the scene was idle');
    });
  }

  if (h.scheduled) {
    const scheduled = h.scheduled;
    /**
     * Fails unless 150 ms pass with nothing scheduled, in one of three
     * tries. A frame loop left running schedules in every one; a late
     * one-off wake (a backend still finishing its start-up) only in one.
     */
    const quiet = async (when: string) => {
      let added = 0;
      for (let attempt = 0; attempt < 3; attempt++) {
        await h.settle();
        await h.settle();
        const before = scheduled();
        await sleep(150);
        // The sleep above is this check's own timer.
        added = scheduled() - before - 1;
        if (added <= 0) return;
      }
      fail(added + ' callbacks were scheduled ' + when);
    };

    add('nothing is scheduled after an animation ends', async (r) => {
      const node = box(r, r.root, 0);
      await within(
        node.animate({ x: 50 }, { duration: 60 }).start().waitUntilStopped(),
        PATIENCE,
        'the end',
      );
      await quiet('after the animation ended');
      await within(
        node.animateProp('x', 0, { duration: 60 }).waitUntilStopped(),
        PATIENCE,
        'the animateProp end',
      );
      await quiet('after animateProp ended');
    });

    add('nothing is scheduled after an animation is stopped', async (r) => {
      const node = box(r, r.root, 0);
      const controller = node.animate({ x: 1000 }, { duration: LONG }).start();
      await until(() => node.x > 0, 'x leaving 0');
      controller.stop();
      await quiet('after stop()');
      const looping = node
        .animate({ x: 50 }, { duration: 60, loop: true })
        .start();
      await h.settle();
      looping.stop();
      await quiet('after a loop was stopped');
    });

    add('nothing is scheduled after a run whose prop was taken', async (r) => {
      const node = box(r, r.root, 0);
      const first = node.animate({ x: 1000 }, { duration: LONG }).start();
      await until(() => node.x > 0, 'x leaving 0');
      await within(
        node.animateProp('x', 0, { duration: 60 }).waitUntilStopped(),
        PATIENCE,
        'the run that took x ending',
      );
      equal(first.state, 'stopped', 'state of the run x was taken from');
      await quiet('after a run lost its prop and the one that took it ended');
    });

    add('a paused animation schedules nothing', async (r) => {
      const node = box(r, r.root, 0);
      const controller = node.animate({ x: 1000 }, { duration: LONG }).start();
      await until(() => node.x > 0, 'x leaving 0');
      controller.pause();
      await quiet('while the animation was paused');
      controller.stop();
    });

    add('an animation never started schedules nothing', async (r) => {
      const node = box(r, r.root, 0);
      node.animate({ x: 1000 }, { duration: LONG });
      await quiet('for an animation that was never started');
    });

    // A delay is a wait with an end, not a reason to draw: a backend sleeps
    // through it and wakes once near its end. The cases below count what is
    // scheduled inside a delay, by the wall clock. A timer that ran late can
    // push the count out of the delay, so such a count is taken again (three
    // times at most): it never fails a case.
    /** How late a count may open or close and still be taken, in ms. */
    const SLACK = 30;
    /**
     * Sleeps until `from` ms after `t0` (a `Date.now()`), runs `opened`,
     * then counts what is scheduled until `to` ms after `t0`, less the
     * count's own timer. Null when a timer came too late for the count.
     */
    const countBetween = async (
      t0: number,
      from: number,
      to: number,
      opened: () => void = () => {},
    ): Promise<number | null> => {
      const lead = t0 + from - Date.now();
      if (lead > 0) await sleep(lead);
      opened();
      const before = scheduled();
      const open = Date.now() - t0;
      await sleep(Math.max(0, t0 + to - Date.now()));
      const added = scheduled() - before - 1;
      const close = Date.now() - t0;
      return open > from + SLACK || close > to + SLACK ? null : added;
    };

    add('a delayed animation schedules no frames while it waits', async (r) => {
      const node = box(r, r.root, 20);
      for (let attempt = 0; attempt < 3; attempt++) {
        await quiet('before the animation started');
        const controller = node.animate(
          { x: 100 },
          { duration: 50, delay: 500 },
        );
        const t0 = Date.now();
        controller.start();
        const added = await countBetween(t0, 50, 350);
        if (added === null) {
          controller.stop();
          node.x = 20;
          continue;
        }
        if (added > 2)
          fail(`${added} callbacks were scheduled 50 to 350 ms into a delay`);
        equal(node.x, 20, 'x 350 ms into a 500 ms delay');
        await within(controller.waitUntilStopped(), PATIENCE, 'the end');
        equal(node.x, 100, 'x at the end');
        return;
      }
      fail('three counts in a row came late');
    });

    add(
      'a looping animation sleeps through the delay of every lap',
      async (r) => {
        const node = box(r, r.root, 0);
        for (let attempt = 0; attempt < 3; attempt++) {
          await quiet('before the animation started');
          let steps = 0;
          const easing = (progress: number) => {
            steps++;
            return progress;
          };
          node.x = 0;
          const controller = node.animate(
            { x: 100 },
            { duration: 50, delay: 300, loop: true, easing },
          );
          const t0 = Date.now();
          controller.start();
          // The first lap plays from 300 to 350 ms, the second waits from 350
          // to 650 ms: the count is well inside that wait, clear of the
          // frames that end the lap and of the wake before the next.
          let ran = 0;
          let held = 0;
          const added = await countBetween(t0, 420, 560, () => {
            ran = steps;
            held = node.x;
          });
          if (added === null || ran === 0) {
            controller.stop();
            continue;
          }
          if (added > 2)
            fail(`${added} callbacks were scheduled in the second lap's delay`);
          equal(node.x, held, "x through the second lap's delay");
          const before = steps;
          await until(() => steps > before, 'the second lap');
          controller.stop();
          return;
        }
        fail('three counts in a row came late or before the first lap ended');
      },
    );

    add(
      'stopping an animation inside its delay leaves nothing scheduled',
      async (r) => {
        const node = box(r, r.root, 20);
        const stopped = node
          .animate({ x: 100 }, { duration: 50, delay: 200 })
          .start();
        await h.settle();
        stopped.stop();
        await quiet('after stop() inside the delay');
        equal(node.x, 20, 'x after stop() inside the delay');
        // A pause inside the delay schedules nothing either, and the run
        // goes on with the rest of the delay when it is started again.
        const paused = node
          .animate({ x: 100 }, { duration: 50, delay: 200 })
          .start();
        await h.settle();
        paused.pause();
        await quiet('while paused inside the delay');
        equal(node.x, 20, 'x while paused inside the delay');
        await within(paused.start().waitUntilStopped(), PATIENCE, 'the end');
        equal(node.x, 100, 'x at the end of the resumed run');
      },
    );

    // A timer holds at most 2^31 - 1 ms (about 24.8 days) and runs a longer
    // one at once: a wake armed for such a delay as it is would run every
    // frame.
    add('a delay longer than a timer can hold schedules nothing', async (r) => {
      const node = box(r, r.root, 20);
      const controller = node
        .animate({ x: 100 }, { duration: 50, delay: 30 * 24 * 3600 * 1000 })
        .start();
      await quiet('inside a delay past the timer range');
      equal(node.x, 20, 'x inside the delay');
      controller.stop();
      await quiet('after stop() inside that delay');
    });
  }

  add('a delay stands still while the renderer is paused', async (r) => {
    if (r.pause === undefined || r.resume === undefined) return;
    const node = box(r, r.root, 20);
    const controller = node
      .animate({ x: 100 }, { duration: 50, delay: 1000 })
      .start();
    await h.settle();
    r.pause({ immediate: true });
    await sleep(1200);
    r.resume();
    // A delay that ran on through the pause would be over by now.
    await h.settle();
    equal(node.x, 20, 'x after a pause longer than the delay');
    await within(controller.waitUntilStopped(), PATIENCE, 'the end');
    equal(node.x, 100, 'x at the end');
  });

  add(
    'a run paused and started again while the renderer is paused keeps the rest of its delay',
    async (r) => {
      if (r.pause === undefined || r.resume === undefined) return;
      const node = box(r, r.root, 20);
      const controller = node
        .animate({ x: 100 }, { duration: 50, delay: 600 })
        .start();
      await h.settle();
      r.pause({ immediate: true });
      // Longer than the delay: a run that measured its pause on a clock
      // that went on through the renderer's would have none of it left.
      await sleep(800);
      controller.pause();
      r.resume();
      controller.start();
      await h.settle();
      equal(node.x, 20, 'x after the run came back inside a renderer pause');
      await within(controller.waitUntilStopped(), PATIENCE, 'the end');
      equal(node.x, 100, 'x at the end');
    },
  );

  const all = cases.concat(imageConformance(h));
  const gaps = h.gaps;
  if (gaps !== undefined) {
    for (const c of all) c.gap = gaps[c.name];
    for (const name in gaps)
      if (!all.some((c) => c.name === name))
        throw new Error(`scene conformance: the gap "${name}" is no case`);
  }
  return all;
}
