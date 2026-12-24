// Keyboard avoidance drawn by the WebGL renderer: a Screen moves the focused
// field up with the keyboard, in one renderer animation of its keyboard
// layer, and the field ends above the keyboard. Sampled from the composed
// frames (getWorldBounds), not from the props.
import type { ElementNode } from '@solid-multiplatform/platform';
import { Screen } from '@solid-multiplatform/platform/app';
import { useFocusManager } from '@solid-multiplatform/platform/primitives';
import { expect, test, vi } from 'vitest';
import { setCapabilities } from '../../src/sdk/capabilities';
import { updateViewport, type ViewportInput } from '../../src/sdk/viewport';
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
