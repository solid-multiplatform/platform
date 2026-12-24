// Contract tests: the user's reduced-motion preference.
//
// One place decides: `ElementNode.animate()` for a direct animation (and so
// `chain()`, `FadeInOut`, `Marquee` and `transition()` from `/motion`), and
// `Config.animationsEnabled` for the `transition` prop. With the preference
// on, nothing reaches the backend's animation engine.
import * as v from 'vitest';
import * as lng from '@solid-multiplatform/platform';
import { FadeInOut, Marquee } from '@solid-multiplatform/platform/primitives';
import { createSignal } from 'solid-js';
import { renderer } from './setup.js';
import { transition } from '../src/sdk/motion.js';
import { updateViewport, viewport } from '../src/sdk/viewport.js';

/** What the backend was asked to animate, by either of its two entries. */
let animateProp: v.MockInstance<lng.DOMNode['animateProp']>;
let animated: number;
const countAnimate = (el: lng.ElementNode) => {
  const node = el.lng as lng.DOMNode;
  const animate = node.animate;
  node.animate = function (...args) {
    animated++;
    return animate.apply(this, args);
  };
};

v.beforeEach(() => {
  animated = 0;
  animateProp = v.vi.spyOn(lng.DOMNode.prototype, 'animateProp');
  updateViewport({ ...viewport(), reducedMotion: true });
});
v.afterEach(() => {
  updateViewport({ ...viewport(), reducedMotion: false });
  v.vi.restoreAllMocks();
});

v.describe('reduced motion', () => {
  v.it(
    'animate() lands at start(), not before, and counts as stopped',
    async () => {
      let el!: lng.ElementNode;
      const dispose = renderer.render(() => (
        <view ref={el} x={10} alpha={1} width={10} height={10} />
      ));
      countAnimate(el);

      const controller = el.animate({ x: 100, alpha: 0.5 }, { duration: 500 });
      v.expect(el.x).toBe(10);
      controller.start();
      v.expect([el.x, el.alpha]).toEqual([100, 0.5]);
      v.expect(controller.state).toBe('stopped');
      v.expect(controller.velocity).toBe(0);
      await controller.waitUntilStopped();
      controller.start();
      controller.restore();
      v.expect([el.x, el.alpha]).toEqual([10, 1]);
      v.expect(animated).toBe(0);
      dispose();
    },
  );

  v.it('a loop and a reversing animation move nothing', () => {
    let el!: lng.ElementNode;
    const dispose = renderer.render(() => (
      <view ref={el} x={10} width={10} height={10} />
    ));
    countAnimate(el);
    el.animate({ x: 100 }, { duration: 500, loop: true }).start();
    el.animate({ x: 100 }, { duration: 500, stopMethod: 'reverse' }).start();
    v.expect(el.x).toBe(10);
    v.expect(animated).toBe(0);
    dispose();
  });

  v.it('chain() lands every step in order', async () => {
    let el!: lng.ElementNode;
    const dispose = renderer.render(() => (
      <view ref={el} x={0} y={0} width={10} height={10} />
    ));
    countAnimate(el);
    await el
      .chain({ x: 50, y: 100 }, { duration: 400 })
      .chain({ x: 250 })
      .start();
    v.expect([el.x, el.y]).toEqual([250, 100]);
    v.expect(animated).toBe(0);
    dispose();
  });

  v.it('the transition prop writes at once', () => {
    let el!: lng.ElementNode;
    const dispose = renderer.render(() => (
      <view ref={el} x={0} width={10} height={10} transition={{ x: true }} />
    ));
    el.x = 80;
    v.expect(el.x).toBe(80);
    v.expect(animateProp).not.toHaveBeenCalled();
    dispose();
  });

  v.it('transition() from /motion lands', () => {
    let el!: lng.ElementNode;
    const dispose = renderer.render(() => (
      <view ref={el} x={0} alpha={1} width={10} height={10} />
    ));
    countAnimate(el);
    transition(el, { x: 40, alpha: 0.25 }, { duration: 300 });
    v.expect([el.x, el.alpha]).toEqual([40, 0.25]);
    v.expect(animated).toBe(0);
    dispose();
  });

  v.it('FadeInOut shows and hides without a fade', async () => {
    const [shown, setShown] = createSignal(false);
    let parent!: lng.ElementNode;
    const dispose = renderer.render(() => (
      <view ref={parent}>
        <FadeInOut when={shown()} width={10} height={10} />
      </view>
    ));
    setShown(true);
    await v.vi.waitFor(() => v.expect(parent.children.length).toBe(1));
    const child = parent.children[0] as lng.ElementNode;
    // There at once: a fade would still be near 0.
    v.expect(child.alpha).toBe(1);
    setShown(false);
    await v.vi.waitFor(() => v.expect(parent.children.length).toBe(0));
    dispose();
  });

  v.it('Marquee does not scroll', async () => {
    const dispose = renderer.render(() => (
      <Marquee width={100} marquee textProps={{ fontSize: 28 }}>
        A text far too long for a hundred units of width, which would scroll.
      </Marquee>
    ));
    const texts = () =>
      (lng.rootNode.children.at(-1) as lng.ElementNode).children.filter(
        (child): child is lng.ElementNode => lng.isElementNode(child),
      );
    await v.vi.waitFor(() => v.expect(texts().length).toBeGreaterThan(0));
    // Report a width, as a loaded text does: that is what starts the scroll.
    for (const text of texts()) {
      countAnimate(text);
      text.width = 900;
      (
        text.onEvent as { loaded?: (el: lng.ElementNode) => void } | undefined
      )?.loaded?.(text);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
    v.expect(animated).toBe(0);
    for (const text of texts()) v.expect(text.x ?? 0).toBeLessThanOrEqual(1000);
    dispose();
  });
});

v.describe('without the preference, the same calls animate', () => {
  v.beforeEach(() => {
    updateViewport({ ...viewport(), reducedMotion: false });
  });

  v.it('animate() and transition() reach the backend', () => {
    let el!: lng.ElementNode;
    const dispose = renderer.render(() => (
      <view ref={el} x={10} alpha={1} width={10} height={10} />
    ));
    countAnimate(el);
    const controller = el.animate({ x: 100 }, { duration: 500 }).start();
    // The element reads the run's end value at once; the backend animates.
    v.expect(el.x).toBe(100);
    v.expect((el.lng as unknown as { x: number }).x).toBe(10);
    v.expect(animated).toBe(1);
    // Stopped, the prop stays where the run left it, and so does the read.
    controller.stop();
    v.expect(el.x).toBe((el.lng as unknown as { x: number }).x);
    const stop = transition(el, { alpha: 0.25 }, { duration: 300 });
    v.expect(animated).toBe(2);
    stop();
    dispose();
  });
});
