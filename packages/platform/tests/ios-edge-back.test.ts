import { createSignal } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { bindIOSEdgeBack } from '../hosts/ios/back.mjs';

afterEach(() => vi.unstubAllGlobals());

function setup(rtl = false) {
  const [wants, setWants] = createSignal(false);
  const back = { wants, handle: vi.fn() };
  const view = {
    effectiveUserInterfaceLayoutDirection: rtl ? 1 : 0,
    bounds: { size: { width: 400 } },
    addGestureRecognizer: vi.fn(),
    removeGestureRecognizer: vi.fn(),
  };
  let target: { onGesture?: (recognizer: unknown) => void };
  const gesture = { enabled: true, edges: 0 };
  vi.stubGlobal('NSObject', { extend: () => ({ new: () => ({}) }) });
  vi.stubGlobal('UIGestureRecognizer', {});
  vi.stubGlobal('interop', { types: { void: undefined } });
  vi.stubGlobal('UIScreenEdgePanGestureRecognizer', {
    alloc: () => ({
      initWithTargetAction(receiver: typeof target) {
        target = receiver;
        return gesture;
      },
    }),
  });
  const stop = bindIOSEdgeBack(view, back);
  return {
    back,
    view,
    gesture,
    setWants,
    stop,
    swipe: (distance: number, speed: number, state = 3) =>
      target?.onGesture?.({
        state,
        translationInView: () => ({ x: distance }),
        velocityInView: () => ({ x: speed }),
      }),
  };
}

it('enables the leading edge only while Back is available and commits only completed swipes', () => {
  const { back, view, gesture, setWants, swipe, stop } = setup();
  expect(view.addGestureRecognizer).toHaveBeenCalledWith(gesture);
  expect(gesture.edges).toBe(2);
  expect(gesture.enabled).toBe(false);
  swipe(100, 0);
  expect(back.handle).not.toHaveBeenCalled();

  setWants(true);
  expect(gesture.enabled).toBe(true);
  swipe(20, 40);
  swipe(100, 500, 4);
  expect(back.handle).not.toHaveBeenCalled();
  swipe(100, 0);
  swipe(30, 500);
  expect(back.handle).toHaveBeenCalledTimes(2);

  setWants(false);
  expect(gesture.enabled).toBe(false);
  stop();
  expect(view.removeGestureRecognizer).toHaveBeenCalledWith(gesture);
  swipe(100, 500);
  expect(back.handle).toHaveBeenCalledTimes(2);
});

it('uses the right edge and inward motion in a right-to-left layout', () => {
  const { back, gesture, setWants, swipe, stop } = setup(true);
  expect(gesture.edges).toBe(8);
  setWants(true);
  swipe(100, 0);
  expect(back.handle).not.toHaveBeenCalled();
  swipe(-100, 0);
  expect(back.handle).toHaveBeenCalledOnce();
  stop();
});
