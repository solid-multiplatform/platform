// A TV rail inside a clipping panel, under a scaled parent: after each press
// the focused poster, at the scale its focus transition ends on, is drawn
// inside the panel. WebGL composes world bounds with every transform, so the
// renderer itself is the oracle here (the jsdom twin is
// tests/scroll-reveal.test.tsx).
import { expect, test } from 'vitest';
import {
  Config,
  activeElement,
  registerDefaultShaders,
  type ElementNode,
} from '@solid-multiplatform/platform';
import {
  Row,
  useFocusManager,
  type KeyEventLike,
  type KeyEventTarget,
} from '@solid-multiplatform/platform/primitives';
import { setCapabilities } from '../../src/sdk/capabilities';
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

/** Layout settled and every transition (180 ms at most here) landed. */
async function rest() {
  await settle();
  await new Promise((resolve) => setTimeout(resolve, 250));
  await settle();
}

const world = (node: ElementNode) =>
  (
    node.lng as unknown as {
      getWorldBounds(): { x: number; y: number; width: number; height: number };
    }
  ).getWorldBounds();

test('a rail in a clipped panel under a scaled parent keeps the focused, scaled poster inside the panel', async () => {
  registerDefaultShaders(renderer);
  setCapabilities('android-tv');
  const animations = Config.animationsEnabled;
  Config.animationsEnabled = true;
  const keys = new Keys();
  let panel!: ElementNode;
  const dispose = render(() => {
    useFocusManager(undefined, keys);
    return (
      <view width={1920} height={1080} scale={0.75} pivot={0}>
        <view
          ref={panel}
          x={400}
          y={100}
          width={800}
          height={300}
          clipping
          color={0x202020ff}
        >
          <view>
            <Row autofocus y={40} gap={20}>
              {Array.from({ length: 10 }, (_, i) => (
                <view
                  width={300}
                  height={200}
                  scale={1}
                  color={0x3070c0ff}
                  transition={{ scale: { duration: 120 } }}
                  $focus={{ scale: 1.2 }}
                  id={`p${i}`}
                />
              ))}
            </Row>
          </view>
        </view>
      </view>
    );
  });
  try {
    await rest();
    const clip = world(panel);
    // The panel is drawn at 0.75 of (400, 800).
    expect(clip.x).toBeCloseTo(300, 3);
    expect(clip.width).toBeCloseTo(600, 3);
    const expectInside = (step: string) => {
      const focused = activeElement()!;
      const box = world(focused);
      // The focus scale has landed: 300 * 1.2 * 0.75.
      expect(box.width, `${step}: ${focused.id} width`).toBeCloseTo(270, 3);
      expect(box.x, `${step}: ${focused.id} start`).toBeGreaterThanOrEqual(
        clip.x - 0.5,
      );
      expect(
        box.x + box.width,
        `${step}: ${focused.id} end`,
      ).toBeLessThanOrEqual(clip.x + clip.width + 0.5);
    };
    expectInside('mount');
    for (const [key, count] of [
      ['ArrowRight', 9],
      ['ArrowLeft', 9],
    ] as const) {
      for (let i = 1; i <= count; i++) {
        keys.press(key);
        await rest();
        expectInside(`${key} ${i}`);
      }
    }
  } finally {
    dispose();
    Config.animationsEnabled = animations;
  }
});

test('presses 35 ms apart, reversing while the rail and the focus scale are still moving: the focused poster lands inside the panel', async () => {
  registerDefaultShaders(renderer);
  setCapabilities('android-tv');
  const animations = Config.animationsEnabled;
  Config.animationsEnabled = true;
  const keys = new Keys();
  let panel!: ElementNode;
  const dispose = render(() => {
    useFocusManager(undefined, keys);
    return (
      <view width={1920} height={1080}>
        <view ref={panel} x={400} y={100} width={800} height={300} clipping>
          <view>
            <Row autofocus y={40} gap={20}>
              {Array.from({ length: 20 }, (_, i) => (
                <view
                  width={300}
                  height={200}
                  scale={1}
                  color={0x3070c0ff}
                  transition={{ scale: { duration: 120 } }}
                  $focus={{ scale: 1.2 }}
                  id={`p${i}`}
                />
              ))}
            </Row>
          </view>
        </view>
      </view>
    );
  });
  try {
    await rest();
    const clip = world(panel);
    // Each burst starts while the previous one's moves may still run; a
    // reversal starts from where the rail is going, not where it is drawn.
    for (const [key, count] of [
      ['ArrowRight', 12],
      ['ArrowLeft', 5],
      ['ArrowRight', 7],
      ['ArrowLeft', 14],
    ] as const) {
      for (let i = 0; i < count; i++) {
        keys.press(key);
        await new Promise((resolve) => setTimeout(resolve, 35));
      }
      await rest();
      await rest();
      const focused = activeElement()!;
      const box = world(focused);
      expect(box.width, `${key}: ${focused.id} width`).toBeCloseTo(360, 3);
      expect(box.x, `${key}: ${focused.id} start`).toBeGreaterThanOrEqual(
        clip.x - 0.5,
      );
      expect(
        box.x + box.width,
        `${key}: ${focused.id} end`,
      ).toBeLessThanOrEqual(clip.x + clip.width + 0.5);
    }
    expect(activeElement()!.id).toBe('p0');
  } finally {
    dispose();
    Config.animationsEnabled = animations;
  }
});
