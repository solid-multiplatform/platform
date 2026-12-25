// Contract tests: the user's reduced-motion preference.
//
// The HIG (Accessibility, "Motion"): replace movement with fades, and keep
// motion that tracks people's gestures. One gate decides
// (core/motion/policy.ts) for `ElementNode.animate()` (and so `chain()`,
// `Presence`, `Marquee`) and the `transition` prop: props that move land,
// alpha and colours fade with the reducedFade token, focus scrolling (role
// `scroll`) and gesture runs (role `gesture`) run as they would.
//
// The preference comes in as it does on a device: from the host's
// `preferences` service, through `bindPreferences` (mountApp's binding).
// Before, these tests published it in the viewport, which no longer sets it.
import * as v from 'vitest';
import * as lng from '@solid-multiplatform/platform';
import {
  Column,
  Marquee,
  Presence,
  Row,
} from '@solid-multiplatform/platform/primitives';
import { createSignal } from 'solid-js';
import { renderer } from './setup.js';
import { createScenePointer, type ScenePointer } from '../src/sdk/input.js';
import { motion, resetMotion, setMotion } from '../src/core/motion/tokens.js';
import { ScreenTransition } from '../src/primitives/ScreenTransition.jsx';
import { updateViewport, viewport } from '../src/sdk/viewport.js';
import { wantsReducedMotion } from '../src/sdk/preferences.js';
import { fakePreferences, type FakePreferences } from './fake-preferences.js';

/** What the backend was asked to animate, by either of its two entries. */
let animateProp: v.MockInstance<lng.DOMNode['animateProp']>;
let animated: Parameters<lng.DOMNode['animate']>[];
const countAnimate = (el: lng.ElementNode) => {
  const node = el.lng as lng.DOMNode;
  const animate = node.animate;
  node.animate = function (...args) {
    animated.push(args);
    return animate.apply(this, args);
  };
};

const reducedFade = () => {
  const fade = motion().reducedFade;
  return { duration: fade.duration, easing: fade.easing };
};

/** The runs a test started: by animate() and by a transition. */
let started: ReturnType<lng.ElementNode['animate']>[];
/** The host's preferences service, reporting Reduce Motion. */
let system: FakePreferences;

v.beforeEach(() => {
  animated = [];
  started = [];
  const prop = lng.DOMNode.prototype.animateProp;
  animateProp = v.vi
    .spyOn(lng.DOMNode.prototype, 'animateProp')
    .mockImplementation(function (this: lng.DOMNode, ...args) {
      const run = prop.apply(this, args);
      started.push(run);
      return run;
    });
  const animate = lng.ElementNode.prototype.animate;
  v.vi.spyOn(lng.ElementNode.prototype, 'animate').mockImplementation(function (
    this: lng.ElementNode,
    ...args
  ) {
    const run = animate.apply(this, args);
    started.push(run);
    return run;
  });
  system = fakePreferences({ reducedMotion: true });
});
v.afterEach(() => {
  // Fades and scrolls run under Reduced Motion now. One a test leaves
  // running (a disposed node is destroyed only after the file) keeps the
  // backend's frame on the real clock, where the fake clock of the gesture
  // cases below never reaches it: stop them.
  for (const run of started) if (run.state === 'running') run.stop();
  system.set({ reducedMotion: false });
  system.dispose();
  resetMotion();
  v.vi.restoreAllMocks();
});

v.describe('reduced motion', () => {
  v.it('the app switch stays the app switch', () => {
    // Reduced Motion is the policy's other input; it does not turn
    // Config.animationsEnabled off.
    v.expect(lng.Config.animationsEnabled).toBe(true);
  });

  v.it(
    'animate(): what moves lands at start(), alpha fades, the run counts until the fade ends',
    async () => {
      let el!: lng.ElementNode;
      const dispose = renderer.render(() => (
        <view ref={el} x={10} alpha={1} width={10} height={10} />
      ));
      countAnimate(el);

      const controller = el.animate({ x: 100, alpha: 0.5 }, { duration: 500 });
      v.expect(el.x).toBe(10);
      controller.start();
      v.expect(el.lng.x).toBe(100);
      v.expect(animated).toHaveLength(1);
      v.expect(animated[0]![0]).toEqual({ alpha: 0.5 });
      v.expect(animated[0]![1]).toMatchObject(reducedFade());
      await controller.waitUntilStopped();
      v.expect(el.lng.alpha).toBe(0.5);
      controller.restore();
      v.expect([el.lng.x, el.lng.alpha]).toEqual([10, 1]);
      dispose();
    },
  );

  v.it('a move with no fade lands and counts as stopped', async () => {
    let el!: lng.ElementNode;
    const dispose = renderer.render(() => (
      <view ref={el} x={10} width={10} height={10} />
    ));
    countAnimate(el);
    const controller = el.animate({ x: 100, scale: 2 }, { duration: 500 });
    controller.start();
    v.expect([el.lng.x, el.lng.scale]).toEqual([100, 2]);
    v.expect(controller.state).toBe('stopped');
    v.expect(controller.velocity).toBe(0);
    await controller.waitUntilStopped();
    v.expect(animated).toHaveLength(0);
    dispose();
  });

  v.it('a loop and a reversing animation move nothing', () => {
    let el!: lng.ElementNode;
    const dispose = renderer.render(() => (
      <view ref={el} x={10} alpha={1} width={10} height={10} />
    ));
    countAnimate(el);
    el.animate({ x: 100, alpha: 0 }, { duration: 500, loop: true }).start();
    el.animate(
      { x: 100, alpha: 0 },
      { duration: 500, stopMethod: 'reverse' },
    ).start();
    v.expect([el.x, el.alpha]).toEqual([10, 1]);
    v.expect(animated).toHaveLength(0);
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
    v.expect(animated).toHaveLength(0);
    dispose();
  });

  v.it('the transition prop: x lands at once, alpha fades', () => {
    let el!: lng.ElementNode;
    const dispose = renderer.render(() => (
      <view
        ref={el}
        x={0}
        alpha={1}
        width={10}
        height={10}
        transition={{ x: true, alpha: true }}
      />
    ));
    el.x = 80;
    el.alpha = 0.4;
    v.expect(el.lng.x).toBe(80);
    v.expect(animateProp).toHaveBeenCalledTimes(1);
    v.expect(animateProp.mock.calls[0]![0]).toBe('alpha');
    v.expect(animateProp.mock.calls[0]![2]).toMatchObject(reducedFade());
    dispose();
  });

  v.it('scroll and gesture runs keep moving', () => {
    let el!: lng.ElementNode;
    const dispose = renderer.render(() => (
      <view
        ref={el}
        x={0}
        y={0}
        width={10}
        height={10}
        transition={{ x: motion().scroll }}
      />
    ));
    countAnimate(el);
    el.x = 300;
    v.expect(animateProp).toHaveBeenCalledTimes(1);
    v.expect(animateProp.mock.calls[0]![2]).toBe(motion().scroll);
    const fling = el
      .animate({ y: -900 }, { duration: 800, role: 'gesture' })
      .start();
    v.expect(animated).toHaveLength(1);
    v.expect(fling.state).not.toBe('stopped');
    fling.stop();
    dispose();
  });

  v.it('a Row and a Column still scroll to focus', async () => {
    let row!: lng.ElementNode;
    let column!: lng.ElementNode;
    const dispose = renderer.render(() => (
      <view>
        <Row ref={row} width={400} height={100} scroll="always">
          {Array.from({ length: 6 }, () => (
            <view width={200} height={100} />
          ))}
        </Row>
        <Column ref={column} y={200} width={100} height={300} scroll="always">
          {Array.from({ length: 6 }, () => (
            <view width={100} height={150} />
          ))}
        </Column>
      </view>
    ));
    row.setFocus();
    await new Promise((resolve) => setTimeout(resolve, 0));
    animateProp.mockClear();
    v.expect((row.onRight as () => boolean).call(row)).toBe(true);
    v.expect(animateProp.mock.calls.map((call) => call[0])).toContain('x');
    column.setFocus();
    await new Promise((resolve) => setTimeout(resolve, 0));
    animateProp.mockClear();
    v.expect((column.onDown as () => boolean).call(column)).toBe(true);
    v.expect(animateProp.mock.calls.map((call) => call[0])).toContain('y');
    dispose();
  });

  v.it('Presence fades in and out instead of moving', async () => {
    const [shown, setShown] = createSignal(false);
    let parent!: lng.ElementNode;
    const dispose = renderer.render(() => (
      <view ref={parent}>
        <Presence when={shown()} motion="slide-up" width={10} height={10} />
      </view>
    ));
    setShown(true);
    await v.vi.waitFor(() => v.expect(parent.children.length).toBe(1));
    const child = parent.children[0] as lng.ElementNode;
    // A fade, not a jump: alpha starts below 1 and arrives, and the slide's
    // offset stays at rest throughout, in and out.
    v.expect(child.lng.alpha).toBeLessThan(1);
    v.expect(child.lng.translateY).toBe(0);
    await Promise.resolve();
    v.expect(child.lng.translateY).toBe(0);
    v.expect(child.lng.alpha).toBeLessThan(1);
    await v.vi.waitFor(() => v.expect(child.lng.alpha).toBe(1));
    setShown(false);
    v.expect(child.lng.translateY).toBe(0);
    let fading = false;
    while (parent.children.length > 0) {
      if (child.lng.alpha > 0 && child.lng.alpha < 1) fading = true;
      v.expect(child.lng.translateY).toBe(0);
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    v.expect(fading).toBe(true);
    dispose();
  });

  v.it('on the material family, fades land too (animator scale 0)', () => {
    setMotion('material');
    let el!: lng.ElementNode;
    const dispose = renderer.render(() => (
      <view ref={el} alpha={1} width={10} height={10} transition />
    ));
    el.alpha = 0.3;
    v.expect(el.lng.alpha).toBe(0.3);
    v.expect(animateProp).not.toHaveBeenCalled();
    dispose();
  });

  v.it('Marquee shows its ellipsized text and does not scroll', async () => {
    const dispose = renderer.render(() => (
      <Marquee width={100} marquee textProps={{ fontSize: 28 }}>
        A text far too long for a hundred units of width, which would scroll.
      </Marquee>
    ));
    const texts = () =>
      (lng.rootNode.children.at(-1) as lng.ElementNode).children.filter(
        (child): child is lng.ElementNode => lng.isElementNode(child),
      );
    await v.vi.waitFor(() => v.expect(texts().length).toBe(3));
    // Report a width, as a loaded text does: that is what starts the scroll.
    for (const text of texts()) {
      countAnimate(text);
      text.width = 900;
      (
        text.onEvent as { loaded?: (el: lng.ElementNode) => void } | undefined
      )?.loaded?.(text);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
    v.expect(animated).toHaveLength(0);
    const [first, second, contained] = texts();
    v.expect(first!.hidden).toBe(true);
    v.expect(second!.hidden).toBe(true);
    // The text that fits, with its ellipsis, is what shows.
    v.expect(contained!.hidden).toBeFalsy();
    v.expect(contained!.contain).toBe('width');
    dispose();
  });
});

v.describe('without the preference, the same calls animate', () => {
  v.beforeEach(() => {
    system.set({ reducedMotion: false });
  });

  v.it('animate() and the transition prop reach the backend', () => {
    let el!: lng.ElementNode;
    const dispose = renderer.render(() => (
      <view
        ref={el}
        x={10}
        alpha={1}
        width={10}
        height={10}
        transition={{ x: true }}
      />
    ));
    countAnimate(el);
    const controller = el.animate({ x: 100 }, { duration: 500 }).start();
    // The element reads the run's end value at once; the backend animates.
    v.expect(el.x).toBe(100);
    v.expect(el.lng.x).toBe(10);
    v.expect(animated).toHaveLength(1);
    // Stopped, the prop stays where the run left it, and so does the read.
    controller.stop();
    v.expect(el.x).toBe(el.lng.x);
    el.x = 40;
    v.expect(animateProp).toHaveBeenCalledTimes(1);
    dispose();
  });
});

v.describe('the preference follows the system while the app runs', () => {
  v.it('a change reaches the next animation, with no remount', () => {
    let el!: lng.ElementNode;
    const dispose = renderer.render(() => (
      <view ref={el} x={10} width={10} height={10} />
    ));
    countAnimate(el);
    v.expect(wantsReducedMotion()).toBe(true);
    el.animate({ x: 100 }, { duration: 500 }).start();
    v.expect(animated).toHaveLength(0);
    // The user turns Reduce Motion off: the service tells its subscriber.
    system.set({ reducedMotion: false });
    v.expect(wantsReducedMotion()).toBe(false);
    el.animate({ x: 200 }, { duration: 500 }).start().stop();
    v.expect(animated).toHaveLength(1);
    system.set({ reducedMotion: true });
    v.expect(wantsReducedMotion()).toBe(true);
    el.animate({ x: 300 }, { duration: 500 }).start();
    v.expect(el.x).toBe(300);
    v.expect(animated).toHaveLength(1);
    dispose();
  });

  v.it('a change remounts nothing', () => {
    // A screen's entrance is planned inside the insert that made it. Were
    // the preference tracked there, a change would make the screen again.
    const [open, setOpen] = createSignal(false);
    let mounts = 0;
    const Screen = () => {
      mounts++;
      return <ScreenTransition motion="push" width={10} height={10} />;
    };
    const dispose = renderer.render(() => (
      <view width={100} height={100}>
        {open() ? <Screen /> : null}
      </view>
    ));
    setOpen(true);
    v.expect(mounts).toBe(1);
    system.set({ reducedMotion: false });
    system.set({ reducedMotion: true });
    v.expect(mounts).toBe(1);
    dispose();
  });

  v.it('a viewport publish does not change it', () => {
    // One writer: the preferences binding. A host's viewport still carries
    // the deprecated field, and nothing animates by it.
    updateViewport({ ...viewport(), reducedMotion: false });
    v.expect(wantsReducedMotion()).toBe(true);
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
    v.expect(animated).toHaveLength(0);
    const run = el.animate({ x: 300 }, { duration: 500, role: 'gesture' });
    run.start();
    // The element reads where the gesture run lands; the backend starts
    // from where the ui run landed (core-engine-04, flipped in layout-u01).
    v.expect(el.x).toBe(300);
    v.expect(el.lng.x).toBe(100);
    v.expect(animated).toHaveLength(1);
    run.stop();
    dispose();
  });
});
