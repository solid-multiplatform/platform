// Native motion on Roku, through the platform: the production renderer with
// the host the Roku anchor builds (createRokuMotionHost), on the in-browser
// fake of the Roku SDK, whose render thread runs a model of the
// SolidMotionGroup component (renderer/tests/fakes). What is checked is what
// the device shows, not what JavaScript holds.
import { expect, test, vi } from 'vitest';
import type { JSX } from 'solid-js';
import {
  ElementNode,
  createRenderer,
  setRendererFactory,
} from '@solid-multiplatform/platform';
import { createSignal } from 'solid-js';
import {
  LayoutTransition,
  Row,
  ScreenTransition,
  SharedElementFlight,
} from '@solid-multiplatform/platform/app';
import {
  useFocusManager,
  type KeyEventLike,
  type KeyEventTarget,
} from '@solid-multiplatform/platform/primitives';
import { SceneGraphRenderer } from '@solid-multiplatform/renderer/roku';
import { createRokuMotionHost } from '../../hosts/roku/native-motion';
import { createElement, device, type FakeNode } from './scenegraph-sdk/nodes';

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Lets the renderer flush and the SDK commit what it wrote. */
const commits = async () => {
  for (let i = 0; i < 3; i++) await sleep(0);
};

const dom = (node: ElementNode) =>
  (node.lng as unknown as { dom: FakeNode }).dom;

/** What the device shows of `node`. */
const shown = (node: ElementNode) => device(dom(node))!;

function mount(code: () => JSX.Element) {
  const scene = new SceneGraphRenderer(
    {},
    createElement('group'),
    createRokuMotionHost(),
  );
  setRendererFactory(() => scene);
  const dispose = createRenderer().render(code);
  return () => {
    try {
      dispose();
      scene.destroy();
    } finally {
      setRendererFactory(undefined);
      device.reset();
    }
  };
}

type Listener = (event: KeyEventLike) => void;

/** Key events for this test's focus manager only. */
class Keys implements KeyEventTarget {
  listeners: Record<string, Listener[]> = { keydown: [], keyup: [] };
  addEventListener(type: string, listener: Listener) {
    this.listeners[type]!.push(listener);
  }
  removeEventListener(type: string, listener: Listener) {
    const list = this.listeners[type]!;
    list.splice(list.indexOf(listener), 1);
  }
  press(key: string) {
    for (const type of ['keydown', 'keyup'])
      for (const listener of this.listeners[type]!.slice())
        listener({ key, keyCode: 0, repeat: false, preventDefault() {} });
  }
}

test('a ScreenTransition fades in from nothing: the first opacity the device shows is 0', async () => {
  // The render clock stands still until the test moves it.
  device.manual();
  let screen!: ElementNode;
  const dispose = mount(() => (
    <ScreenTransition
      ref={screen}
      motion={{ enter: { duration: 300, easing: 'linear' } }}
      width={600}
      height={400}
      color={0x3462a3ff}
    />
  ));
  try {
    await commits();
    expect(shown(screen).opacity).toBeLessThanOrEqual(0.05);
    device.advance(150);
    expect(shown(screen).opacity).toBeGreaterThan(0.05);
    device.advance(150);
    await commits();
    expect(shown(screen).opacity).toBe(1);
    expect(screen.alpha).toBe(1);
  } finally {
    dispose();
  }
});

// The render offset runs on the JavaScript clock on Roku (the device's
// translation follows each step); alpha, x and y run natively.
const jsClock = () => {
  const clock = { now: performance.now() };
  const now = vi.spyOn(performance, 'now').mockImplementation(() => clock.now);
  device.manual(clock.now);
  return {
    async advance(ms: number) {
      clock.now += ms;
      device.advance(ms);
      // The JavaScript clock's next step, then the flush that writes it.
      await sleep(20);
      await commits();
    },
    restore: () => now.mockRestore(),
  };
};

test('a slide-up enter starts at its hidden pose on the device and lands at its layout y', async () => {
  const clock = jsClock();
  let screen!: ElementNode;
  const dispose = mount(() => (
    <ScreenTransition
      ref={screen}
      y={50}
      motion={{
        from: { alpha: 0, translateY: 100 },
        enter: { duration: 300, easing: 'linear' },
      }}
      width={600}
      height={400}
      color={0x3462a3ff}
    />
  ));
  try {
    await commits();
    expect(shown(screen).translation).toEqual([0, 150]);
    expect(shown(screen).opacity).toBeLessThanOrEqual(0.05);
    await clock.advance(300);
    expect(shown(screen).translation).toEqual([0, 50]);
    expect([screen.y, screen.translateY]).toEqual([50, 0]);
  } finally {
    dispose();
    clock.restore();
  }
});

test("Right then Left inside the Row's scroll settles with the focused item in view", async () => {
  const keys = new Keys();
  let row!: ElementNode;
  const dispose = mount(() => {
    useFocusManager(undefined, keys);
    return (
      <Row ref={row} autofocus scroll="always" width={1920} height={200}>
        {Array.from({ length: 10 }, () => (
          <view width={300} height={200} color={0x385f92ff} />
        ))}
      </Row>
    );
  });
  try {
    await sleep(100);
    // Both on the render thread: back starts inside the forward run's 180 ms.
    keys.press('ArrowRight');
    await sleep(60);
    keys.press('ArrowLeft');
    await vi.waitFor(
      () => {
        expect(row.selected).toBe(0);
        expect(row.x).toBe(0);
        expect(shown(row).translation[0]).toBe(0);
      },
      { timeout: 2000 },
    );
    await sleep(400);
    const item = row.children[0] as ElementNode;
    const left = shown(row).translation[0] + shown(item).translation[0];
    expect(left).toBeGreaterThanOrEqual(0);
    expect(left + 300).toBeLessThanOrEqual(1920);
  } finally {
    dispose();
  }
});

test('Right then Left inside a centring Row whose curves both run natively settles with the focused item centred', async () => {
  const keys = new Keys();
  const linear = { x: { duration: 300, easing: 'linear' } };
  let row!: ElementNode;
  const dispose = mount(() => {
    useFocusManager(undefined, keys);
    return (
      <Row
        ref={row}
        autofocus
        scroll="center"
        width={1920}
        height={200}
        transitionLeft={linear}
        transitionRight={linear}
      >
        {Array.from({ length: 20 }, () => (
          <view width={300} height={200} color={0x385f92ff} />
        ))}
      </Row>
    );
  });
  try {
    await sleep(100);
    for (let i = 0; i < 6; i++) {
      keys.press('ArrowRight');
      await sleep(400);
    }
    // Back inside the forward run: the target is computed from where the row is.
    keys.press('ArrowRight');
    await sleep(60);
    keys.press('ArrowLeft');
    await vi.waitFor(
      () => {
        expect(row.selected).toBe(6);
        const item = row.children[6] as ElementNode;
        const left = shown(row).translation[0] + shown(item).translation[0];
        expect(left).toBe((1920 - 300) / 2);
        expect(shown(row).translation[0]).toBe(row.x);
      },
      { timeout: 2000 },
    );
  } finally {
    dispose();
  }
});

test('a LayoutTransition starts where the content was painted, also when it interrupts itself', async () => {
  // One clock for the renderer and the render thread, so a read mid-run is what the device shows.
  const clock = jsClock();
  const [bounds, setBounds] = createSignal({
    x: 0,
    y: 0,
    width: 200,
    height: 100,
  });
  let probe!: ElementNode;
  const dispose = mount(() => (
    <LayoutTransition
      bounds={bounds()}
      motion={{ duration: 400, easing: 'linear' }}
    >
      <view ref={probe} width={200} height={100} color={0x385f92ff} />
    </LayoutTransition>
  ));
  try {
    await commits();
    const content = probe.parent as ElementNode;
    setBounds({ x: 500, y: 300, width: 200, height: 100 });
    await commits();
    expect(shown(content).translation).toEqual([-500, -300]);
    await clock.advance(200);
    expect(shown(content).translation).toEqual([-250, -150]);
    // Painted at 250, 150: the box goes back to 0, 0 from there.
    setBounds({ x: 0, y: 0, width: 200, height: 100 });
    await commits();
    expect(shown(content).translation).toEqual([250, 150]);
    await clock.advance(400);
    expect(shown(content).translation).toEqual([0, 0]);
    expect([content.x, content.y]).toEqual([0, 0]);
  } finally {
    dispose();
    clock.restore();
  }
});

test('a SharedElementFlight clone leaves from its source box, not from 0,0', async () => {
  device.manual();
  const animate = vi.spyOn(ElementNode.prototype, 'animate');
  const from = { x: 200, y: 160, width: 100, height: 80 };
  const to = { x: 460, y: 300, width: 300, height: 200 };
  const dispose = mount(() => (
    <SharedElementFlight from={from} to={to} duration={400}>
      <view width={100} height={80} color={0x48569fff} />
    </SharedElementFlight>
  ));
  try {
    expect(animate).toHaveBeenCalledTimes(1);
    const clone = animate.mock.contexts[0] as ElementNode;
    await commits();
    expect(shown(clone).translation).toEqual([200, 160]);
    device.advance(200);
    const [x, y] = shown(clone).translation as number[];
    expect(x).toBeGreaterThan(200);
    expect(x).toBeLessThan(460);
    expect(y).toBeGreaterThan(160);
    expect(y).toBeLessThan(300);
    device.advance(200);
    await commits();
    expect(shown(clone).translation).toEqual([460, 300]);
  } finally {
    dispose();
    animate.mockRestore();
  }
});

/** Frame and timer callbacks scheduled by anyone on the page while `run` goes. */
async function callbacksDuring(run: () => Promise<void>): Promise<number> {
  const raf = window.requestAnimationFrame;
  const timeout = window.setTimeout;
  let count = 0;
  window.requestAnimationFrame = (callback) => {
    count++;
    return raf.call(window, callback);
  };
  window.setTimeout = ((
    handler: TimerHandler,
    ms?: number,
    ...args: unknown[]
  ) => {
    count++;
    return timeout.call(window, handler, ms, ...args);
  }) as typeof window.setTimeout;
  try {
    await run();
  } finally {
    window.requestAnimationFrame = raf;
    window.setTimeout = timeout;
  }
  return count;
}

test('nothing steps a native run in JavaScript: a run three times as long schedules no more callbacks', async ({
  annotate,
}) => {
  const scene = new SceneGraphRenderer(
    {},
    createElement('group'),
    createRokuMotionHost(),
  );
  // Each timing at a short and a long length (`k` = 1 and 3): Row's Left
  // curve, a spring, a function easing, a delay with repeats.
  const timings: [string, (k: number) => Record<string, unknown>][] = [
    [
      "Row's Left curve",
      (k) => ({ duration: 1000 * k, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' }),
    ],
    ['a spring', (k) => ({ spring: { duration: 660 * k } })],
    [
      'a function easing',
      (k) => ({ duration: 1000 * k, easing: (p: number) => p * p }),
    ],
    [
      'a delay with repeats',
      (k) => ({
        duration: 200 * k,
        delay: 100 * k,
        repeat: 3,
        repeatDelay: 100 * k,
      }),
    ],
  ];
  try {
    const node = scene.createNode({
      x: 0,
      y: 0,
      w: 100,
      h: 100,
      color: 0x385f92ff,
      parent: scene.root,
    });
    scene.flush();
    await commits();
    const before = scene.stats();
    let target = 0;
    for (const [name, timing] of timings) {
      const counts: number[] = [];
      const lengths: number[] = [];
      for (const k of [1, 3]) {
        target = target === 0 ? 600 : 0;
        const t0 = performance.now();
        counts.push(
          await callbacksDuring(async () => {
            const run = node.animateProp('x', target, timing(k) as never);
            expect(run.nativeClock).toBe(true);
            await run.waitUntilStopped();
          }),
        );
        lengths.push(performance.now() - t0);
        expect(node.x).toBe(target);
        await commits();
      }
      expect(lengths[1]!, name).toBeGreaterThan(2 * lengths[0]!);
      expect(counts[1], `${name}: ${counts.join(' and ')} callbacks`).toBe(
        counts[0],
      );
      await annotate(
        `${name}: ${counts[0]} callbacks in ${lengths[0]!.toFixed(0)} ms, ${counts[1]} in ${lengths[1]!.toFixed(0)} ms`,
      );
    }
    const after = scene.stats();
    expect(after.jsFrames).toBe(before.jsFrames);
    expect(after.jsRuns).toBe(before.jsRuns);
    expect(after.nativeRuns - before.nativeRuns).toBe(2 * timings.length);
  } finally {
    scene.destroy();
    device.reset();
  }
  // Eight runs of real time, 1 s and 3 s each.
}, 40_000);

test('a Row Left key press runs on the render thread', async () => {
  const keys = new Keys();
  let row!: ElementNode;
  let scene!: SceneGraphRenderer;
  const dispose = mount(() => {
    useFocusManager(undefined, keys);
    return (
      <Row ref={row} autofocus scroll="always" width={1920} height={200}>
        {Array.from({ length: 10 }, () => (
          <view width={300} height={200} color={0x385f92ff} />
        ))}
      </Row>
    );
  });
  try {
    scene = (row.lng as unknown as { stage: SceneGraphRenderer }).stage;
    await sleep(100);
    for (let i = 0; i < 4; i++) {
      keys.press('ArrowRight');
      await sleep(300);
    }
    const before = scene.stats();
    keys.press('ArrowLeft');
    await vi.waitFor(
      () => {
        expect(row.selected).toBe(3);
        expect(shown(row).translation[0]).toBe(row.x);
      },
      { timeout: 2000 },
    );
    await sleep(300);
    const after = scene.stats();
    expect(after.nativeRuns).toBeGreaterThan(before.nativeRuns);
    expect(after.jsRuns).toBe(before.jsRuns);
    expect(after.jsFrames).toBe(before.jsFrames);
  } finally {
    dispose();
  }
});
