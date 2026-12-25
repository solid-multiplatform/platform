// Harness A's adapter for the framework's touch scroller
// (src/sdk/scroll.ts createScrollEngine), wired as the touch binding wires it
// (src/primitives/utils/touchScroll.ts): a driver runs every fling, glide
// and bounce, and the engine's own writes move the content.
//
// The driver is backend-neutral: a run started at `began` draws its curve at
// `now - began` on every frame, and ends on its target on the first frame at
// or after its duration (then the engine's next leg starts from there).
// `read()` is that drawn value; engine.offset() is stale during a flight.
//
// The scroll track owns this file after verify-u04: keep it compiling when
// the engine or its driver changes (scroll design, verify seam).
import {
  AXIS_LOCK_SLOP,
  createScrollEngine,
  lockDragAxis,
  type ScrollDriver,
  type ScrollEngine,
} from '../../../../src/sdk/scroll.js';
import type { FakeClock, ScrollSubject, SubjectInput } from '../harness.js';

interface Flight {
  from: number;
  to: number;
  duration: number;
  began: number;
  easing: (progress: number) => number;
  done: (() => void)[];
}

/** A renderer stand-in on the fake clock: one run at a time, as a node's position has. */
function fakeDriver(clock: FakeClock) {
  let position = 0;
  let flight: Flight | null = null;
  let frame = 0;
  const curve = (f: Flight, t: number) =>
    f.from +
    (f.to - f.from) * f.easing(Math.min(1, (t - f.began) / f.duration));
  function end(f: Flight) {
    if (flight === f) flight = null;
    for (const callback of f.done.splice(0)) callback();
  }
  function tick() {
    frame = 0;
    const f = flight;
    if (f === null) return;
    const t = clock.now();
    if (t - f.began >= f.duration) {
      position = f.to;
      end(f);
    } else {
      position = curve(f, t);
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
        began: clock.now(),
        easing,
        done: [],
      };
      flight = f;
      if (frame === 0) frame = clock.raf(tick);
      return {
        stop() {
          if (flight === f) {
            position = curve(f, clock.now());
            end(f);
          }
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

function engineOn(clock: FakeClock, axis: 'x' | 'y', snap: number | undefined) {
  const content = fakeDriver(clock);
  const engine: ScrollEngine = createScrollEngine({
    axis,
    snap,
    driver: content.driver,
    onOffset: (value) => content.write(value),
    now: clock.now,
    raf: clock.raf,
    cancelRaf: clock.cancelRaf,
  });
  return { engine, content };
}

/**
 * The engine on `axis`, fed the script's main axis. With `cross`, a second
 * engine on the other axis sits inside it (a rail in a page) and a drag goes
 * to the one its dominant axis picks, as the touch binding routes nested
 * scrollers (lockDragAxis after AXIS_LOCK_SLOP).
 */
export function scrollEngineSubject(
  clock: FakeClock,
  o: { axis?: 'x' | 'y'; snap?: number; cross?: boolean } = {},
): ScrollSubject {
  const axis = o.axis ?? 'y';
  const crossAxis = axis === 'x' ? 'y' : 'x';
  const main = engineOn(clock, axis, o.snap);
  const inner = o.cross ? engineOn(clock, crossAxis, undefined) : undefined;
  let active: ReturnType<typeof engineOn> | undefined;
  let origin: { pos: number; cross: number } | undefined;

  const point = (e: SubjectInput) => {
    const along = e.pos;
    const across = e.cross ?? 0;
    return axis === 'y'
      ? { x: across, y: along, time: e.t }
      : { x: along, y: across, time: e.t };
  };

  function input(e: SubjectInput) {
    const p = point(e);
    if (inner === undefined) {
      if (e.phase === 'down') {
        // The finger lands: moving content stops where it is drawn, and the
        // drag starts there (harness A has no slop).
        main.engine.catch();
        main.engine.drag('start', p);
      } else main.engine.drag(e.phase === 'up' ? 'end' : e.phase, p);
      return;
    }
    // Two axes: the inner rail is first in the chain, the page second.
    if (e.phase === 'down') {
      main.engine.catch();
      inner.engine.catch();
      origin = { pos: e.pos, cross: e.cross ?? 0 };
      active = undefined;
      return;
    }
    if (active === undefined && origin !== undefined) {
      const dAlong = e.pos - origin.pos;
      const dAcross = (e.cross ?? 0) - origin.cross;
      const [dx, dy] = axis === 'y' ? [dAcross, dAlong] : [dAlong, dAcross];
      if (dx * dx + dy * dy >= AXIS_LOCK_SLOP * AXIS_LOCK_SLOP) {
        const index = lockDragAxis([crossAxis, axis], dx, dy, AXIS_LOCK_SLOP);
        active = index === 0 ? inner : index === 1 ? main : undefined;
        active?.engine.drag('start', p);
        origin = undefined;
        if (e.phase === 'move') return;
      }
    }
    if (e.phase === 'move') {
      active?.engine.drag('move', p);
      return;
    }
    active?.engine.drag(e.phase === 'up' ? 'end' : e.phase, p);
    if (active === undefined) {
      main.engine.release();
      inner.engine.release();
    }
    active = undefined;
    origin = undefined;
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
  };
}
