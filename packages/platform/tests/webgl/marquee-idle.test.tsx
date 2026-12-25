// A scrolling MarqueeText waits `delay` (1000 ms by default) before every
// lap. Nothing moves in that pause, so the WebGL loop sleeps through it on one
// timer instead of running a frame every vsync (CLAUDE.md rule 5).
import { ElementNode } from '@solid-multiplatform/platform';
import { MarqueeText } from '@solid-multiplatform/platform/primitives';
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
  let lap = { duration: 0, delay: 0 };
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
    expect(lap.delay).toBe(1000);
    expect(lap.duration).toBeGreaterThan(0);
    expect(lap.duration).toBeLessThan(600);
    // The first of the two texts that scroll, where it is drawn: `text.x`
    // reads the looping run's resting value, not the frame's
    // (core-engine-04, flipped in layout-u01).
    const text = tile.children[0] as ElementNode;
    const drawnX = () => (text.lng as unknown as { x: number }).x;
    // The first lap plays from 1000 ms to 1000 ms + duration; the second
    // waits from there for another 1000 ms.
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
