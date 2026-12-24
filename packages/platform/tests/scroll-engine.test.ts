// The touch scroll engine: release velocity, exponential decay, the rubber
// band, snapping, catching, axis locking, and the promise that a resting
// engine has no frame scheduled. A fake clock and frame scheduler make the
// physics exact.
import { describe, expect, test } from 'vitest';
import {
  AXIS_LOCK_SLOP,
  chooseDragAxis,
  createScrollEngine,
  createVelocityTracker,
  flingDistance,
  lockDragAxis,
  rubberBandDistance,
  UIKIT_PHYSICS,
  type ScrollPhysics,
} from '../src/sdk/scroll.js';

function fakeClock() {
  let time = 0;
  let next = 1;
  let frames = new Map<number, () => void>();
  return {
    now: () => time,
    raf: (callback: () => void) => {
      const id = next++;
      frames.set(id, callback);
      return id;
    },
    cancelRaf: (id: number) => {
      frames.delete(id);
    },
    advance(ms: number) {
      time += ms;
      const due = [...frames.values()];
      frames.clear();
      for (const callback of due) callback();
    },
    pending: () => frames.size,
    time: () => time,
  };
}

function engineAt(
  clock: ReturnType<typeof fakeClock>,
  snap?: number,
  physics?: Partial<ScrollPhysics>,
) {
  return createScrollEngine({
    axis: 'x',
    snap,
    physics,
    now: clock.now,
    raf: clock.raf,
    cancelRaf: clock.cancelRaf,
  });
}

function runToRest(clock: ReturnType<typeof fakeClock>) {
  let frames = 0;
  while (clock.pending() > 0 && frames++ < 1000) clock.advance(16);
  expect(frames, 'the engine never settled').toBeLessThan(1000);
  expect(clock.pending(), 'a settled engine scheduled a frame').toBe(0);
}

/** A drag at `speed` units/ms in moves `every` ms apart, by event time. */
function dragAt(
  engine: ReturnType<typeof engineAt>,
  speed: number,
  moves: number,
  every: number,
) {
  engine.dragAxis('start', 0, 0);
  for (let i = 1; i <= moves; i++)
    engine.dragAxis('move', -speed * every * i, every * i);
  return { at: -speed * every * moves, time: every * moves };
}

describe('scroll engine physics', () => {
  test('release velocity is the recognizer low-pass, not one raw sample', () => {
    const clock = fakeClock();
    const engine = engineAt(clock);
    engine.layout(10_000, 1_000);
    engine.dragAxis('start', 0);
    clock.advance(50);
    engine.dragAxis('move', -50);
    clock.advance(50);
    engine.dragAxis('move', -100);
    clock.advance(50);
    // The finger slows: 1, 1, then 0.4 units/ms. The blend is
    // 0.2 * 0.4 + 0.8 * 1 = 0.88; the release 0.75 * 1 + 0.25 * 0.88.
    engine.dragAxis('move', -120);
    expect(engine.velocity()).toBeCloseTo(0.97, 6);
    engine.dragAxis('end', -120);
    expect(engine.velocity()).toBeCloseTo(0.97, 6);
    runToRest(clock);
  });

  test('a pointer held still before the lift does not fling (469 units on overhaul)', () => {
    const clock = fakeClock();
    const engine = engineAt(clock);
    engine.layout(100_000, 1_000);
    // Ten moves at 1 unit/ms, then a second with no event at all: hosts send
    // no move while a finger rests.
    const { at, time } = dragAt(engine, 1, 10, 1);
    expect(engine.velocity()).toBeCloseTo(1, 6);
    engine.dragAxis('end', at, time + 1_000);
    expect(engine.velocity()).toBe(0);
    expect(clock.pending()).toBe(0);
    expect(engine.settled()).toBe(true);
    expect(engine.offset()).toBe(10);
  });

  test('a pause over 40 ms by event time stops the pointer; under it does not', () => {
    for (const [pause, flings] of [
      [41, false],
      [39, true],
    ] as const) {
      const clock = fakeClock();
      const engine = engineAt(clock);
      engine.layout(100_000, 1_000);
      const { at, time } = dragAt(engine, 1, 3, 16);
      engine.dragAxis('end', at, time + pause);
      expect(clock.pending() > 0, `${pause} ms`).toBe(flings);
      expect(engine.velocity(), `${pause} ms`).toBe(flings ? 1 : 0);
      runToRest(clock);
    }
  });

  test('without event times the stop rule allows one frame of dispatch lateness', () => {
    for (const [pause, flings] of [
      [50, true],
      [60, false],
    ] as const) {
      const clock = fakeClock();
      const engine = engineAt(clock);
      engine.layout(100_000, 1_000);
      engine.dragAxis('start', 0);
      for (let i = 1; i <= 3; i++) {
        clock.advance(16);
        engine.dragAxis('move', -16 * i);
      }
      clock.advance(pause);
      engine.dragAxis('end', -48);
      expect(clock.pending() > 0, `${pause} ms`).toBe(flings);
      runToRest(clock);
    }
  });

  test('velocity comes from event times, not from when the events were handled', () => {
    const clock = fakeClock();
    const engine = engineAt(clock);
    engine.layout(100_000, 1_000);
    // A busy frame delivers three moves 2 ms apart; the finger made them
    // 16 ms apart at 0.5 units/ms. By dispatch time that is 4 units/ms.
    engine.dragAxis('start', 0, 5_000);
    for (let i = 1; i <= 3; i++) {
      clock.advance(2);
      engine.dragAxis('move', -8 * i, 5_000 + 16 * i);
    }
    engine.dragAxis('end', -24, 5_048);
    expect(engine.velocity()).toBeCloseTo(0.5, 6);
  });

  test('samples under a millisecond apart merge: no burst, and the movement is kept', () => {
    const clock = fakeClock();
    const engine = engineAt(clock);
    engine.layout(5_000, 500);
    // 6a461513: a host replaying coalesced history delivered real samples
    // 0.05 ms apart, and the release read 28.5 units/ms.
    engine.dragAxis('start', 100, 0);
    engine.dragAxis('move', 98, 16);
    engine.dragAxis('move', 96, 32);
    engine.dragAxis('move', 94.5, 32.05);
    engine.dragAxis('move', 93, 32.1);
    engine.dragAxis('move', 91, 48.1);
    engine.dragAxis('end', 91, 48.1);
    // The content moved all 9 units; the release is measured from 96 at 32
    // to 91 at 48.1, blended with the 0.125 units/ms before.
    expect(engine.offset()).toBe(9);
    expect(engine.velocity()).toBeGreaterThan(0);
    expect(engine.velocity()).toBeLessThan(0.5);
    runToRest(clock);
  });

  test('a release is capped at 8 units/ms', () => {
    const clock = fakeClock();
    const engine = engineAt(clock);
    engine.layout(10_000_000, 1_000);
    const { at, time } = dragAt(engine, 50, 3, 16);
    expect(engine.velocity()).toBe(UIKIT_PHYSICS.maxFlingVelocity);
    engine.dragAxis('end', at, time);
    expect(engine.velocity()).toBe(8);
    engine.stop();
  });

  test('the fling gate reads the raw 2-D speed of the last sample', () => {
    // Slowing to 0.2 units/ms: the blended release says 0.485, the last
    // sample says the finger is under 0.25. No fling.
    let clock = fakeClock();
    let engine = engineAt(clock);
    engine.layout(10_000, 1_000);
    engine.drag('start', { x: 0, y: 0, time: 0 });
    engine.drag('move', { x: -8, y: 0, time: 16 });
    engine.drag('move', { x: -11.2, y: 0, time: 32 });
    engine.drag('end', { x: -11.2, y: 0, time: 32 });
    expect(clock.pending()).toBe(0);
    expect(engine.offset()).toBe(11);

    // 0.1 units/ms along the rail and 0.3 across it: 0.316 by the 2-D
    // speed, so the rail flings at its own 0.1.
    clock = fakeClock();
    engine = engineAt(clock);
    engine.layout(10_000, 1_000);
    engine.drag('start', { x: 0, y: 0, time: 0 });
    engine.drag('move', { x: -1.6, y: 0, time: 16 });
    engine.drag('move', { x: -3.2, y: -4.8, time: 32 });
    engine.drag('end', { x: -3.2, y: -4.8, time: 32 });
    expect(clock.pending()).toBe(1);
    expect(engine.velocity()).toBeCloseTo(0.1, 6);
    runToRest(clock);
  });

  test('a release that does not fling does not travel on a snap rail either', () => {
    // 2 units/ms, then 0.2 in the last sample: the blend still reads 1.9,
    // which would project about 950 units. The gate says no fling, so the
    // rail settles into the slot nearest where the finger left it, as a
    // rail without slots stays there.
    for (const [snap, rest] of [
      [undefined, 99],
      [120, 120],
    ] as const) {
      const clock = fakeClock();
      const engine = engineAt(clock, snap);
      engine.layout(100_000, 1_000);
      engine.drag('start', { x: 0, y: 0, time: 0 });
      for (let i = 1; i <= 3; i++)
        engine.drag('move', { x: -32 * i, y: 0, time: 16 * i });
      engine.drag('move', { x: -99.2, y: 0, time: 64 });
      engine.drag('end', { x: -99.2, y: 0, time: 64 });
      runToRest(clock);
      expect(engine.offset(), `snap ${snap}`).toBe(rest);
    }
  });

  test('the release low-pass runs only when the previous blend is not zero', () => {
    const clock = fakeClock();
    const engine = engineAt(clock);
    engine.layout(10_000, 1_000);
    engine.dragAxis('start', 0, 0);
    // A sample with no movement, then 1 unit/ms: the blends are 0 and 0.2.
    engine.dragAxis('move', 0, 16);
    engine.dragAxis('move', -16, 32);
    engine.dragAxis('end', -16, 32);
    // The latest blend alone, not 0.25 * 0.2.
    expect(engine.velocity()).toBeCloseTo(0.2, 6);
    runToRest(clock);
  });

  test('exponential decay travels about (|v| - 0.01) / |ln(rate)|', () => {
    const clock = fakeClock();
    const engine = engineAt(clock);
    engine.layout(10_000, 1_000);
    engine.dragAxis('start', 0);
    clock.advance(50);
    engine.dragAxis('move', -50);
    clock.advance(50);
    engine.dragAxis('move', -100);
    expect(engine.velocity()).toBeCloseTo(1, 1);

    engine.dragAxis('end', -100);
    runToRest(clock);

    // 100 dragged + (1 - 0.01) / |ln(0.998)| integrated down to the floor.
    expect(engine.offset()).toBeGreaterThan(580);
    expect(engine.offset()).toBeLessThan(605);
    expect(engine.settled()).toBe(true);
    expect(flingDistance(1)).toBeCloseTo(494.5, 0);
    expect(UIKIT_PHYSICS.decelerationRate).toBe(0.998);
  });

  test('the physics profile is read: a faster deceleration travels less', () => {
    const clock = fakeClock();
    const engine = engineAt(clock, undefined, { decelerationRate: 0.99 });
    engine.layout(10_000, 1_000);
    const { at, time } = dragAt(engine, 1, 2, 50);
    engine.dragAxis('end', at, time);
    runToRest(clock);
    // 100 dragged + (1 - 0.01) / |ln(0.99)|.
    expect(engine.offset()).toBeCloseTo(100 + flingDistance(1, 0.99), -1);
    expect(engine.offset()).toBeLessThan(205);
  });

  test('a drag past either edge stretches with the rubber band', () => {
    const clock = fakeClock();
    const engine = engineAt(clock);
    engine.layout(1_000, 200); // max 800
    expect(engine.max()).toBe(800);

    engine.dragAxis('start', 0);
    engine.dragAxis('move', 100);
    // f(100, 200, 0.55) = (100 * 200 * 0.55) / (200 + 55) = 43.14.
    expect(engine.offset()).toBeCloseTo(-rubberBandDistance(100, 200), 2);
    expect(engine.offset()).toBeGreaterThan(-100);

    engine.dragAxis('move', -900);
    expect(engine.offset()).toBeGreaterThan(800);
    expect(engine.offset()).toBeLessThan(900);

    engine.dragAxis('end', -900);
    runToRest(clock);
    expect(engine.offset()).toBe(800);

    // The profile's coefficient is the one used.
    const loose = engineAt(fakeClock(), undefined, { rubberBand: 0.3 });
    loose.layout(1_000, 200);
    loose.dragAxis('start', 0);
    loose.dragAxis('move', 100);
    expect(loose.offset()).toBeCloseTo(-rubberBandDistance(100, 200, 0.3), 6);
    loose.stop();
  });

  test('a rail released at rest snaps to the nearest slot', () => {
    const clock = fakeClock();
    const engine = engineAt(clock, 120);
    engine.layout(5_000, 1_000); // max 4000

    engine.dragAxis('start', 0, 0);
    engine.dragAxis('move', -130, 100);
    // The finger rests 300 ms with no event, then lifts: stopped, so a
    // glide into the slot, not a fling.
    engine.dragAxis('end', -130, 400);
    expect(engine.velocity()).toBe(0);
    runToRest(clock);

    expect(engine.offset()).toBeCloseTo(120, 1);
    expect(engine.settled()).toBe(true);
  });

  test('a settled engine schedules nothing', () => {
    const clock = fakeClock();
    const engine = engineAt(clock);
    engine.layout(1_000, 300);
    engine.dragAxis('start', 0);
    clock.advance(50);
    engine.dragAxis('move', -80);
    engine.dragAxis('end', -80);
    runToRest(clock);

    const settledAt = engine.offset();
    const before = clock.pending();
    clock.advance(2_000);
    expect(clock.pending()).toBe(before);
    expect(engine.offset()).toBe(settledAt);
  });

  test('a driverless engine needs requestAnimationFrame, or asks for a driver', () => {
    const raf = globalThis.requestAnimationFrame;
    // @ts-expect-error the Roku host has no frame callback
    delete globalThis.requestAnimationFrame;
    try {
      expect(() => createScrollEngine({ axis: 'y' })).toThrow(/driver/);
      // A driven engine needs no frame.
      expect(() =>
        createScrollEngine({
          axis: 'y',
          driver: {
            animate: () => ({
              stop() {},
              waitUntilStopped: () => Promise.resolve(),
            }),
            read: () => 0,
          },
        }),
      ).not.toThrow();
    } finally {
      globalThis.requestAnimationFrame = raf;
    }
  });
});

describe('catching moving content', () => {
  test('a catch stops a fling where it is and holds it; letting go stays there', () => {
    const clock = fakeClock();
    const engine = engineAt(clock);
    engine.layout(100_000, 1_000);
    const { at, time } = dragAt(engine, 2, 3, 16);
    engine.dragAxis('end', at, time);
    for (let i = 0; i < 10; i++) clock.advance(16);
    const there = engine.offset();
    expect(there).toBeGreaterThan(200);

    expect(engine.catch()).toBe(true);
    expect(clock.pending()).toBe(0);
    expect(engine.settled()).toBe(false);
    expect(engine.velocity()).toBe(0);
    clock.advance(500);
    expect(engine.offset()).toBe(there);
    // Still held: a second finger's press is a catch too.
    expect(engine.catch()).toBe(true);

    engine.release();
    expect(engine.settled()).toBe(true);
    expect(Math.abs(engine.offset() - there)).toBeLessThan(0.5);
    expect(clock.pending()).toBe(0);
    // Resting content is not caught.
    expect(engine.catch()).toBe(false);
  });

  test('a caught snap rail that is let go glides into its nearest slot', () => {
    const clock = fakeClock();
    const engine = engineAt(clock, 120);
    engine.layout(100_000, 1_000);
    const { at, time } = dragAt(engine, 2, 3, 16);
    engine.dragAxis('end', at, time);
    for (let i = 0; i < 5; i++) clock.advance(16);
    expect(engine.catch()).toBe(true);
    const there = engine.offset();
    engine.release();
    runToRest(clock);
    expect(engine.offset()).toBe(Math.round(there / 120) * 120);
  });

  test('a bounce caught out of bounds stays there, and a drag follows the rubber band from it', () => {
    const clock = fakeClock();
    const engine = engineAt(clock);
    engine.layout(1_000, 200); // max 800
    engine.dragAxis('start', 0, 0);
    engine.dragAxis('move', 150, 10);
    engine.dragAxis('cancel', 150, 10);
    // The return to the edge is under way; catch it near -30.
    let frames = 0;
    while (engine.offset() < -30 && frames++ < 200) clock.advance(4);
    const caught = engine.offset();
    expect(caught).toBeLessThan(-20);
    expect(engine.catch()).toBe(true);
    clock.advance(200);
    expect(engine.offset()).toBe(caught);

    // The drag starts where the finger is: nothing moves until it does, then
    // the stretch grows along the same rubber band.
    engine.dragAxis('start', 500, 300);
    expect(engine.offset()).toBeCloseTo(caught, 9);
    engine.dragAxis('move', 500, 316);
    expect(engine.offset()).toBeCloseTo(caught, 9);
    const raw = (-caught * 200) / (0.55 * (200 + caught));
    engine.dragAxis('move', 510, 332);
    expect(engine.offset()).toBeCloseTo(-rubberBandDistance(raw + 10, 200), 9);
    engine.dragAxis('move', 490, 348);
    expect(engine.offset()).toBeCloseTo(-rubberBandDistance(raw - 10, 200), 9);
    engine.dragAxis('end', 490, 400);
    runToRest(clock);
    expect(engine.offset()).toBe(0);
  });

  test('content caught out of bounds and let go returns to the edge', () => {
    const clock = fakeClock();
    const engine = engineAt(clock);
    engine.layout(1_000, 200);
    engine.dragAxis('start', 0, 0);
    engine.dragAxis('move', -1_000, 10);
    engine.dragAxis('cancel', -1_000, 10);
    clock.advance(16);
    expect(engine.catch()).toBe(true);
    expect(engine.offset()).toBeGreaterThan(800);
    engine.release();
    runToRest(clock);
    expect(engine.offset()).toBe(800);
    expect(engine.settled()).toBe(true);
  });
});

describe('the velocity tracker on its own', () => {
  test('runs on its own clock when the gesture has no times', () => {
    let time = 100;
    const tracker = createVelocityTracker({}, () => time);
    tracker.start(0, 0);
    time += 16;
    // A time given to a gesture on the tracker's clock is ignored: the
    // clocks never mix.
    tracker.move(0, 32, 99_999);
    expect(tracker.velocity('y')).toBeCloseTo(2, 6);
    time += 16;
    tracker.end(0, 64);
    expect(tracker.velocity('y')).toBeCloseTo(2, 6);
    expect(tracker.velocity('x')).toBe(0);
    expect(tracker.flings()).toBe(true);
  });

  test('a host clock without a time on a later sample treats it as the same instant', () => {
    const tracker = createVelocityTracker();
    tracker.start(0, 0, 1_000);
    tracker.move(10, 0, 1_010);
    tracker.move(30, 0);
    tracker.move(40, 0, 1_030);
    tracker.end(40, 0, 1_030);
    // 10 units in 10 ms, then 30 units in 20 ms: 1 and 1.5 units/ms.
    expect(tracker.velocity('x')).toBeCloseTo(0.75 * 1 + 0.25 * 1.1, 6);
  });
});

describe('nested gestures lock to one axis', () => {
  test('the dominant direction picks the axis', () => {
    expect(chooseDragAxis(20, 5)).toBe('x');
    expect(chooseDragAxis(5, 20)).toBe('y');
    expect(chooseDragAxis(AXIS_LOCK_SLOP, 0)).toBe('x');
    expect(chooseDragAxis(0, AXIS_LOCK_SLOP)).toBe('y');
    // Diagonal, outside the slop: horizontal wins the tie.
    expect(chooseDragAxis(8, 8)).toBe('x');
    // Below the slop the gesture has not locked yet.
    expect(chooseDragAxis(AXIS_LOCK_SLOP - 1, 0)).toBeUndefined();
    expect(chooseDragAxis(0, AXIS_LOCK_SLOP - 1)).toBeUndefined();
  });

  test('the innermost scroller on that axis wins; no match swallows', () => {
    // A horizontal rail inside a vertical page.
    expect(lockDragAxis(['x', 'y'], 40, 10)).toBe(0);
    expect(lockDragAxis(['x', 'y'], 10, 40)).toBe(1);
    // Same-axis nesting: the innermost scroller takes it (discouraged by the
    // HIG, but unambiguous).
    expect(lockDragAxis(['y', 'y'], 0, 40)).toBe(0);
    // A vertical drag with only a horizontal scroller: nothing moves.
    expect(lockDragAxis(['x'], 0, 40)).toBe(-1);
    // Nothing locks below the slop.
    expect(lockDragAxis(['x', 'y'], 4, 4)).toBe(-1);
    expect(lockDragAxis([], 40, 40)).toBe(-1);
  });
});
