// A menu longer than its panel: the panel fits the safe room, the rows past
// it are clipped, and focus scrolls the list inside the panel so the focused
// row is always in the clip window, on a touch phone and on a TV. WebGL is
// the backend that reports world bounds after clipping and transforms, so the
// scroll is asserted here, not in jsdom.
import { expect, test } from 'vitest';
import {
  Config,
  activeElement,
  isElementNode,
  registerDefaultShaders,
  rootNode,
  sceneRect,
  type ElementNode,
} from '@solid-multiplatform/platform';
import {
  Menu,
  useFocusManager,
  type KeyEventLike,
  type KeyEventTarget,
} from '@solid-multiplatform/platform/primitives';
import {
  setCapabilities,
  type PlatformTarget,
} from '../../src/sdk/capabilities';
import {
  updateViewport,
  zeroInsets,
  type Insets,
} from '../../src/sdk/viewport';
import { render, renderer, settle } from './setup';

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

const findAll = (
  node: ElementNode,
  predicate: (node: ElementNode) => boolean,
  found: ElementNode[] = [],
): ElementNode[] => {
  if (predicate(node)) found.push(node);
  for (const child of node.children)
    if (isElementNode(child)) findAll(child, predicate, found);
  return found;
};

const world = (node: ElementNode) =>
  (
    node.lng as unknown as {
      getWorldBounds(): { x: number; y: number; width: number; height: number };
    }
  ).getWorldBounds();

interface Host {
  target: PlatformTarget;
  width: number;
  height: number;
  safeArea: Insets;
}

// The scene is 1920x1080 and not resizable here; the phone publishes its
// smaller viewport over it, which is all an overlay reads.
const PHONE: Host = {
  target: 'android',
  width: 844,
  height: 390,
  safeArea: { top: 0, right: 47, bottom: 21, left: 47 },
};
const TV: Host = {
  target: 'android-tv',
  width: 1920,
  height: 1080,
  safeArea: zeroInsets,
};

// Reduced motion lands the scroll engine's reveal at once, as the disabled
// transitions land a focus step: the assertions are about where the list
// ends up, not the slide between.
function publish(host: Host, reducedMotion = true) {
  setCapabilities(host.target);
  updateViewport({
    width: host.width,
    height: host.height,
    scale: 1,
    safeArea: host.safeArea,
    keyboardInset: 0,
    reducedMotion,
    fixedScene: true,
  });
}

// The PS4 moves by focus (its wheel and its pointer) and sizes its menu for
// ten feet, as a remote's TV does.
const PS4: Host = {
  target: 'ps4',
  width: 1920,
  height: 1080,
  safeArea: zeroInsets,
};

async function openMenu(host: Host, selected?: number, reducedMotion = true) {
  registerDefaultShaders(renderer);
  publish(host, reducedMotion);
  const keys = new Keys();
  const dispose = render(() => {
    useFocusManager(undefined, keys);
    return (
      <Menu
        visible
        selected={selected}
        anchor={{ x: 400, y: 40, width: 160, height: 48 }}
        items={Array.from({ length: 20 }, (_, i) => ({
          label: `Item ${i + 1}`,
        }))}
      />
    );
  });
  await settle();
  const panel = findAll(rootNode, (node) => node.role === 'menu')[0]!;
  const rows = findAll(rootNode, (node) => node.role === 'menuitem');
  const list = rows[0]!.parent!;
  const clip = list.parent!;
  return { keys, dispose, panel, rows, list, clip };
}

/** The focused row is wholly inside the clip window, inside the panel. */
function expectFocusedShown(
  panel: ElementNode,
  clip: ElementNode,
  rows: ElementNode[],
  index: number,
) {
  expect(activeElement()).toBe(rows[index]);
  const p = world(panel);
  const window = world(clip);
  const row = world(rows[index]!);
  expect(row.y, `row ${index} top`).toBeGreaterThanOrEqual(window.y - 0.5);
  expect(row.y + row.height, `row ${index} bottom`).toBeLessThanOrEqual(
    window.y + window.height + 0.5,
  );
  expect(window.y).toBeGreaterThanOrEqual(p.y);
  expect(window.y + window.height).toBeLessThanOrEqual(p.y + p.height);
}

for (const host of [PHONE, TV, PS4]) {
  test(`${host.target}: Down 15 times scrolls a 20-item menu inside its panel`, async () => {
    const animations = Config.animationsEnabled;
    Config.animationsEnabled = false;
    const { keys, dispose, panel, rows, list, clip } = await openMenu(host);
    try {
      expect(rows).toHaveLength(20);
      expect(clip.clipping).toBe(true);
      const p = world(panel);
      expect(p.y).toBeGreaterThanOrEqual(host.safeArea.top);
      expect(p.y + p.height).toBeLessThanOrEqual(
        host.height - host.safeArea.bottom,
      );
      expectFocusedShown(panel, clip, rows, 0);
      for (let i = 1; i <= 15; i++) {
        keys.press('ArrowDown');
        await settle();
        expectFocusedShown(panel, clip, rows, i);
      }
      // The list moved up inside the window.
      expect(list.y).toBeLessThan(0);
      // And back up to the first row.
      for (let i = 14; i >= 0; i--) {
        keys.press('ArrowUp');
        await settle();
        expectFocusedShown(panel, clip, rows, i);
      }
    } finally {
      dispose();
      Config.animationsEnabled = animations;
    }
  });

  test(`${host.target}: a menu that opens on a row past its window shows it`, async () => {
    const animations = Config.animationsEnabled;
    Config.animationsEnabled = false;
    const { keys, dispose, panel, rows, clip } = await openMenu(host, 15);
    try {
      expectFocusedShown(panel, clip, rows, 15);
      // Down reaches the last row, which is shown.
      for (let i = 16; i < 20; i++) {
        keys.press('ArrowDown');
        await settle();
        expectFocusedShown(panel, clip, rows, i);
      }
      keys.press('ArrowDown');
      await settle();
      expectFocusedShown(panel, clip, rows, 19);
    } finally {
      dispose();
      Config.animationsEnabled = animations;
    }
  });
}

// The slides are timed (the scroll engine's reveal is 180 ms, a Column's
// step 300 ms), and `settle` can return between a key's layout and the
// reveal it starts: wait out the longest slide, then settle.
async function settleMotion() {
  await settle();
  await new Promise((resolve) => setTimeout(resolve, 800));
  await settle();
}

// Rapid presses while the list is still moving, with motion on: the list
// ends where the last press puts it, the focused row inside the window.
for (const host of [PHONE, TV, PS4]) {
  test(`${host.target}: rapid Downs with motion on end with the row shown`, async () => {
    const { keys, dispose, panel, rows, clip } = await openMenu(
      host,
      undefined,
      false,
    );
    try {
      for (let i = 1; i <= 15; i++) {
        keys.press('ArrowDown');
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      await settleMotion();
      expectFocusedShown(panel, clip, rows, 15);
      for (let i = 0; i < 6; i++) {
        keys.press('ArrowUp');
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      await settleMotion();
      expectFocusedShown(panel, clip, rows, 9);
    } finally {
      dispose();
    }
  });
}

// What a Select anchors to: the drawn box, the renderer's world bounds here.
test('sceneRect is the drawn box under a scaled parent', async () => {
  let inner!: ElementNode;
  const dispose = render(() => (
    <view x={200} y={100} width={800} height={600} scale={0.5}>
      <view
        ref={(node) => (inner = node)}
        x={100}
        y={50}
        width={200}
        height={100}
        scaleX={2}
        pivot={0}
        color={0xffffffff}
      />
    </view>
  ));
  try {
    await settle();
    expect(sceneRect(inner)).toEqual({
      x: 450,
      y: 275,
      width: 200,
      height: 50,
    });
  } finally {
    dispose();
  }
});

// The renderer's world bounds for the tree contract-overlay-geometry walks
// by hand: both give the same box.
test('sceneRect composes scales about pivots through two ancestors', async () => {
  let leaf!: ElementNode;
  const dispose = render(() => (
    <view x={100} y={50} width={1000} height={800} scale={2} color={0x00000001}>
      <view
        x={200}
        y={100}
        width={400}
        height={200}
        scaleX={0.5}
        scaleY={0.5}
        pivotX={0}
        pivotY={0}
        color={0x00000001}
      >
        <view
          ref={(node) => (leaf = node)}
          x={50}
          y={20}
          width={100}
          height={40}
          mountX={0.5}
          mountY={1}
          color={0xffffffff}
        />
      </view>
    </view>
  ));
  try {
    await settle();
    expect(sceneRect(leaf)).toEqual({ x: 0, y: -170, width: 100, height: 40 });
  } finally {
    dispose();
  }
});

test('restore the viewport', () => {
  publish(
    { target: 'web', width: 1920, height: 1080, safeArea: zeroInsets },
    false,
  );
});
