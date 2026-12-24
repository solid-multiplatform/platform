// The scroll engine delegates flings, glides and bounces to the renderer.
// Compare its animation paths against the stepped engine on a fake clock.
import { describe, expect, test } from 'vitest';
import { createScrollEngine, type ScrollDriver } from '../src/sdk/scroll.js';

function fakeClock() {
  let time = 0;
  let next = 1;
  let requested = 0;
  const frames = new Map<number, () => void>();
  return {
    now: () => time,
    raf: (callback: () => void) => {
      const id = next++;
      requested++;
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
    requested: () => requested,
  };
}

interface Run {
  from: number;
  to: number;
  duration: number;
  role: string;
  began: number;
  stopped: boolean;
  /** The offset the animation shows `ms` after it began. */
  at(ms: number): number;
  /** Ends the run on its target, as the renderer does. */
  finish(): Promise<void>;
}

/** A driver that records its runs; `position` is where the content is. */
function fakeDriver(clock: ReturnType<typeof fakeClock>) {
  const runs: Run[] = [];
  const state = { position: 0, runs };
  const driver: ScrollDriver = {
    animate(to, duration, easing, role) {
      const from = state.position;
      let resolve!: () => void;
      const done = new Promise<void>((r) => (resolve = r));
      const run: Run = {
        from,
        to,
        duration,
        role,
        began: clock.now(),
        stopped: false,
        at: (ms) => from + (to - from) * easing(Math.min(1, ms / duration)),
        async finish() {
          state.position = to;
          resolve();
          await done;
          await Promise.resolve();
        },
      };
      runs.push(run);
      return {
        stop() {
          run.stopped = true;
          state.position = run.at(clock.now() - run.began);
          resolve();
          return this;
        },
        waitUntilStopped: () => done,
      };
    },
    read: () => state.position,
  };
  return { driver, state };
}

/** A driven engine and its stepped twin, on clocks that move together. */
function pair(content: number, visible: number, snap?: number) {
  const clock = fakeClock();
  const twinClock = fakeClock();
  const { driver, state } = fakeDriver(clock);
  let settles = 0;
  const driven = createScrollEngine({
    axis: 'x',
    snap,
    driver,
    // As the touch binding does: the engine's own writes move the content.
    onOffset: (value) => (state.position = value),
    onSettle: () => settles++,
    now: clock.now,
    raf: clock.raf,
    cancelRaf: clock.cancelRaf,
  });
  const twin = createScrollEngine({
    axis: 'x',
    snap,
    now: twinClock.now,
    raf: twinClock.raf,
    cancelRaf: twinClock.cancelRaf,
  });
  driven.layout(content, visible);
  twin.layout(content, visible);
  const advance = (ms: number) => {
    clock.advance(ms);
    twinClock.advance(ms);
  };
  /** A drag of `distance` in three moves 16 ms apart, then release. */
  const fling = (distance: number) => {
    for (const engine of [driven, twin]) engine.dragAxis('start', 0);
    for (let i = 1; i <= 3; i++) {
      advance(16);
      for (const engine of [driven, twin])
        engine.dragAxis('move', (-distance * i) / 3);
    }
    for (const engine of [driven, twin]) engine.dragAxis('end', -distance);
  };
  return {
    clock,
    twinClock,
    driven,
    twin,
    state,
    advance,
    fling,
    settles: () => settles,
  };
}

describe('scroll engine with a driver', () => {
  test('a fling is one animation on the path the engine steps, and no frame', async () => {
    const p = pair(10_000, 1_000);
    p.fling(120);
    const requested = p.clock.requested();
    expect(p.state.runs).toHaveLength(1);
    const run = p.state.runs[0]!;
    // The fling continues the user's gesture: it keeps its motion under
    // Reduced Motion.
    expect(run.role).toBe('gesture');
    expect(p.driven.settled()).toBe(false);

    // Frame by frame, the animation is where the stepped engine is.
    let frames = 0;
    while (p.twinClock.pending() > 0 && frames++ < 1000) {
      p.advance(16);
      const elapsed = p.clock.now() - run.began;
      if (elapsed < run.duration)
        expect(Math.abs(run.at(elapsed) - p.twin.offset())).toBeLessThan(0.5);
    }
    expect(frames).toBeGreaterThan(30);
    expect(run.to).toBe(p.twin.offset());
    // The stepped engine stops on the first frame past the same moment.
    expect(Math.abs(frames * 16 - run.duration)).toBeLessThan(17);

    // The engine asked for no frame, and wrote its offset only at the end.
    expect(p.clock.requested()).toBe(requested);
    expect(p.clock.pending()).toBe(0);
    expect(p.driven.offset()).toBe(run.from);
    await run.finish();
    expect(p.driven.offset()).toBe(run.to);
    expect(p.driven.settled()).toBe(true);
    expect(p.settles()).toBe(1);
  });

  test('velocity() follows the decay while the driver flies', () => {
    const p = pair(10_000, 1_000);
    p.fling(120);
    for (let i = 0; i < 20; i++) {
      p.advance(16);
      expect(p.driven.velocity()).toBeCloseTo(p.twin.velocity(), 6);
    }
  });

  test('a snap fling lands on the slot the stepped engine lands on', async () => {
    const p = pair(10_000, 1_000, 220);
    p.fling(120);
    expect(p.state.runs).toHaveLength(1);
    const run = p.state.runs[0]!;
    let frames = 0;
    while (p.twinClock.pending() > 0 && frames++ < 1000) p.advance(16);
    expect(run.to).toBe(p.twin.offset());
    expect(run.to % 220).toBe(0);
    await run.finish();
    expect(p.driven.offset()).toBe(run.to);
  });

  test('a fling that meets an edge flies to it, then bounces as the stepped one does', async () => {
    // 200 units of travel before the end.
    const p = pair(1_200, 1_000);
    p.fling(150);
    expect(p.state.runs).toHaveLength(1);
    const run = p.state.runs[0]!;
    expect(run.to).toBe(200);

    // To the edge the two agree; the twin crosses it inside one frame.
    while (p.clock.now() - run.began + 16 < run.duration) {
      p.advance(16);
      const elapsed = p.clock.now() - run.began;
      expect(Math.abs(run.at(elapsed) - p.twin.offset())).toBeLessThan(0.5);
    }
    p.advance(16);
    const speedAtEdge = p.twin.velocity();
    expect(p.twin.offset()).toBe(200);

    // The bounce starts with the edge velocity and goes out to the peak.
    await run.finish();
    expect(p.driven.offset()).toBe(200);
    expect(p.driven.velocity()).toBeCloseTo(speedAtEdge, 3);
    const outward = p.state.runs[1]!;
    expect(outward.from).toBe(200);
    expect(outward.to).toBeGreaterThan(201);

    let frames = 0;
    let twinPeak = 200;
    while (p.twinClock.pending() > 0 && frames++ < 1000) {
      p.twinClock.advance(16);
      twinPeak = Math.max(twinPeak, p.twin.offset());
    }
    expect(Math.abs(outward.to - twinPeak)).toBeLessThan(1);
    p.clock.advance(outward.duration);
    const speedAtPeak = p.driven.velocity();
    await outward.finish();
    const back = p.state.runs[2]!;
    expect(back.from).toBe(outward.to);
    expect(back.to).toBe(200);
    expect([outward.role, back.role]).toEqual(['gesture', 'gesture']);
    expect(p.driven.velocity()).toBeCloseTo(speedAtPeak, 6);
    await back.finish();
    expect(p.driven.offset()).toBe(200);
    expect(p.twin.offset()).toBe(200);
    expect(p.driven.settled()).toBe(true);
    expect(p.state.runs).toHaveLength(3);
    expect(p.clock.requested()).toBe(0);
    expect(p.settles()).toBe(1);
  });

  test('cancelled overscroll returns along the same curve in one animation', async () => {
    const p = pair(1_200, 1_000);
    for (const engine of [p.driven, p.twin]) {
      engine.dragAxis('start', 0);
      engine.dragAxis('move', 150);
      engine.dragAxis('cancel', 150);
    }
    expect(p.state.runs).toHaveLength(1);
    const run = p.state.runs[0]!;
    expect(run.from).toBeLessThan(0);
    expect(run.to).toBe(0);
    for (const dt of [13, 24, 16, 32, 8, 16]) {
      p.advance(dt);
      expect(run.at(p.clock.now() - run.began)).toBeCloseTo(p.twin.offset(), 6);
    }
    await run.finish();
    expect(p.driven.offset()).toBe(0);
    expect(p.driven.settled()).toBe(true);
    expect(p.clock.requested()).toBe(0);
  });

  test('an inward fling from overscroll decelerates into bounds without frames', async () => {
    const p = pair(10_000, 1_000);
    for (const engine of [p.driven, p.twin]) engine.dragAxis('start', 0);
    for (const [dt, position] of [
      [40, 100],
      [16, 80],
      [16, 60],
      [16, 40],
    ]) {
      p.advance(dt!);
      for (const engine of [p.driven, p.twin])
        engine.dragAxis('move', position!);
    }
    for (const engine of [p.driven, p.twin]) engine.dragAxis('end', 40);
    expect(p.state.runs).toHaveLength(1);
    const run = p.state.runs[0]!;
    expect(run.from).toBeLessThan(0);
    for (let elapsed = 16; elapsed < run.duration; elapsed += 16) {
      p.advance(16);
      expect(Math.abs(run.at(elapsed) - p.twin.offset())).toBeLessThan(0.5);
    }
    p.advance(16);
    await run.finish();
    expect(p.driven.offset()).toBe(p.twin.offset());
    expect(p.driven.offset()).toBeGreaterThan(0);
    expect(p.clock.requested()).toBe(0);
  });

  test('a finger can interrupt the outward leg without starting the return', async () => {
    const p = pair(1_200, 1_000);
    p.fling(150);
    await p.state.runs[0]!.finish();
    const outward = p.state.runs[1]!;
    p.clock.advance(outward.duration / 2);
    p.driven.dragAxis('start', 0);
    await Promise.resolve();
    expect(p.driven.offset()).toBeCloseTo(outward.at(outward.duration / 2), 6);
    expect(p.state.runs).toHaveLength(2);
    expect(p.clock.requested()).toBe(0);
    expect(p.settles()).toBe(0);
  });

  test('to() with a duration is one animation that ends when the stepped glide does', async () => {
    const p = pair(10_000, 1_000);
    p.driven.to(600, 180);
    p.twin.to(600, 180);
    expect(p.state.runs).toHaveLength(1);
    const run = p.state.runs[0]!;
    expect(run.to).toBe(600);
    // A programmatic scroll follows the motion policy.
    expect(run.role).toBe('scroll');
    expect(p.clock.pending()).toBe(0);
    let frames = 0;
    while (p.twinClock.pending() > 0 && frames++ < 1000) {
      p.advance(16);
      const elapsed = p.clock.now() - run.began;
      if (elapsed < run.duration)
        expect(Math.abs(run.at(elapsed) - p.twin.offset())).toBeLessThan(0.5);
    }
    expect(Math.abs(frames * 16 - run.duration)).toBeLessThan(17);
    await run.finish();
    expect(p.driven.offset()).toBe(600);
    expect(p.settles()).toBe(1);
  });

  test('a finger takes the content where it is, and stops the animation', () => {
    const p = pair(10_000, 1_000);
    p.fling(120);
    const run = p.state.runs[0]!;
    p.advance(160);
    const there = run.at(160);
    p.driven.dragAxis('start', 0);
    expect(run.stopped).toBe(true);
    expect(p.driven.offset()).toBeCloseTo(there, 6);
    expect(p.driven.velocity()).toBe(0);
    // A drag from there moves from there.
    p.driven.dragAxis('move', -10);
    expect(p.driven.offset()).toBeCloseTo(there + 10, 6);
    p.driven.dragAxis('cancel', -10);
  });

  test('a glide takes a fling over from where the content is', async () => {
    const p = pair(10_000, 1_000);
    p.fling(120);
    const first = p.state.runs[0]!;
    p.advance(160);
    p.driven.to(0, 180);
    expect(first.stopped).toBe(true);
    expect(p.state.runs).toHaveLength(2);
    const second = p.state.runs[1]!;
    expect(second.from).toBeCloseTo(first.at(160), 6);
    expect(second.to).toBe(0);
    // The fling that was stopped does not settle the engine when it ends.
    await Promise.resolve();
    expect(p.driven.settled()).toBe(false);
    await second.finish();
    expect(p.driven.offset()).toBe(0);
    expect(p.settles()).toBe(1);
  });

  test('focus reveal during a fling uses the current renderer offset', async () => {
    const p = pair(10_000, 1_000);
    p.fling(120);
    const fling = p.state.runs[0]!;
    p.advance(200);
    const current = fling.at(200);
    p.state.position = current;
    expect(current).toBeGreaterThan(300);
    expect(p.driven.offset()).toBe(fling.from);

    p.driven.reveal(current + 900, current + 950, 1_000, 180);
    expect(p.state.runs).toHaveLength(1);
    expect(fling.stopped).toBe(false);
    expect(p.driven.offset()).toBe(fling.from);

    p.driven.reveal(200, 250, 1_000, 180);
    expect(fling.stopped).toBe(true);
    expect(p.state.runs).toHaveLength(2);
    const reveal = p.state.runs[1]!;
    expect(reveal.from).toBeCloseTo(current, 6);
    expect(reveal.to).toBe(200);
    await reveal.finish();
    expect(p.driven.offset()).toBe(200);
    expect(p.clock.requested()).toBe(0);
  });

  test('content that shrinks under a flight stops it inside the new bounds', () => {
    const p = pair(10_000, 1_000);
    p.fling(120);
    const run = p.state.runs[0]!;
    expect(run.to).toBeGreaterThan(50);
    p.advance(32);
    // The content is now only 20 units longer than the view.
    p.driven.layout(1_020, 1_000);
    expect(run.stopped).toBe(true);
    expect(p.driven.offset()).toBeLessThanOrEqual(20);
    expect(p.driven.settled()).toBe(true);
  });

  test('a slot glide after a release is part of the gesture', async () => {
    const p = pair(10_000, 1_000, 220);
    for (const engine of [p.driven, p.twin]) {
      engine.dragAxis('start', 0, 0);
      engine.dragAxis('move', -100, 16);
      // Held still for 100 ms: no fling, a glide into the slot at 220.
      engine.dragAxis('end', -100, 116);
    }
    expect(p.state.runs).toHaveLength(1);
    const glide = p.state.runs[0]!;
    expect(glide.to).toBe(0);
    expect(glide.role).toBe('gesture');
    await glide.finish();
    expect(p.driven.offset()).toBe(0);
  });
});
