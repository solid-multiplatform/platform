// A DatePicker taller than its room: the panel stays in the room and clips
// its content, and keyboard focus moves the content so the focused day,
// stepper or action is drawn inside the panel, on a phone at a large text
// size and on a TV. WebGL reports world bounds after clipping and
// transforms, so what is drawn is asserted here, not in jsdom.
import { expect, test } from 'vitest';
import {
  Config,
  activeElement,
  isElementNode,
  registerDefaultShaders,
  rootNode,
  type ElementNode,
} from '@solid-multiplatform/platform';
import {
  DatePicker,
  useFocusManager,
  type KeyEventLike,
  type KeyEventTarget,
} from '@solid-multiplatform/platform/primitives';
import {
  setCapabilities,
  type PlatformTarget,
} from '../../src/sdk/capabilities';
import { setTextScale } from '../../src/sdk/i18n';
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
  name: string;
  target: PlatformTarget;
  width: number;
  height: number;
  safeArea: Insets;
  textScale: number;
}

// The scene is 1920x1080 and not resizable here; the host publishes its
// window over it, which is all an overlay reads.
const HOSTS: Host[] = [
  {
    name: 'a 320x568 iPhone at 3x text',
    target: 'ios',
    width: 320,
    height: 568,
    safeArea: { top: 20, right: 0, bottom: 0, left: 0 },
    textScale: 3,
  },
  {
    name: 'a 1280x720 Android TV at 2x text',
    target: 'android-tv',
    width: 1280,
    height: 720,
    safeArea: zeroInsets,
    textScale: 2,
  },
];

/** The focused control is drawn whole, inside the panel and the room. */
function expectFocusedShown(panel: ElementNode, host: Host, what: string) {
  const focused = activeElement()!;
  const p = world(panel);
  const box = world(focused);
  expect(box.width, `${what} is not scaled`).toBeCloseTo(focused.width, 1);
  expect(box.y, `${what} top`).toBeGreaterThanOrEqual(p.y - 0.5);
  expect(box.y + box.height, `${what} bottom`).toBeLessThanOrEqual(
    p.y + p.height + 0.5,
  );
  expect(p.y).toBeGreaterThanOrEqual(host.safeArea.top - 0.5);
  expect(p.y + p.height).toBeLessThanOrEqual(
    host.height - host.safeArea.bottom + 0.5,
  );
}

for (const host of HOSTS)
  test(`${host.name}: focus keeps what it reaches inside the clipped panel`, async () => {
    const animations = Config.animationsEnabled;
    Config.animationsEnabled = false;
    registerDefaultShaders(renderer);
    setCapabilities(host.target);
    setTextScale(host.textScale);
    updateViewport({
      width: host.width,
      height: host.height,
      scale: 1,
      safeArea: host.safeArea,
      keyboardInset: 0,
      reducedMotion: true,
      fixedScene: true,
    });
    const keys = new Keys();
    const before = new Set(rootNode.children);
    const dispose = render(() => {
      useFocusManager(undefined, keys);
      return (
        <DatePicker
          visible
          withTime
          title="Pick a date"
          value={new Date(2026, 7, 15)}
        />
      );
    });
    try {
      await settle();
      const dialog = findAll(
        rootNode,
        (node) => node.role === 'dialog' && node.ariaLabel === 'Pick a date',
      )[0]!;
      const panel = dialog.children[0]!.children[0] as ElementNode;
      expect(panel.clipping, 'the panel clips').toBe(true);
      const label = () =>
        activeElement()!.ariaLabel ??
        findAll(activeElement()!, () => true)
          .map((node) => (node as unknown as { text?: string }).text ?? '')
          .join('');
      expectFocusedShown(panel, host, label());
      // Down through the weeks to the time row and the actions, then back
      // up past the grid to the month buttons.
      const reached: string[] = [];
      for (const key of [
        ...Array<string>(4).fill('ArrowDown'),
        ...Array<string>(6).fill('ArrowUp'),
      ]) {
        keys.press(key);
        await settle();
        reached.push(label());
        expectFocusedShown(panel, host, label());
      }
      expect(reached).toContain('Add an hour');
      expect(reached).toContain('Done');
      expect(reached).toContain('Previous month');
    } finally {
      dispose();
      // Disposing a root leaves its nodes in the scene: take them out.
      for (const child of rootNode.children.slice())
        if (!before.has(child) && isElementNode(child)) {
          rootNode.removeChild(child);
          child.destroy();
        }
      setTextScale(1);
      setCapabilities('web');
      updateViewport({
        width: 1920,
        height: 1080,
        scale: 1,
        safeArea: zeroInsets,
        keyboardInset: 0,
        reducedMotion: false,
        fixedScene: true,
      });
      Config.animationsEnabled = animations;
    }
  });
