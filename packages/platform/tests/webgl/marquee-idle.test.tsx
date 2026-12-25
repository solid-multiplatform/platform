// A scrolling MarqueeText waits `delay` (the marquee token's hold, 1500 ms
// by default) before every lap. Nothing moves in that pause, so the WebGL
// loop sleeps through it on one timer instead of running a frame every vsync
// (CLAUDE.md rule 5). After its cycles it stops, and a focused tile draws
// nothing more.
import { ElementNode } from '@solid-multiplatform/platform';
import { MarqueeText } from '@solid-multiplatform/platform/primitives';
import { motion } from '@solid-multiplatform/platform/motion';
import { expect, test } from 'vitest';
import { frameCount, render, settle } from './setup';

// Every animation frame anyone on the page asks for.
let requested = 0;
const raf = window.requestAnimationFrame.bind(window);
window.requestAnimationFrame = (callback) => {
  requested++;
  return raf(callback);
};

const sleepUntil = (time: number) =>
  new Promise<void>((resolve) =>
    setTimeout(resolve, Math.max(0, time - performance.now())),
  );

/** How far inside the pause the count opens and closes, in ms. */
const MARGIN = 150;

test('a scrolling MarqueeText runs no frames in the pause before a lap', async () => {
  // The time the marquee starts its two animations, and their settings.
  const animate = ElementNode.prototype.animate;
  let started = -1;
  let lap = { duration: 0, delay: 0, repeat: 0, repeatDelay: 0 };
  ElementNode.prototype.animate = function (
    this: ElementNode,
    props,
    settings,
  ) {
    if (started < 0 && settings !== undefined) {
      started = performance.now();
      lap = settings as typeof lap;
    }
    return animate.call(this, props, settings);
  } as typeof animate;
  let tile!: ElementNode;
  const dispose = render(() => (
    <view ref={tile} width={300} height={40} clipping>
      <MarqueeText clipWidth={300} marquee speed={4000}>
        A title far too long for its tile, so the marquee scrolls it
      </MarqueeText>
    </view>
  ));
  try {
    await settle();
    await expect.poll(() => started).toBeGreaterThan(0);
    expect(lap.delay).toBe(motion().marquee.hold);
    // Laps are the plays of one bounded run, each after the same hold.
    expect(lap.repeat).toBe(motion().marquee.cycles);
    expect(lap.repeatDelay).toBe(lap.delay);
    expect(lap.duration).toBeGreaterThan(0);
    expect(lap.duration).toBeLessThan(600);
    // The first of the two texts that scroll, where it is drawn: `text.x`
    // reads where the run lands, not the frame's value (core-engine-04,
    // flipped in layout-u01).
    const text = tile.children[0] as ElementNode;
    const drawnX = () => (text.lng as unknown as { x: number }).x;
    // The first lap plays from the hold to the hold + duration; the second
    // waits from there for another hold.
    const pause = started + lap.delay + lap.duration;
    await sleepUntil(pause + MARGIN);
    const opened = performance.now();
    const frames = requested;
    const drawn = frameCount();
    const x = drawnX();
    await sleepUntil(pause + lap.delay - MARGIN);
    const closed = performance.now();
    // Taken only where the count fell inside the pause.
    expect(opened).toBeLessThan(pause + 2 * MARGIN);
    expect(closed).toBeLessThan(pause + lap.delay);
    expect(requested - frames).toBeLessThanOrEqual(2);
    expect(frameCount() - drawn).toBeLessThanOrEqual(2);
    expect(drawnX()).toBe(x);
    // The second lap plays after it.
    await expect.poll(drawnX, { timeout: 2 * lap.delay }).not.toBe(x);
  } finally {
    ElementNode.prototype.animate = animate;
    dispose();
  }
});

test('a focused MarqueeText scrolls its cycles, then rests ellipsized and draws nothing', async () => {
  const animate = ElementNode.prototype.animate;
  const runs: { settings: Record<string, unknown>; at: number }[] = [];
  const controllers: ReturnType<typeof animate>[] = [];
  ElementNode.prototype.animate = function (
    this: ElementNode,
    props,
    settings,
  ) {
    const controller = animate.call(this, props, settings);
    if (settings !== undefined) {
      runs.push({
        settings: settings as Record<string, unknown>,
        at: performance.now(),
      });
      controllers.push(controller);
    }
    return controller;
  } as typeof animate;
  let tile!: ElementNode;
  const hold = 80;
  const dispose = render(() => (
    <view ref={tile} width={300} height={40} clipping>
      <MarqueeText clipWidth={300} marquee speed={8000} delay={hold}>
        A title far too long for its tile, so the marquee scrolls it
      </MarqueeText>
    </view>
  ));
  try {
    await settle();
    await expect.poll(() => runs.length).toBe(2);
    const { settings, at } = runs[0]!;
    expect(settings.loop).toBeFalsy();
    expect(settings.repeat).toBe(motion().marquee.cycles);
    expect(settings.delay).toBe(hold);
    expect(settings.repeatDelay).toBe(hold);
    await Promise.all(controllers.map((run) => run.waitUntilStopped()));
    // Every cycle played, each after its hold.
    const cycles = motion().marquee.cycles;
    const lap = settings.duration as number;
    expect(performance.now() - at).toBeGreaterThanOrEqual(
      cycles * (lap + hold) - 2 * 17,
    );
    await settle();
    // At rest: the scrolling pair is hidden, the ellipsized text shows.
    const [first, second, contained] = tile.children as ElementNode[];
    expect(first!.hidden).toBe(true);
    expect(second!.hidden).toBe(true);
    expect(contained!.hidden).toBeFalsy();
    for (const run of controllers) expect(run.state).toBe('stopped');
    // Still focused (`marquee` stays true), and nothing more is drawn.
    const drawn = frameCount();
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
    expect(frameCount()).toBe(drawn);
    expect(runs).toHaveLength(2);
  } finally {
    ElementNode.prototype.animate = animate;
    dispose();
  }
});
