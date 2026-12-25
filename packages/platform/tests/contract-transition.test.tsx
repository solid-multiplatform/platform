import { ElementNode, Show } from '@solid-multiplatform/platform';
import { createSignal } from 'solid-js';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  useTransition,
  type TransitionOptions,
  type TransitionValues,
} from '../src/sdk/transition.js';
import { motion } from '../src/core/motion/tokens.js';
import { fakePreferences } from './fake-preferences.js';
import { renderer } from './setup.js';

function mountTransition(
  initial: boolean,
  options: Omit<TransitionOptions, 'when'> = {},
) {
  const [when, setWhen] = createSignal(initial);
  let transition!: TransitionValues;
  let element!: ElementNode;
  const dispose = renderer.render(() => {
    transition = useTransition({ ...options, when });
    return (
      <Show when={transition.mounted()}>
        <view
          ref={(node: ElementNode) => {
            element = node;
            transition.ref(node);
          }}
          alpha={0.8}
          y={40}
          scale={1.25}
          width={200}
          height={120}
        />
      </Show>
    );
  });
  return { transition, setWhen, dispose, element: () => element };
}

/** The post-mutation pass (layout, then `onAfterLayout`) has run. */
const afterLayout = () =>
  new Promise<void>((resolve) => queueMicrotask(resolve));
const frame = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

afterEach(() => vi.restoreAllMocks());

/** Where the backend has the node now; the element reads its targets. */
const live = (node: ElementNode) =>
  node.lng as unknown as { alpha: number; y: number; translateY: number };

describe('useTransition', () => {
  test('starts hidden and enters after layout in one renderer call, on the render offset', async () => {
    const animate = vi.spyOn(ElementNode.prototype, 'animate');
    const slide = motion().presence['slide-up'];
    const view = mountTransition(false, { motion: 'slide-up' });
    try {
      expect(view.transition.mounted()).toBe(false);
      expect(view.element()).toBeUndefined();
      view.setWhen(true);
      expect(view.transition.mounted()).toBe(true);
      // Hidden at once; the run waits for layout.
      expect(view.element().alpha).toBe(0);
      expect(animate).not.toHaveBeenCalled();
      await afterLayout();
      expect(animate).toHaveBeenCalledTimes(1);
      // Rest is the app's alpha and no offset: y is layout's, never animated.
      expect(animate.mock.calls[0]?.[0]).toEqual({
        alpha: 0.8,
        translateY: 0,
      });
      expect(animate.mock.calls[0]?.[1]).toBe(slide.enter);
      expect(view.element().y).toBe(40);
      const run = animate.mock.results[0]?.value;
      await run.waitUntilStopped();
      expect(view.element().alpha).toBeCloseTo(0.8);
      expect(view.element().translateY).toBe(0);
      expect(view.element().y).toBe(40);
    } finally {
      view.dispose();
    }
  });

  test('an initially visible subtree exits in one call before unmounting', async () => {
    const animate = vi.spyOn(ElementNode.prototype, 'animate');
    const onExited = vi.fn();
    const scale = motion().presence.scale;
    const view = mountTransition(true, { motion: 'scale', onExited });
    try {
      expect(animate).not.toHaveBeenCalled();
      expect(view.element().scale).toBe(1.25);
      view.setWhen(false);
      expect(view.transition.mounted()).toBe(true);
      expect(onExited).not.toHaveBeenCalled();
      expect(animate).toHaveBeenCalledTimes(1);
      // The pose multiplies the app's own scale.
      expect(animate.mock.calls[0]?.[0]).toEqual({
        alpha: 0,
        scale: 1.25 * scale.from.scale!,
      });
      expect(animate.mock.calls[0]?.[1]).toBe(scale.exit);
      await animate.mock.results[0]?.value.waitUntilStopped();
      expect(view.transition.mounted()).toBe(false);
      expect(onExited).toHaveBeenCalledTimes(1);
    } finally {
      view.dispose();
    }
  });

  test('reopening mid-exit turns the same element round with its speed (motion-core-24)', async () => {
    const animate = vi.spyOn(ElementNode.prototype, 'animate');
    const onExited = vi.fn();
    // Slow and linear, so the exit's speed is known when it is reversed.
    const view = mountTransition(true, {
      motion: {
        from: { translateY: 100 },
        enter: { duration: 1000, easing: 'ease-in-out' },
        exit: { duration: 1000, easing: 'linear' },
      },
      onExited,
    });
    try {
      const original = view.element();
      view.setWhen(false);
      expect(animate.mock.calls[0]?.[0]).toEqual({ translateY: 100 });
      const exit = animate.mock.results[0]?.value;
      await vi.waitFor(() =>
        expect(live(original).translateY).toBeGreaterThan(20),
      );
      const reversed = live(original).translateY;
      view.setWhen(true);
      expect(animate).toHaveBeenCalledTimes(2);
      expect(animate.mock.calls[1]?.[0]).toEqual({ translateY: 0 });
      // The exit is taken over, not stopped first: the re-entry carries its
      // speed and goes on down for a moment before it turns round. A
      // re-entry from rest would rise at once.
      await frame();
      await frame();
      expect(live(original).translateY).toBeGreaterThan(reversed);
      await exit.waitUntilStopped();
      expect(exit.state).toBe('stopped');
      expect(view.transition.mounted()).toBe(true);
      expect(view.element()).toBe(original);
      await animate.mock.results[1]?.value.waitUntilStopped();
      expect(live(original).translateY).toBe(0);
      expect(onExited).not.toHaveBeenCalled();
    } finally {
      view.dispose();
    }
  });

  test('zero-duration changes land and unmount synchronously', async () => {
    const animate = vi.spyOn(ElementNode.prototype, 'animate');
    const onExited = vi.fn();
    const instant = { duration: 0, easing: 'linear' };
    const view = mountTransition(false, {
      motion: { from: { alpha: 0 }, enter: instant, exit: instant },
      onExited,
    });
    try {
      view.setWhen(true);
      await afterLayout();
      expect(view.element().alpha).toBeCloseTo(0.8);
      view.setWhen(false);
      expect(view.transition.mounted()).toBe(false);
      expect(onExited).toHaveBeenCalledTimes(1);
      expect(animate).not.toHaveBeenCalled();
    } finally {
      view.dispose();
    }
  });

  test('closed before it entered: unmounted at once, nothing run', async () => {
    const animate = vi.spyOn(ElementNode.prototype, 'animate');
    const onExited = vi.fn();
    const view = mountTransition(false, { motion: 'slide-up', onExited });
    try {
      view.setWhen(true);
      view.setWhen(false);
      expect(view.transition.mounted()).toBe(false);
      expect(onExited).toHaveBeenCalledTimes(1);
      await afterLayout();
      expect(animate).not.toHaveBeenCalled();
    } finally {
      view.dispose();
    }
  });

  test('reduced motion: the slide fades where it is, in and out', async () => {
    // The host's preferences service reports Reduce Motion.
    const system = fakePreferences({ reducedMotion: true });
    const view = mountTransition(true, { motion: 'slide-up' });
    try {
      const animate = vi.spyOn(ElementNode.prototype, 'animate');
      view.setWhen(false);
      expect(animate).toHaveBeenCalledTimes(1);
      // Movement is replaced by a fade (HIG, Reduce Motion): the exit asks
      // for alpha only, so the view never jumps to the slide's offset; it
      // fades out where it is, and the subtree leaves when it has.
      expect(animate.mock.calls[0]?.[0]).toEqual({ alpha: 0 });
      expect(live(view.element()).translateY).toBe(0);
      expect(view.element().y).toBe(40);
      // The element reads alpha's target; the backend is still fading.
      expect(view.element().alpha).toBe(0);
      expect(live(view.element()).alpha).toBeGreaterThan(0);
      expect(view.transition.mounted()).toBe(true);
      await vi.waitFor(() => expect(view.transition.mounted()).toBe(false));
      expect(live(view.element()).alpha).toBe(0);
      expect(live(view.element()).translateY).toBe(0);
      // And back in: from alpha 0 where layout put it, no offset at any time.
      view.setWhen(true);
      const entering = view.element();
      expect(live(entering).alpha).toBe(0);
      await vi.waitFor(() => expect(live(entering).alpha).toBeCloseTo(0.8));
      expect(animate.mock.calls.at(-1)?.[0]).toEqual({ alpha: 0.8 });
      expect(live(entering).translateY).toBe(0);
    } finally {
      view.dispose();
      system.set({ reducedMotion: false });
      system.dispose();
    }
  });
});
