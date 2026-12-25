// Harness A's adapter for the framework's touch scroller
// (src/sdk/scroll.ts createScrollEngine), wired as the touch binding wires it
// (src/primitives/utils/touchScroll.ts): a driver runs every fling, glide
// and bounce, and the engine's own writes move the content.
//
// The driver steps a run as the WebGL renderer does, which every touch host
// draws with (web, Android and iOS through their WebGL canvas, desktop):
// a run's first step advances the frame delta but at most one nominal frame
// (renderer webgl Renderer `maxFirstStep`, Animation.step), later steps the
// frame delta; it ends on its target on the first frame its time reaches
// its duration (then the engine's next leg starts from there), and stop()
// leaves the content where it was last drawn (Animation.stop writes
// nothing). `read()` is that drawn value; engine.offset() is stale during a
// flight.
//
// The scroll track owns this file after verify-u04: keep it compiling when
// the engine or its driver changes (scroll design, verify seam).
import type { ElementNode } from '../../../../src/core/elementNode.js';
import { createElement, insertNode, setProp } from '../../../../src/render.js';
import { createScenePointer } from '../../../../src/sdk/input.js';
import {
  createScrollEngine,
  type ScrollDriver,
  type ScrollEngine,
  type ScrollPhysics,
} from '../../../../src/sdk/scroll.js';
import { renderer } from '../../../setup.js';
import type { FakeClock, ScrollSubject, SubjectInput } from '../harness.js';

interface Flight {
  from: number;
  to: number;
  duration: number;
  /** Time the run has advanced, in ms; null before its first step. */
  elapsed: number | null;
  /** The frame of its last step. */
  stepped: number;
  easing: (progress: number) => number;
  done: (() => void)[];
}

/**
 * A renderer stand-in on the fake clock: one run at a time, as a node's
 * position has. `frameMs` is the display's nominal frame, the most a run's
 * first step advances.
 */
function fakeDriver(clock: FakeClock, frameMs: number) {
  let position = 0;
  let flight: Flight | null = null;
  let frame = 0;
  function end(f: Flight) {
    if (flight === f) flight = null;
    for (const callback of f.done.splice(0)) callback();
  }
  function tick() {
    frame = 0;
    const f = flight;
    if (f === null) return;
    const t = clock.now();
    f.elapsed =
      f.elapsed === null
        ? Math.min(clock.frameDelta(), frameMs)
        : f.elapsed + (t - f.stepped);
    f.stepped = t;
    if (f.elapsed >= f.duration) {
      position = f.to;
      end(f);
    } else {
      position = f.from + (f.to - f.from) * f.easing(f.elapsed / f.duration);
      frame = clock.raf(tick);
    }
  }
  const driver: ScrollDriver = {
    animate(to, duration, easing) {
      if (flight !== null) end(flight);
      const f: Flight = {
        from: position,
        to,
        duration,
        elapsed: null,
        stepped: clock.now(),
        easing,
        done: [],
      };
      flight = f;
      if (frame === 0) frame = clock.raf(tick);
      return {
        stop() {
          if (flight === f) end(f);
          return this;
        },
        // A thenable that calls back in the frame the run ends, so a chained
        // leg (decelerate to the edge, then bounce) starts on that frame.
        waitUntilStopped: () =>
          ({
            then(callback: () => void) {
              if (flight === f) f.done.push(callback);
              else callback();
            },
          }) as unknown as Promise<void>,
      };
    },
    read: () => position,
  };
  return {
    driver,
    write(value: number) {
      position = value;
    },
    moving: () => flight !== null,
  };
}

function engineOn(
  clock: FakeClock,
  frameMs: number,
  axis: 'x' | 'y',
  snap: number | undefined,
  physics: Partial<ScrollPhysics> | undefined,
) {
  const content = fakeDriver(clock, frameMs);
  const engine: ScrollEngine = createScrollEngine({
    axis,
    snap,
    physics,
    driver: content.driver,
    onOffset: (value) => content.write(value),
    now: clock.now,
    raf: clock.raf,
    cancelRaf: clock.cancelRaf,
  });
  return { engine, content };
}

/** The scene pointer's Escape-to-cancel key target: harness A presses no key. */
const NO_KEYS = { addEventListener() {}, removeEventListener() {} };
/** Larger than any script's reach: the press lands on the rail wherever it starts. */
const SCENE = 100_000;

/**
 * A page scrolling on `axis` around a rail on the other, wired as Column and
 * Row wire a touch scroller: each declares its `dragAxis`, takes its drags
 * (`onPointerDrag`), catches a press on moving content
 * (`onPointerDownCapture`) and lets it go (`onPointerUpCapture`). The scene
 * pointer (src/sdk/input.ts) alone picks which one drags, as in production.
 */
function nestedScene(
  page: ScrollEngine,
  rail: ScrollEngine,
  axis: 'x' | 'y',
  crossAxis: 'x' | 'y',
) {
  const scroller = (engine: ScrollEngine, dragAxis: 'x' | 'y') => {
    const node = createElement('view') as unknown as ElementNode;
    const props: Partial<ElementNode> = {
      width: SCENE,
      height: SCENE,
      dragAxis,
      onPointerDrag: (phase, point) => engine.drag(phase, point),
      onPointerDownCapture: () => engine.catch(),
      onPointerUpCapture: () => engine.release(),
    };
    for (const [name, value] of Object.entries(props))
      setProp(node as never, name, value);
    return node;
  };
  let root!: ElementNode;
  const unmount = renderer.render(() => {
    root = createElement('view') as unknown as ElementNode;
    setProp(root as never, 'width', SCENE);
    setProp(root as never, 'height', SCENE);
    const outer = scroller(page, axis);
    insertNode(outer as never, scroller(rail, crossAxis) as never);
    insertNode(root as never, outer as never);
    return root as never;
  });
  const pointer = createScenePointer(root, {}, NO_KEYS);
  return {
    pointer,
    dispose() {
      pointer.dispose();
      unmount();
    },
  };
}

/**
 * The engine on `axis`, fed the script's main axis straight (harness A has
 * no slop). With `cross`, a second engine on the other axis sits inside it
 * (a rail in a page) and the scene pointer routes the touch, slop and axis
 * lock included: the rail's drawn offset is the cross track.
 */
export function scrollEngineSubject(
  clock: FakeClock,
  o: {
    frameMs: number;
    axis?: 'x' | 'y';
    snap?: number;
    cross?: boolean;
    /** Physics other than the engine's defaults: the harness's own self-test. */
    physics?: Partial<ScrollPhysics>;
  },
): ScrollSubject & { dispose(): void } {
  const axis = o.axis ?? 'y';
  const crossAxis = axis === 'x' ? 'y' : 'x';
  const main = engineOn(clock, o.frameMs, axis, o.snap, o.physics);
  const inner = o.cross
    ? engineOn(clock, o.frameMs, crossAxis, undefined, o.physics)
    : undefined;
  const scene =
    inner && nestedScene(main.engine, inner.engine, axis, crossAxis);

  const point = (e: SubjectInput) => {
    const along = e.pos;
    const across = e.cross ?? 0;
    return axis === 'y'
      ? { x: across, y: along, time: e.t, pointerType: 'touch' as const }
      : { x: along, y: across, time: e.t, pointerType: 'touch' as const };
  };

  function input(e: SubjectInput) {
    const p = point(e);
    if (scene !== undefined) {
      if (e.phase === 'down') scene.pointer.down(1, p);
      else if (e.phase === 'move') scene.pointer.move(1, p, false);
      else if (e.phase === 'up') scene.pointer.up(1, p);
      else scene.pointer.cancel(1);
      return;
    }
    if (e.phase === 'down') {
      // The finger lands: moving content stops where it is drawn, and the
      // drag starts there.
      main.engine.catch();
      main.engine.drag('start', p);
    } else main.engine.drag(e.phase === 'up' ? 'end' : e.phase, p);
  }

  return {
    layout(contentExtent, viewportExtent, start) {
      main.engine.layout(contentExtent, viewportExtent);
      main.engine.sync(start);
      main.content.write(start);
      // The rail: three viewports of content, at its start.
      inner?.engine.layout(viewportExtent * 3, viewportExtent);
    },
    input,
    read: () => main.content.driver.read(),
    readCross: () => inner?.content.driver.read() ?? 0,
    resting: () =>
      main.engine.settled() &&
      !main.content.moving() &&
      (inner === undefined ||
        (inner.engine.settled() && !inner.content.moving())),
    dispose: () => scene?.dispose(),
  };
}
