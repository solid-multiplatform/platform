import { createRoot } from 'solid-js';
import {
  vi,
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  afterAll,
} from 'vitest';
import type { ElementNode } from '../src/core/elementNode.ts';

const suppressKeyUntilRelease =
  vi.fn<(e: KeyboardEvent | string | number, onRelease?: () => void) => void>();
// Vitest runs files in one worker without isolation, so useHold.ts may already
// be loaded with the real focus manager: load a fresh copy against the mock.
// Only the suppression latch is mocked: whether a key is held is the real
// focus manager's answer (isKeyHeld), fed by its own key listener below.
vi.resetModules();
vi.doMock('../src/core/focusManager.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/core/focusManager.ts')>()),
  suppressKeyUntilRelease: (...args: unknown[]) =>
    (suppressKeyUntilRelease as (...a: unknown[]) => void)(...args),
}));

const { useHold } = await import('../src/primitives/useHold.ts');
// The same fresh copies useHold reads.
const { useFocusManager } = await import('../src/core/focusManager.ts');
const { Config } = await import('../src/core/config.ts');

// The mock must not outlive this file: a later file in the same worker would
// load useHold against it, and its holds would never suppress the key.
afterAll(() => {
  vi.doUnmock('../src/core/focusManager.ts');
  vi.resetModules();
});

const down = { key: 'Enter', repeat: false } as KeyboardEvent;
const downRepeat = { key: 'Enter', repeat: true } as KeyboardEvent;
const target = { id: 'target' } as unknown as ElementNode;
const handlerElm = { id: 'handlerElm' } as unknown as ElementNode;

function setup(props: Partial<Parameters<typeof useHold>[0]> = {}) {
  const onEnter = vi.fn();
  const onHold = vi.fn();
  const onRelease = vi.fn();
  let api!: ReturnType<typeof useHold>;
  const dispose = createRoot((d) => {
    api = useHold({ onEnter, onHold, onRelease, holdThreshold: 200, ...props });
    return d;
  });
  const [startHold, releaseHold] = api;
  return { startHold, releaseHold, onEnter, onHold, onRelease, dispose };
}

describe('useHold', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    suppressKeyUntilRelease.mockClear();
  });
  afterEach(() => vi.useRealTimers());

  it('fires onEnter immediately on key-up before the threshold (tap)', () => {
    const { startHold, releaseHold, onEnter, onHold, dispose } = setup();
    startHold();
    releaseHold();
    expect(onEnter).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(500);
    expect(onHold).not.toHaveBeenCalled();
    dispose();
  });

  it('fires onEnter via the timer when key-up never arrives (webOS tap)', () => {
    const { startHold, onEnter, onHold, dispose } = setup();
    startHold(); // no releaseHold — key-up swallowed
    expect(onEnter).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(onEnter).toHaveBeenCalledTimes(1);
    expect(onHold).not.toHaveBeenCalled();
    dispose();
  });

  it('fires onHold (not onEnter) when held with auto-repeat', () => {
    const { startHold, releaseHold, onEnter, onHold, onRelease, dispose } =
      setup();
    startHold();
    startHold(downRepeat); // auto-repeat → key still held
    vi.advanceTimersByTime(200);
    expect(onHold).toHaveBeenCalledTimes(1);
    expect(onEnter).not.toHaveBeenCalled();
    releaseHold();
    expect(onRelease).toHaveBeenCalledTimes(1);
    dispose();
  });

  it('does not double-fire when key-up arrives after a hold', () => {
    const { startHold, releaseHold, onEnter, onHold, dispose } = setup();
    startHold();
    startHold(downRepeat);
    vi.advanceTimersByTime(200);
    releaseHold();
    expect(onHold).toHaveBeenCalledTimes(1);
    expect(onEnter).not.toHaveBeenCalled();
    dispose();
  });

  it('recovers on the next press after a key-up-less hold', () => {
    const { startHold, releaseHold, onEnter, onHold, dispose } = setup();
    // First press: held, no key-up ever delivered.
    startHold();
    startHold(downRepeat);
    vi.advanceTimersByTime(200);
    expect(onHold).toHaveBeenCalledTimes(1);
    // Second press: a fresh tap with key-up must still work.
    startHold();
    releaseHold();
    expect(onEnter).toHaveBeenCalledTimes(1);
    expect(onHold).toHaveBeenCalledTimes(1);
    dispose();
  });

  it('performOnEnterImmediately fires onEnter on key-down', () => {
    const { startHold, releaseHold, onEnter, dispose } = setup({
      performOnEnterImmediately: true,
    });
    startHold();
    expect(onEnter).toHaveBeenCalledTimes(1);
    releaseHold();
    expect(onEnter).toHaveBeenCalledTimes(1); // not double-fired
    dispose();
  });

  describe('holdRequiresRepeat', () => {
    it('resolves a repeat-less press as a tap when true', () => {
      const { startHold, onEnter, onHold, dispose } = setup({
        holdRequiresRepeat: true,
      });
      startHold(down); // no repeat, no key-up
      vi.advanceTimersByTime(200);
      expect(onEnter).toHaveBeenCalledTimes(1);
      expect(onHold).not.toHaveBeenCalled();
      dispose();
    });

    it('resolves a repeat-less press as a hold when false', () => {
      const { startHold, onEnter, onHold, dispose } = setup({
        holdRequiresRepeat: false,
      });
      startHold(down); // platform delivers neither key-up nor auto-repeat
      vi.advanceTimersByTime(200);
      expect(onHold).toHaveBeenCalledTimes(1);
      expect(onEnter).not.toHaveBeenCalled();
      dispose();
    });

    it('still resolves an early key-up as a tap when false', () => {
      const { startHold, releaseHold, onEnter, onHold, dispose } = setup({
        holdRequiresRepeat: false,
      });
      startHold(down);
      releaseHold();
      expect(onEnter).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(200);
      expect(onHold).not.toHaveBeenCalled();
      dispose();
    });
  });

  // The press goes through the focus manager's key listener, which is what
  // records a key as held, and then reaches startHold as a handler would.
  // Enter's repeats are consumed there: startHold never sees one.
  describe('with the focus manager', () => {
    type Listener = (event: KeyboardEvent) => void;
    let listeners: Record<string, Listener[]>;
    let disposeKeys: () => void;
    const keyUpReliable = Config.keyUpReliable;

    const fire = (type: 'keydown' | 'keyup', repeat = false) => {
      const event = { key: 'Enter', keyCode: 13, repeat } as KeyboardEvent;
      for (const listener of listeners[type]!) listener(event);
      return event;
    };

    beforeEach(() => {
      listeners = { keydown: [], keyup: [] };
      disposeKeys = createRoot((d) => {
        useFocusManager(undefined, {
          addEventListener: (type: string, l: Listener) =>
            listeners[type]!.push(l),
          removeEventListener: () => {},
        } as never);
        return d;
      });
    });
    afterEach(() => {
      disposeKeys(); // clears the held keys
      Config.keyUpReliable = keyUpReliable;
    });

    it('a held Enter with no repeat and no key-up is a hold where key-up is reliable', () => {
      Config.keyUpReliable = true;
      const { startHold, onEnter, onHold, dispose } = setup({
        holdThreshold: 500,
      });
      startHold(fire('keydown'));
      vi.advanceTimersByTime(600);
      expect(onHold).toHaveBeenCalledTimes(1);
      expect(onEnter).not.toHaveBeenCalled();
      dispose();
    });

    it('is a tap after the threshold where key-up can go missing (webOS)', () => {
      Config.keyUpReliable = false;
      const { startHold, onEnter, onHold, dispose } = setup({
        holdThreshold: 500,
      });
      startHold(fire('keydown'));
      vi.advanceTimersByTime(499);
      expect(onEnter).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(onEnter).toHaveBeenCalledTimes(1);
      expect(onHold).not.toHaveBeenCalled();
      dispose();
    });

    it('is a hold once a repeat arrives, though startHold never sees it', () => {
      Config.keyUpReliable = false;
      const { startHold, onEnter, onHold, dispose } = setup({
        holdThreshold: 500,
      });
      startHold(fire('keydown'));
      vi.advanceTimersByTime(400);
      fire('keydown', true);
      vi.advanceTimersByTime(100);
      expect(onHold).toHaveBeenCalledTimes(1);
      expect(onEnter).not.toHaveBeenCalled();
      dispose();
    });

    it('holdRequiresRepeat: true still waits for a repeat', () => {
      Config.keyUpReliable = true;
      const { startHold, onEnter, onHold, dispose } = setup({
        holdRequiresRepeat: true,
      });
      startHold(fire('keydown'));
      vi.advanceTimersByTime(200);
      expect(onEnter).toHaveBeenCalledTimes(1);
      expect(onHold).not.toHaveBeenCalled();

      startHold(fire('keydown'));
      fire('keydown', true);
      vi.advanceTimersByTime(200);
      expect(onHold).toHaveBeenCalledTimes(1);
      dispose();
    });

    it('a key-up that reaches only the focus manager makes it a tap', () => {
      Config.keyUpReliable = true;
      const { startHold, onEnter, onHold, dispose } = setup();
      startHold(fire('keydown'));
      // Focus moved: the key-up goes down another path, not to releaseHold.
      fire('keyup');
      vi.advanceTimersByTime(200);
      expect(onEnter).toHaveBeenCalledTimes(1);
      expect(onHold).not.toHaveBeenCalled();
      dispose();
    });
  });

  describe('key suppression after a hold', () => {
    it('suppresses the held key and fires onRelease via the latch', () => {
      const { startHold, onHold, onRelease, dispose } = setup();
      startHold(down);
      startHold(downRepeat);
      vi.advanceTimersByTime(200);
      expect(onHold).toHaveBeenCalledTimes(1);
      expect(suppressKeyUntilRelease).toHaveBeenCalledTimes(1);
      expect(suppressKeyUntilRelease.mock.calls[0]![0]).toBe(down);

      // The element that owns the hold is no longer in the focus path, so its
      // key-up never arrives. The latch delivers the release instead.
      expect(onRelease).not.toHaveBeenCalled();
      suppressKeyUntilRelease.mock.calls[0]![1]!();
      expect(onRelease).toHaveBeenCalledTimes(1);
      dispose();
    });

    it('does not fire onRelease twice when key-up also reaches the element', () => {
      const { startHold, releaseHold, onRelease, dispose } = setup();
      startHold(down);
      startHold(downRepeat);
      vi.advanceTimersByTime(200);
      // focusManager lifts suppression first, then propagates the key-up.
      suppressKeyUntilRelease.mock.calls[0]![1]!();
      releaseHold();
      expect(onRelease).toHaveBeenCalledTimes(1);
      dispose();
    });

    it('does not suppress when the press resolves as a tap', () => {
      const { startHold, releaseHold, dispose } = setup();
      startHold(down);
      releaseHold();
      vi.advanceTimersByTime(200);
      expect(suppressKeyUntilRelease).not.toHaveBeenCalled();
      dispose();
    });
  });

  describe('callback context', () => {
    it('passes the key-down event and elements through to onEnter', () => {
      const { startHold, releaseHold, onEnter, dispose } = setup();
      startHold(down, target, handlerElm);
      releaseHold();
      expect(onEnter).toHaveBeenCalledWith(down, target, handlerElm);
      dispose();
    });

    it('replays the key-down context to a timer-resolved onEnter', () => {
      const { startHold, onEnter, dispose } = setup();
      startHold(down, target, handlerElm); // no key-up
      vi.advanceTimersByTime(200);
      expect(onEnter).toHaveBeenCalledWith(down, target, handlerElm);
      dispose();
    });

    it('replays the key-down context to onHold and onRelease', () => {
      const { startHold, onHold, onRelease, dispose } = setup();
      startHold(down, target, handlerElm);
      startHold(downRepeat);
      vi.advanceTimersByTime(200);
      expect(onHold).toHaveBeenCalledWith(down, target, handlerElm);
      suppressKeyUntilRelease.mock.calls[0]![1]!();
      expect(onRelease).toHaveBeenCalledWith(down, target, handlerElm);
      dispose();
    });
  });
});
