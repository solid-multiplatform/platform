// Contract tests: the user's reduced-motion preference.
//
// One place decides: `ElementNode.animate()` for a direct animation (and so
// `chain()`, `FadeInOut`, `Marquee` and `transition()` from `/motion`), and
// `Config.animationsEnabled` for the `transition` prop. With the preference
// on, nothing reaches the backend's animation engine.
import * as v from 'vitest';
import * as lng from '@solid-multiplatform/platform';
import {
  Column,
  FadeInOut,
  Marquee,
} from '@solid-multiplatform/platform/primitives';
import { createSignal } from 'solid-js';
import { renderer } from './setup.js';
import { transition } from '../src/sdk/motion.js';
import { createScenePointer, type ScenePointer } from '../src/sdk/input.js';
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

v.describe('reduced motion keeps the motion of a gesture', () => {
  // UIScrollView's deceleration and bounce do not change with Reduce Motion,
  // and Android's OverScroller ignores the animator scale: momentum and the
  // rubber-band return continue the user's own gesture.
  v.beforeEach(() => lng.setCapabilities('android'));
  v.afterEach(() => {
    v.vi.useRealTimers();
    lng.resetCapabilities();
  });

  async function mountPage() {
    let app!: lng.ElementNode;
    let column!: lng.ElementNode;
    let pointer!: ScenePointer;
    const dispose = renderer.render(() => {
      const tree = (
        <view ref={app} width={800} height={600}>
          <view width={400} height={300} clipping>
            <Column ref={column} scroll="touch" gap={0} width={400}>
              {Array.from({ length: 10 }, () => (
                <view width={400} height={100} />
              ))}
            </Column>
          </view>
        </view>
      );
      pointer = createScenePointer(app);
      return tree;
    }) as unknown as () => void;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    // What the column's backend node is asked to animate, and how.
    const runs: lng.AnimationSettings[] = [];
    const node = column.lng as lng.DOMNode;
    const animate = node.animate;
    node.animate = function (props, settings) {
      runs.push({ ...settings });
      return animate.call(this, props, settings);
    };
    // A frame the DOM backend asked for on the real clock runs first: it
    // asks for one frame at a time.
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => resolve()),
    );
    v.vi.useFakeTimers({
      toFake: [
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'requestAnimationFrame',
        'cancelAnimationFrame',
        'performance',
      ],
    });
    return {
      column,
      pointer,
      runs,
      dispose() {
        v.vi.useRealTimers();
        pointer.dispose();
        dispose();
      },
    };
  }

  const tick = (ms: number) => v.vi.advanceTimersByTimeAsync(ms);
  // Where the backend draws the column this frame. `column.y` reads the
  // value a running animation lands on (core-engine-04, flipped in
  // layout-u01), so a read mid-run goes to the backend node.
  const drawnY = (node: lng.ElementNode) => (node.lng as { y: number }).y;
  async function untilRest() {
    for (let i = 0; i < 500 && v.vi.getTimerCount() > 0; i++) await tick(16);
    v.expect(v.vi.getTimerCount()).toBe(0);
  }

  v.it('a fling is one gesture run with a duration, not a jump', async () => {
    const m = await mountPage();
    try {
      // 1 unit/ms upwards, on the host's clock.
      const at = (y: number) => ({ x: 100, y, time: performance.now() });
      m.pointer.down(1, at(250));
      for (const y of [234, 218, 202]) {
        await tick(16);
        m.pointer.move(1, at(y));
      }
      m.pointer.up(1, at(202));
      const released = -drawnY(m.column);
      v.expect(m.runs).toHaveLength(1);
      v.expect(m.runs[0]!.role).toBe('gesture');
      v.expect(m.runs[0]!.duration).toBeGreaterThan(0);
      // Moving, not landed: part of the way after 100 ms.
      await tick(100);
      v.expect(-drawnY(m.column)).toBeGreaterThan(released + 20);
      await untilRest();
      v.expect(-m.column.y).toBeGreaterThan(released + 300);
      v.expect(m.runs).toHaveLength(1);
    } finally {
      m.dispose();
    }
  });

  v.it('the rubber band returns to the edge as a gesture run', async () => {
    const m = await mountPage();
    try {
      const at = (y: number) => ({ x: 100, y, time: performance.now() });
      m.pointer.down(1, at(100));
      await tick(16);
      m.pointer.move(1, at(120));
      await tick(16);
      m.pointer.move(1, at(220));
      const pulled = m.column.y;
      v.expect(pulled).toBeGreaterThan(30);
      // Held still, then lifted: no fling, the bounce back.
      await tick(100);
      m.pointer.up(1, at(220));
      v.expect(m.runs).toHaveLength(1);
      v.expect(m.runs[0]!.role).toBe('gesture');
      v.expect(m.runs[0]!.duration).toBeGreaterThan(0);
      await tick(48);
      v.expect(drawnY(m.column)).toBeGreaterThan(0);
      v.expect(drawnY(m.column)).toBeLessThan(pulled);
      await untilRest();
      v.expect(m.column.y).toBe(0);
    } finally {
      m.dispose();
    }
  });

  v.it('a ui run still lands; only a gesture run reaches the backend', () => {
    let el!: lng.ElementNode;
    const dispose = renderer.render(() => (
      <view ref={el} x={10} width={10} height={10} />
    ));
    countAnimate(el);
    el.animate({ x: 100 }, { duration: 500, role: 'ui' }).start();
    v.expect(el.x).toBe(100);
    v.expect(animated).toBe(0);
    const run = el.animate({ x: 300 }, { duration: 500, role: 'gesture' });
    run.start();
    // The element reads where the gesture run lands; the backend starts
    // from where the ui run landed (core-engine-04, flipped in layout-u01).
    v.expect(el.x).toBe(300);
    v.expect((el.lng as unknown as { x: number }).x).toBe(100);
    v.expect(animated).toBe(1);
    run.stop();
    dispose();
  });
});
