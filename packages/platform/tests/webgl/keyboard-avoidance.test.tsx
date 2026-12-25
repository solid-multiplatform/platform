// Keyboard avoidance drawn by the WebGL renderer: a Screen moves the focused
// field up with the keyboard, in one renderer animation of its keyboard
// layer, and the field ends above the keyboard. Sampled from the composed
// frames (getWorldBounds), not from the props.
import type { ElementNode } from '@solid-multiplatform/platform';
import { Screen } from '@solid-multiplatform/platform/app';
import {
  KeyboardAvoidingView,
  useFocusManager,
} from '@solid-multiplatform/platform/primitives';
import { expect, test, vi } from 'vitest';
import { setCapabilities } from '../../src/sdk/capabilities';
import {
  updateViewport,
  zeroInsets,
  type ViewportInput,
} from '../../src/sdk/viewport';
import { render, settle } from './setup';

const phone: ViewportInput = {
  width: 390,
  height: 844,
  scale: 1,
  safeArea: { top: 59, right: 0, bottom: 34, left: 0 },
  reducedMotion: false,
  fixedScene: true,
};

/** Keys for this test's focus manager only: none are sent. */
const keys = { addEventListener() {}, removeEventListener() {} };

const frame = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

test('the focused field moves up with the keyboard and ends above it', async () => {
  setCapabilities('android');
  updateViewport(phone);
  const fields: ElementNode[] = [];
  let column!: ElementNode;
  const dispose = render(() => {
    useFocusManager(undefined, keys);
    return (
      <Screen ref={column} gap={8}>
        {Array.from({ length: 12 }, () => (
          <view
            ref={(node: ElementNode) => fields.push(node)}
            width={300}
            height={56}
            color={0x3462a3ff}
            onEnter={() => {}}
          />
        ))}
      </Screen>
    );
  });
  try {
    await settle();
    const field = fields[10]!;
    field.setFocus();
    await settle();
    const layer = column.parent!;
    const animate = vi.spyOn(layer, 'animate');
    const drawn = () => field.lng.getWorldBounds!();
    const samples = [drawn().y];

    updateViewport({
      ...phone,
      keyboard: { height: 300, animation: { duration: 300, easing: 'linear' } },
    });
    expect(animate).toHaveBeenCalledTimes(1);
    for (const wait of [0, 60, 80]) {
      await new Promise((resolve) => setTimeout(resolve, wait));
      await frame();
      samples.push(drawn().y);
    }
    await animate.mock.results[0]!.value.waitUntilStopped();
    await settle();
    const end = drawn();
    samples.push(end.y);

    // Never back down, and up in the end.
    for (let i = 1; i < samples.length; i++)
      expect(samples[i]).toBeLessThanOrEqual(samples[i - 1]!);
    expect(samples.at(-1)).toBeLessThan(samples[0]!);
    // Still on its way at the first frame: it moved with the keyboard.
    expect(samples[1]).toBeGreaterThan(end.y);
    expect(end.y + end.height).toBeLessThanOrEqual(844 - 300 - 16);
    expect(animate).toHaveBeenCalledTimes(1);
  } finally {
    dispose();
    updateViewport({ ...phone, keyboard: { height: 0 } });
  }
});

// The last composed frame lags the props: a move set at once is not drawn
// until the next frame, and a node mounted this tick has no bounds yet.
// Avoidance measures the props, so neither compounds nor misses.
test('two keyboard changes without an animation in one frame do not compound', async () => {
  setCapabilities('android');
  updateViewport(phone);
  const fields: ElementNode[] = [];
  let column!: ElementNode;
  const dispose = render(() => {
    useFocusManager(undefined, keys);
    return (
      <Screen ref={column} gap={8}>
        {Array.from({ length: 12 }, () => (
          <view
            ref={(node: ElementNode) => fields.push(node)}
            width={300}
            height={56}
            color={0x3462a3ff}
            onEnter={() => {}}
          />
        ))}
      </Screen>
    );
  });
  try {
    await settle();
    const field = fields[10]!;
    field.setFocus();
    await settle();
    const layer = column.parent!;
    const rest = field.lng.getWorldBounds!();
    const offset = (keyboard: number) =>
      Math.min(
        Math.max(rest.y + rest.height + 16 - (844 - keyboard), 0),
        rest.y - 59 - 16,
      );
    updateViewport({ ...phone, keyboard: { height: 336 } });
    expect(layer.y).toBe(-offset(336));
    // The same frame: the field is still drawn where it rests.
    updateViewport({ ...phone, keyboard: { height: 300 } });
    expect(layer.y).toBe(-offset(300));
    await settle();
    const end = field.lng.getWorldBounds!();
    expect(end.y).toBe(rest.y - offset(300));
    expect(end.y + end.height).toBeLessThanOrEqual(844 - 300 - 16);
  } finally {
    dispose();
    updateViewport({ ...phone, keyboard: { height: 0 } });
  }
});

test('a KeyboardAvoidingView mounted while the keyboard is up makes room at once', async () => {
  setCapabilities('android');
  const short = { ...phone, height: 600, safeArea: zeroInsets };
  updateViewport({ ...short, keyboard: { height: 250 } });
  let frame!: ElementNode;
  const dispose = render(() => (
    <KeyboardAvoidingView
      behavior="height"
      y={300}
      height={200}
      ref={(node) => (frame = node)}
    />
  ));
  try {
    // Its bottom (500) is 150 below the keyboard's top (350).
    expect(frame.height).toBe(50);
    await settle();
    expect(frame.lng.getWorldBounds!().height).toBe(50);
  } finally {
    dispose();
    updateViewport({ ...phone, keyboard: { height: 0 } });
  }
});

test('show, hide and show again mid-animation ends with the field above the keyboard', async () => {
  setCapabilities('android');
  updateViewport(phone);
  const fields: ElementNode[] = [];
  let column!: ElementNode;
  const dispose = render(() => {
    useFocusManager(undefined, keys);
    return (
      <Screen ref={column} gap={8}>
        {Array.from({ length: 12 }, () => (
          <view
            ref={(node: ElementNode) => fields.push(node)}
            width={300}
            height={56}
            color={0x3462a3ff}
            onEnter={() => {}}
          />
        ))}
      </Screen>
    );
  });
  try {
    await settle();
    const field = fields[10]!;
    field.setFocus();
    await settle();
    const layer = column.parent!;
    // Where the layer is drawn this frame: `layer.y` reads where a running
    // animation lands (core-engine-04, flipped in layout-u01).
    const drawnY = () => (layer.lng as unknown as { y: number }).y;
    const rest = field.lng.getWorldBounds!();
    // Long enough that two frames stay inside it on a loaded machine.
    const animation = { duration: 1500, easing: 'linear' };
    const animate = vi.spyOn(layer, 'animate');
    updateViewport({ ...phone, keyboard: { height: 336, animation } });
    await frame();
    await frame();
    const up = drawnY();
    expect(up).toBeLessThan(0);
    updateViewport({ ...phone, keyboard: { height: 0, animation } });
    await frame();
    await frame();
    // On its way back: the layer is neither at rest nor where the show sent it.
    expect(drawnY()).toBeLessThan(0);
    expect(drawnY()).toBeGreaterThan(-336);
    updateViewport({ ...phone, keyboard: { height: 336, animation } });
    expect(animate).toHaveBeenCalledTimes(3);
    await animate.mock.results[2]!.value.waitUntilStopped();
    await settle();
    const end = field.lng.getWorldBounds!();
    expect(end.y + end.height).toBeCloseTo(844 - 336 - 16, 5);
    expect(end.y).toBeCloseTo(rest.y + layer.y, 5);
  } finally {
    dispose();
    updateViewport({ ...phone, keyboard: { height: 0 } });
  }
});
