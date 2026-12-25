import { ElementNode, Show } from '@solid-multiplatform/platform';
import { createSignal } from 'solid-js';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  useTransition,
  type TransitionOptions,
  type TransitionValues,
} from '../src/sdk/transition.js';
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

afterEach(() => vi.restoreAllMocks());

/** Where the backend has the node now; the element reads its targets. */
const live = (node: ElementNode) =>
  node.lng as unknown as { alpha: number; y: number };

describe('useTransition', () => {
  test('starts hidden and makes one renderer call on enter', async () => {
    const animate = vi.spyOn(ElementNode.prototype, 'animate');
    const view = mountTransition(false, { type: 'slide-up', distance: 20 });
    try {
      expect(view.transition.mounted()).toBe(false);
      expect(view.element()).toBeUndefined();
      view.setWhen(true);
      expect(view.transition.mounted()).toBe(true);
      expect(animate).toHaveBeenCalledTimes(1);
      expect(animate.mock.calls[0]?.[0]).toEqual({ alpha: 0.8, y: 40 });
      // The backend starts from the hidden pose; the element reads the run's
      // end values, its targets (core-engine-04).
      expect(live(view.element()).alpha).toBe(0);
      expect(live(view.element()).y).toBe(60);
      expect(view.element().alpha).toBeCloseTo(0.8);
      expect(view.element().y).toBe(40);
      const run = animate.mock.results[0]?.value;
      await run.waitUntilStopped();
      expect(live(view.element()).alpha).toBeCloseTo(0.8);
      expect(live(view.element()).y).toBe(40);
    } finally {
      view.dispose();
    }
  });

  test('an initially visible subtree exits in one call before unmounting', async () => {
    const animate = vi.spyOn(ElementNode.prototype, 'animate');
    const onExited = vi.fn();
    const view = mountTransition(true, { type: 'scale', onExited });
    try {
      expect(animate).not.toHaveBeenCalled();
      expect(view.element().scale).toBe(1.25);
      view.setWhen(false);
      expect(view.transition.mounted()).toBe(true);
      expect(onExited).not.toHaveBeenCalled();
      expect(animate).toHaveBeenCalledTimes(1);
      expect(animate.mock.calls[0]?.[0]).toEqual({ alpha: 0, scale: 1.2 });
      await animate.mock.results[0]?.value.waitUntilStopped();
      expect(view.transition.mounted()).toBe(false);
      expect(onExited).toHaveBeenCalledTimes(1);
    } finally {
      view.dispose();
    }
  });

  test('reopening resumes from the same element and suppresses a cancelled exit', async () => {
    const animate = vi.spyOn(ElementNode.prototype, 'animate');
    const onExited = vi.fn();
    const view = mountTransition(true, { type: 'slide-down', onExited });
    try {
      const original = view.element();
      view.setWhen(false);
      expect(animate.mock.calls[0]?.[0]).toEqual({ alpha: 0, y: 16 });
      const exit = animate.mock.results[0]?.value;
      await vi.waitFor(() => {
        expect(live(original).alpha).toBeLessThan(0.8);
        expect(live(original).alpha).toBeGreaterThan(0);
      });
      const current = { alpha: live(original).alpha, y: live(original).y };
      view.setWhen(true);
      expect(animate).toHaveBeenCalledTimes(2);
      expect(animate.mock.results[1]?.value).not.toBe(exit);
      await exit.waitUntilStopped();
      expect(exit.state).toBe('stopped');
      expect(view.transition.mounted()).toBe(true);
      expect(view.element()).toBe(original);
      expect({ alpha: live(original).alpha, y: live(original).y }).toEqual(
        current,
      );
      expect(onExited).not.toHaveBeenCalled();
    } finally {
      view.dispose();
    }
    expect(animate.mock.results[1]?.value.state).toBe('stopped');
  });

  test('zero-duration changes land and unmount synchronously', () => {
    const animate = vi.spyOn(ElementNode.prototype, 'animate');
    const onExited = vi.fn();
    const view = mountTransition(false, { duration: 0, onExited });
    try {
      view.setWhen(true);
      expect(view.element().alpha).toBeCloseTo(0.8);
      view.setWhen(false);
      expect(view.transition.mounted()).toBe(false);
      expect(onExited).toHaveBeenCalledTimes(1);
      expect(animate).not.toHaveBeenCalled();
    } finally {
      view.dispose();
    }
  });

  test('reduced motion: the slide lands at once and the exit fades', async () => {
    // The host's preferences service reports Reduce Motion.
    const system = fakePreferences({ reducedMotion: true });
    const view = mountTransition(true, { type: 'slide-up' });
    try {
      const animate = vi.spyOn(ElementNode.prototype, 'animate');
      view.setWhen(false);
      expect(animate).toHaveBeenCalledTimes(1);
      // Movement is replaced by a fade (HIG, Reduce Motion): y is there at
      // once, alpha fades out, and the subtree leaves when it has. The
      // element reads alpha's target; the backend is still fading.
      expect(view.element().y).toBe(64);
      expect(live(view.element()).y).toBe(64);
      expect(view.element().alpha).toBe(0);
      expect(live(view.element()).alpha).toBeGreaterThan(0);
      expect(view.transition.mounted()).toBe(true);
      await vi.waitFor(() => expect(view.transition.mounted()).toBe(false));
      expect(view.element().alpha).toBe(0);
    } finally {
      view.dispose();
      system.set({ reducedMotion: false });
      system.dispose();
    }
  });
});
