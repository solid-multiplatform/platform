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
import {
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
      motion={{ duration: 300 }}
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

test('a slide-up enter starts at its hidden pose on the device', async () => {
  device.manual();
  let screen!: ElementNode;
  const dispose = mount(() => (
    <ScreenTransition
      ref={screen}
      y={50}
      motion={{ type: 'slide-up', distance: 100, duration: 300 }}
      width={600}
      height={400}
      color={0x3462a3ff}
    />
  ));
  try {
    await commits();
    expect(shown(screen).translation).toEqual([0, 150]);
    expect(shown(screen).opacity).toBeLessThanOrEqual(0.05);
    device.advance(300);
    await commits();
    expect(shown(screen).translation).toEqual([0, 50]);
    expect(screen.y).toBe(50);
  } finally {
    dispose();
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
    // Forward runs on the render thread; back, within its 180 ms, on the JS clock.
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
