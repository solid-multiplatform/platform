// The Siri Remote binding (src/hosts/nativescript/remote.ts) against stand-ins
// for the NativeScript tvOS runtime: the gesture recognizers it adds to the
// root view controller's view are driven with presses the way UIKit drives
// them, and the state each one ends in is what UIKit would act on. A
// recognizer that fails leaves its press to the system, which on tvOS is the
// Home screen.
//
// Menu goes to the host's Back dispatcher: one press runs the dispatcher's
// chain once (screen handlers, one synthetic Back through the focus path,
// screen history, then nothing, so the system goes Home). The scene here is
// real: a focus manager listening on the key bridge, a Modal, and a screen
// history over the native host's memory history.
//
// The touch surface is one pan recognizer driven state by state with the
// translation and velocity UIKit would report: a glide steps an arrow per
// step distance, a flick coasts on fake timers, and no timer is left once
// the coast is over.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSignal, Show, type Accessor } from 'solid-js';
import * as lng from '@solid-multiplatform/platform';
import { Modal, Row } from '@solid-multiplatform/platform/primitives';
import { useFocusManager } from '@solid-multiplatform/platform/focusManager';
import { HostScope } from '../src/app/context.js';
import { setFocusPath } from '../src/core/focusManager.js';
import {
  createScreenHistory,
  type ScreenHistory,
} from '../src/primitives/screenHistory.js';
import { setCapabilities } from '../src/sdk/capabilities.js';
import { bindMediaKeys } from '../src/sdk/media.js';
import {
  KeyBridge,
  type KeyBridgeEvent,
} from '../src/hosts/nativescript/KeyBridge.js';
import {
  bindRemote,
  type RemotePress,
  type RemoteOptions,
} from '../src/hosts/nativescript/remote.js';
import { createMemoryHistory } from '../hosts/nativescript/history.mjs';
import { renderer, waitForUpdate } from './setup.js';

// UIGestureRecognizerState
const BEGAN = 1;
const ENDED = 3;
const CANCELLED = 4;
const FAILED = 5;

// UIPressType
const UP = 0;
const DOWN = 1;
const RIGHT = 3;
const SELECT = 4;
const MENU = 5;
const PLAY_PAUSE = 6;

type Presses = {
  allObjects: { count: number; objectAtIndex(index: number): { type: number } };
};

interface Recognizer {
  allowedPressTypes: number[];
  delegate: Delegate | null;
  state: number;
  pressesBeganWithEvent(presses: Presses, event: object): void;
  pressesEndedWithEvent(presses: Presses, event: object): void;
  pressesCancelledWithEvent(presses: Presses, event: object): void;
}

interface Delegate {
  gestureRecognizerShouldRecognizeSimultaneouslyWithGestureRecognizer(
    recognizer: object,
    other: object,
  ): boolean;
  gestureRecognizerShouldReceiveTouch(
    recognizer: object,
    touch: object,
  ): boolean;
}

/** An `NSSet` of presses, as `pressesBegan:withEvent:` receives it. */
const presses = (...types: number[]): Presses => ({
  allObjects: {
    count: types.length,
    objectAtIndex: (index) => ({ type: types[index]! }),
  },
});

class FakeRecognizer {
  allowedPressTypes: number[] = [];
  delegate: object | null = null;
  state = 0;
}

/** A `UIPanGestureRecognizer`: the state and motion the test sets. */
class FakePan {
  allowedTouchTypes: number[] = [];
  delegate: Delegate | null = null;
  state = 0;
  translation = { x: 0, y: 0 };
  velocity = { x: 0, y: 0 };
  /** The views the binding measured in. */
  views = new Set<object>();
  constructor(
    readonly target: object,
    readonly action: string,
  ) {}
  translationInView(view: object) {
    this.views.add(view);
    return this.translation;
  }
  velocityInView(view: object) {
    this.views.add(view);
    return this.velocity;
  }
}

// One object for the whole file: bindRemote makes its classes once per
// runtime, keyed by this global.
const UIGestureRecognizer = {
  extend(methods: object) {
    class Press extends FakeRecognizer {}
    Object.assign(Press.prototype, methods);
    return Press;
  },
};
const NSObject = {
  extend(methods: object) {
    class Native {}
    Object.assign(Native.prototype, methods);
    return Native;
  },
};
const UIPanGestureRecognizer = {
  alloc: () => ({
    initWithTargetAction: (target: object, action: string) =>
      new FakePan(target, action),
  }),
};

/** UIKit's Reduce Motion setting. */
let reduceMotion = false;

function stubRuntime() {
  reduceMotion = false;
  vi.stubGlobal('NSObject', NSObject);
  vi.stubGlobal('UIGestureRecognizer', UIGestureRecognizer);
  vi.stubGlobal('UIPanGestureRecognizer', UIPanGestureRecognizer);
  vi.stubGlobal('UIGestureRecognizerDelegate', {});
  vi.stubGlobal('UIAccessibilityIsReduceMotionEnabled', () => reduceMotion);
  vi.stubGlobal('interop', { types: { void: 'v', id: '@' } });
}

/** The app's window, with the root view the recognizers go on. */
function fakeWindow() {
  const attached = new Set<Recognizer>();
  const view = {
    addGestureRecognizer: (recognizer: object) =>
      attached.add(recognizer as Recognizer),
    removeGestureRecognizer: (recognizer: object) =>
      attached.delete(recognizer as Recognizer),
  };
  const window = {
    rootViewController: { view },
    addGestureRecognizer: () => {
      throw new Error('the window sees no press: use its root view');
    },
    removeGestureRecognizer: () => {},
  };
  return { window, attached };
}

/** A bridge that records every event it raises, before any listener. */
function recordedBridge() {
  const bridge = new KeyBridge();
  const seen: string[] = [];
  const record = (event: KeyBridgeEvent) =>
    seen.push(event.type + ' ' + event.key + (event.repeat ? ' repeat' : ''));
  bridge.addEventListener('keydown', record);
  bridge.addEventListener('keyup', record);
  return { bridge, seen };
}

function bind(options?: RemoteOptions) {
  stubRuntime();
  const { bridge, seen } = recordedBridge();
  const { window, attached } = fakeWindow();
  const reported: RemotePress[] = [];
  const binding = bindRemote(bridge, window, {
    ...options,
    onPress: (press) => reported.push(press),
  });
  const recognizerFor = (type: number): Recognizer => {
    for (const recognizer of attached)
      if (recognizer.allowedPressTypes?.[0] === type) return recognizer;
    throw new Error('no recognizer for press type ' + type);
  };
  /** Runs one phase of a press of `type` and returns the state it left. */
  const phase = (
    type: number,
    method:
      | 'pressesBeganWithEvent'
      | 'pressesEndedWithEvent'
      | 'pressesCancelledWithEvent',
  ): number => {
    const recognizer = recognizerFor(type);
    recognizer[method](presses(type), {});
    return recognizer.state;
  };
  const pan = (): FakePan => {
    for (const recognizer of attached)
      if (recognizer instanceof FakePan) return recognizer;
    throw new Error('no pan recognizer');
  };
  /** A finger lands: UIKit asks the delegate for each recognizer. */
  const touch = () => {
    for (const recognizer of attached)
      expect(
        recognizer.delegate!.gestureRecognizerShouldReceiveTouch(
          recognizer,
          {},
        ),
      ).toBe(true);
  };
  /** The pan reports `state` with this travel, then calls its action. */
  const panned = (state: number, x: number, y: number, vx = 0, vy = 0) => {
    const recognizer = pan();
    recognizer.state = state;
    recognizer.translation = { x, y };
    recognizer.velocity = { x: vx, y: vy };
    const target = recognizer.target as Record<string, (r: object) => void>;
    target[recognizer.action]!(recognizer);
  };
  return {
    bridge,
    seen,
    attached,
    reported,
    binding,
    recognizerFor,
    pan,
    touch,
    panned,
    began: (type: number) => phase(type, 'pressesBeganWithEvent'),
    ended: (type: number) => phase(type, 'pressesEndedWithEvent'),
    cancelled: (type: number) => phase(type, 'pressesCancelledWithEvent'),
  };
}

/**
 * The scene a tvOS app runs: a focus manager on the key bridge, a screen
 * history over the native host's memory history, registered with the
 * dispatcher, and an optional Modal over it.
 */
function mountScene(
  bridge: KeyBridge,
  back: lng.BackDispatcher,
  modal?: { open: Accessor<boolean>; close: () => void },
) {
  const history = createMemoryHistory('/');
  let screen!: ScreenHistory<undefined>;
  function Screens() {
    screen = createScreenHistory<undefined>({
      capture: () => undefined,
      restore: () => undefined,
      fallbackPath: '/',
    });
    return (
      <view width={1920} height={1080}>
        {/* Each screen mounts afresh and takes focus, as a route does. */}
        <Show keyed when={screen.current().path}>
          {() => <view width={100} height={40} autofocus />}
        </Show>
        {modal !== undefined && (
          <Modal
            visible={modal.open}
            label="Confirm"
            onRequestClose={modal.close}
          >
            <view width={320} height={200} />
          </Modal>
        )}
      </view>
    );
  }
  const dispose = renderer.render(() => {
    useFocusManager(undefined, bridge);
    return (
      <HostScope.Provider value={{ history, back }}>
        <Screens />
      </HostScope.Provider>
    );
  });
  return { screen: () => screen, history, dispose };
}

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const run of cleanup.splice(0)) run();
  setFocusPath([]);
  setCapabilities('web');
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('bindRemote: Menu through the Back dispatcher', () => {
  // A remote's Backspace is Back here: a Modal closes on a real one too, so
  // a Menu that also reached the bridge would close it twice.
  beforeEach(() => setCapabilities('apple-tv'));

  it('pops a pushed screen once and consumes the press, with no key on the bridge', async () => {
    const back = lng.createBackDispatcher();
    const handle = vi.spyOn(back, 'handle');
    const remote = bind({ back });
    cleanup.push(() => remote.binding.unbind());
    const scene = mountScene(remote.bridge, back);
    cleanup.push(scene.dispose);
    await waitForUpdate();
    scene.screen().push('/detail');
    await waitForUpdate();
    expect(scene.history.read().path).toBe('/detail');

    expect(remote.began(MENU)).toBe(BEGAN);
    expect(handle).toHaveBeenCalledTimes(1);
    expect(scene.screen().current().path).toBe('/');
    expect(scene.history.read().path).toBe('/');
    expect(remote.ended(MENU)).toBe(ENDED);
    // The focus manager listens on the bridge: a Menu there would be a
    // second Back after the dispatcher's own synthetic one.
    expect(remote.seen).toEqual([]);
    expect(remote.reported).toEqual([
      { key: 'Backspace', phase: 'back', handled: true, passed: false },
    ]);
  });

  it('fails at the root, so the system goes Home, and still sends no key', async () => {
    const back = lng.createBackDispatcher();
    const remote = bind({ back });
    cleanup.push(() => remote.binding.unbind());
    const scene = mountScene(remote.bridge, back);
    cleanup.push(scene.dispose);
    await waitForUpdate();

    expect(remote.began(MENU)).toBe(FAILED);
    expect(remote.seen).toEqual([]);
    expect(remote.reported).toEqual([
      { key: 'Backspace', phase: 'back', handled: false, passed: true },
    ]);
  });

  it('is one Back however long Menu is held', async () => {
    const back = lng.createBackDispatcher();
    const handle = vi.spyOn(back, 'handle');
    const remote = bind({ back });
    cleanup.push(() => remote.binding.unbind());
    const scene = mountScene(remote.bridge, back);
    cleanup.push(scene.dispose);
    await waitForUpdate();
    scene.screen().push('/a');
    scene.screen().push('/b');
    await waitForUpdate();

    vi.useFakeTimers();
    expect(remote.began(MENU)).toBe(BEGAN);
    vi.advanceTimersByTime(2000);
    expect(remote.ended(MENU)).toBe(ENDED);
    expect(handle).toHaveBeenCalledTimes(1);
    expect(scene.screen().current().path).toBe('/a');
    expect(remote.seen).toEqual([]);
  });

  it('lets an open Modal on the focus path take Menu before navigation', async () => {
    const back = lng.createBackDispatcher();
    const remote = bind({ back });
    cleanup.push(() => remote.binding.unbind());
    const [open, setOpen] = createSignal(false);
    const close = vi.fn(() => setOpen(false));
    const scene = mountScene(remote.bridge, back, { open, close });
    cleanup.push(scene.dispose);
    await waitForUpdate();
    scene.screen().push('/detail');
    await waitForUpdate();
    setOpen(true);
    await waitForUpdate();

    expect(remote.began(MENU)).toBe(BEGAN);
    remote.ended(MENU);
    // Once: the dialog saw the dispatcher's synthetic Back, and no real
    // Backspace reached the focus manager through the bridge.
    expect(close).toHaveBeenCalledTimes(1);
    expect(scene.screen().current().path).toBe('/detail');
    await waitForUpdate();

    expect(remote.began(MENU)).toBe(BEGAN);
    expect(close).toHaveBeenCalledTimes(1);
    expect(scene.screen().current().path).toBe('/');
    expect(remote.seen).toEqual([]);
  });

  it('runs handlers the screens pushed before the focus path', () => {
    const back = lng.createBackDispatcher();
    const remote = bind({ back });
    cleanup.push(() => remote.binding.unbind());
    const focused = vi.fn(() => true);
    setFocusPath([{ onBack: focused }] as never);
    const remove = back.push(() => true);

    expect(remote.began(MENU)).toBe(BEGAN);
    expect(focused).not.toHaveBeenCalled();
    remove();
    remote.ended(MENU);
    expect(remote.began(MENU)).toBe(BEGAN);
    expect(focused).toHaveBeenCalledTimes(1);
  });

  it('pops one screen per press in a quick run of presses, then fails at the root', async () => {
    const back = lng.createBackDispatcher();
    const remote = bind({ back });
    cleanup.push(() => remote.binding.unbind());
    const scene = mountScene(remote.bridge, back);
    cleanup.push(scene.dispose);
    await waitForUpdate();
    scene.screen().push('/a');
    scene.screen().push('/b');
    scene.screen().push('/c');
    await waitForUpdate();

    // No frame between presses: each one is still exactly one Back.
    const paths: string[] = [];
    for (let press = 0; press < 3; press++) {
      expect(remote.began(MENU)).toBe(BEGAN);
      expect(remote.ended(MENU)).toBe(ENDED);
      paths.push(scene.screen().current().path);
    }
    expect(paths).toEqual(['/b', '/a', '/']);
    expect(remote.began(MENU)).toBe(FAILED);
    expect(scene.history.read().path).toBe('/');
    expect(remote.seen).toEqual([]);
  });

  it('lets a raw onKeyPress on the focus path take Menu, which wants() cannot see', () => {
    const back = lng.createBackDispatcher();
    const remote = bind({ back });
    cleanup.push(() => remote.binding.unbind());
    const navigate = vi.fn(() => true);
    back.onBack(navigate, () => false);
    const raw = vi.fn((event: KeyboardEvent) => event.key === 'Backspace');
    setFocusPath([{ onKeyPress: raw }] as never);

    // Deciding up front from wants() would have failed this press, and the
    // system would have left the app under the focused element's handler.
    expect(back.wants()).toBe(false);
    expect(remote.began(MENU)).toBe(BEGAN);
    expect(raw).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
    expect(remote.seen).toEqual([]);
  });

  it('leaves a held arrow repeating while Menu goes back', () => {
    const back = { handle: vi.fn(() => true) };
    const remote = bind({ back });
    cleanup.push(() => remote.binding.unbind());
    vi.useFakeTimers();
    expect(remote.began(DOWN)).toBe(BEGAN);
    vi.advanceTimersByTime(400);
    expect(remote.began(MENU)).toBe(BEGAN);
    expect(remote.ended(MENU)).toBe(ENDED);
    vi.advanceTimersByTime(80);
    expect(remote.ended(DOWN)).toBe(ENDED);
    expect(back.handle).toHaveBeenCalledTimes(1);
    expect(remote.seen).toEqual([
      'keydown ArrowDown',
      'keydown ArrowDown repeat',
      'keydown ArrowDown repeat',
      'keyup ArrowDown',
    ]);
  });

  it('ends a cancelled Menu press without a key', () => {
    const back = { handle: vi.fn(() => true) };
    const remote = bind({ back });
    cleanup.push(() => remote.binding.unbind());
    expect(remote.began(MENU)).toBe(BEGAN);
    expect(remote.cancelled(MENU)).toBe(CANCELLED);
    expect(back.handle).toHaveBeenCalledTimes(1);
    expect(remote.seen).toEqual([]);
  });

  it('leaves the other buttons on the bridge', () => {
    const back = { handle: vi.fn(() => true) };
    const remote = bind({ back });
    cleanup.push(() => remote.binding.unbind());
    expect(remote.began(SELECT)).toBe(BEGAN);
    expect(remote.ended(SELECT)).toBe(ENDED);
    expect(back.handle).not.toHaveBeenCalled();
    expect(remote.seen).toEqual(['keydown Enter', 'keyup Enter']);
  });
});

describe('bindRemote without a dispatcher', () => {
  it('fails an unhandled Menu after one keydown and keyup', () => {
    const remote = bind();
    cleanup.push(() => remote.binding.unbind());
    expect(remote.began(MENU)).toBe(FAILED);
    expect(remote.seen).toEqual(['keydown Backspace', 'keyup Backspace']);
  });

  it('consumes a handled Menu as one press that never repeats', () => {
    const remote = bind();
    cleanup.push(() => remote.binding.unbind());
    remote.bridge.addEventListener('keydown', (event) => {
      if (event.key === 'Backspace') event.preventDefault();
    });
    vi.useFakeTimers();
    expect(remote.began(MENU)).toBe(BEGAN);
    vi.advanceTimersByTime(2000);
    expect(remote.ended(MENU)).toBe(ENDED);
    expect(remote.seen).toEqual(['keydown Backspace', 'keyup Backspace']);
  });
});

describe('bindRemote buttons', () => {
  it('repeats a held arrow through the bridge until it is released', () => {
    const remote = bind();
    cleanup.push(() => remote.binding.unbind());
    vi.useFakeTimers();
    expect(remote.began(RIGHT)).toBe(BEGAN);
    vi.advanceTimersByTime(400 + 80 * 2);
    expect(remote.ended(RIGHT)).toBe(ENDED);
    vi.advanceTimersByTime(1000);
    expect(remote.seen).toEqual([
      'keydown ArrowRight',
      'keydown ArrowRight repeat',
      'keydown ArrowRight repeat',
      'keydown ArrowRight repeat',
      'keyup ArrowRight',
    ]);
  });

  it('releases a held arrow when UIKit cancels the press', () => {
    const remote = bind();
    cleanup.push(() => remote.binding.unbind());
    remote.began(UP);
    expect(remote.cancelled(UP)).toBe(CANCELLED);
    expect(remote.bridge.isDown('ArrowUp')).toBe(false);
    expect(remote.seen).toEqual(['keydown ArrowUp', 'keyup ArrowUp']);
  });

  it('consumes play/pause an app handled and leaves an unhandled one to the system', () => {
    const remote = bind();
    cleanup.push(() => remote.binding.unbind());
    expect(remote.began(PLAY_PAUSE)).toBe(FAILED);
    expect(remote.reported.at(-1)).toEqual({
      key: 'MediaPlayPause',
      phase: 'tap',
      handled: false,
      passed: true,
    });

    const played = vi.fn();
    const unbind = bindMediaKeys({ playpause: played }, remote.bridge as never);
    vi.useFakeTimers();
    expect(remote.began(PLAY_PAUSE)).toBe(BEGAN);
    vi.advanceTimersByTime(2000);
    expect(remote.ended(PLAY_PAUSE)).toBe(ENDED);
    unbind();
    expect(played).toHaveBeenCalledTimes(1);
    expect(remote.seen).toEqual([
      'keydown MediaPlayPause',
      'keyup MediaPlayPause',
      'keydown MediaPlayPause',
      'keyup MediaPlayPause',
    ]);
  });

  it('recognizes two buttons at once, and each with the touch surface', () => {
    const remote = bind();
    cleanup.push(() => remote.binding.unbind());
    const down = remote.recognizerFor(DOWN);
    const select = remote.recognizerFor(SELECT);
    const pan = remote.pan();
    const delegate = down.delegate!;
    const simultaneous = (a: object, b: object) =>
      delegate.gestureRecognizerShouldRecognizeSimultaneouslyWithGestureRecognizer(
        a,
        b,
      );
    expect(simultaneous(down, select)).toBe(true);
    // The pan never waits on a button, which stays undecided until a press.
    expect(simultaneous(down, pan)).toBe(true);
    expect(simultaneous(pan, select)).toBe(true);
    expect(pan.delegate).toBe(delegate);
    // Nobody else's recognizer.
    expect(simultaneous(down, new FakeRecognizer())).toBe(false);

    // Select while Down is held: both reach the bridge.
    expect(remote.began(DOWN)).toBe(BEGAN);
    expect(remote.began(SELECT)).toBe(BEGAN);
    remote.ended(SELECT);
    remote.ended(DOWN);
    expect(remote.seen).toEqual([
      'keydown ArrowDown',
      'keydown Enter',
      'keyup Enter',
      'keyup ArrowDown',
    ]);
  });

  it('ignores presses of other types', () => {
    const remote = bind();
    cleanup.push(() => remote.binding.unbind());
    const right = remote.recognizerFor(RIGHT);
    right.pressesBeganWithEvent(presses(SELECT), {});
    expect(right.state).toBe(0);
    expect(remote.seen).toEqual([]);
  });

  it('unbind removes every recognizer and silences them', () => {
    const remote = bind();
    const recognizers = [...remote.attached];
    // Seven buttons and the touch surface's pan.
    expect(recognizers).toHaveLength(8);
    remote.binding.unbind();
    expect(remote.attached.size).toBe(0);
    for (const recognizer of recognizers) {
      expect(recognizer.delegate).toBe(null);
      if (recognizer instanceof FakePan) continue;
      recognizer.pressesBeganWithEvent(
        presses(...recognizer.allowedPressTypes),
        {},
      );
      expect(recognizer.state).toBe(0);
    }
    expect(remote.seen).toEqual([]);
  });
});

// UIGestureRecognizerState of the pan.
const CHANGED = 2;

/** The decay's time constant at the default rate, 0.998 per ms. */
const TAU = -1 / Math.log(0.998);

/** When a coast from `speed` (points per ms) crosses `distance` points. */
const crossing = (distance: number, speed: number) =>
  -TAU * Math.log(1 - distance / (speed * TAU));

/** UIKit's velocity floor, points per ms: where a deceleration ends. */
const FLOOR = 0.01;

/** One 60 Hz frame: UIKit calls the pan's action at most once a frame. */
const FRAME = 1000 / 60;

describe('bindRemote: the touch surface', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  /**
   * Drags through `points`, from a pan that began at the first, one action
   * a frame as UIKit calls it.
   */
  function drag(remote: ReturnType<typeof bind>, points: [number, number][]) {
    remote.touch();
    const [first, ...rest] = points;
    remote.panned(BEGAN, first![0], first![1]);
    for (const [x, y] of rest) {
      vi.advanceTimersByTime(FRAME);
      remote.panned(CHANGED, x, y);
    }
  }

  it('steps one arrow per step distance on the axis it moved along, held until the finger lifts', () => {
    const remote = bind();
    cleanup.push(() => remote.binding.unbind());
    // 3.5 steps of 300 points to the right, drifting 200 points down, in
    // moves of 50: the drift is less than the travel, and never a step.
    const points: [number, number][] = [];
    for (let x = 25; x <= 1050; x += 25) points.push([x, (x * 200) / 1050]);
    drag(remote, points);
    expect(remote.seen).toEqual([
      'keydown ArrowRight',
      'keydown ArrowRight repeat',
      'keydown ArrowRight repeat',
    ]);
    // The arrow is held, with no timer of the bridge's: the steps are the
    // repeats.
    expect(remote.bridge.isDown('ArrowRight')).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(2000);
    expect(remote.seen).toHaveLength(3);

    remote.panned(ENDED, 1050, 200);
    expect(remote.seen.at(-1)).toBe('keyup ArrowRight');
    expect(remote.seen).toHaveLength(4);
    expect(vi.getTimerCount()).toBe(0);
    expect(remote.reported.map((press) => press.phase)).toEqual([
      'glide',
      'glide',
      'glide',
    ]);
    // Measured in the view the recognizers are on.
    expect([...remote.pan().views]).toHaveLength(1);
    expect(remote.pan().allowedTouchTypes).toEqual([1]); // indirect
  });

  it('chooses the axis once the finger has moved, and keeps it', () => {
    const remote = bind();
    cleanup.push(() => remote.binding.unbind());
    // Under the lock distance on both axes: no axis yet.
    drag(remote, [
      [10, 12],
      [15, 20],
      // Now down is the larger: the axis is y, and x travel is never a step.
      [20, 40],
      [700, 320],
    ]);
    expect(remote.seen).toEqual(['keydown ArrowDown']);
    // Two boundaries up in one frame: the second step comes a frame later.
    vi.advanceTimersByTime(FRAME);
    remote.panned(CHANGED, 700, -310);
    expect(remote.seen).toEqual([
      'keydown ArrowDown',
      'keyup ArrowDown',
      'keydown ArrowUp',
    ]);
    vi.advanceTimersByTime(FRAME);
    expect(remote.seen.at(-1)).toBe('keydown ArrowUp repeat');
    remote.panned(ENDED, 700, -310);
    expect(remote.seen.at(-1)).toBe('keyup ArrowUp');
  });

  it('steps back the other way as a fresh press when the finger turns', () => {
    const remote = bind();
    cleanup.push(() => remote.binding.unbind());
    drag(remote, [
      [30, 0],
      [650, 0],
      [0, 0],
    ]);
    remote.panned(ENDED, 0, 0);
    // The finger turned back two boundaries in one frame, a frame after
    // the last step, and lifted: both steps are owed, raised a frame apart,
    // and the arrow is let go after them.
    expect(remote.seen).toEqual([
      'keydown ArrowRight',
      'keydown ArrowRight repeat',
    ]);
    expect(remote.bridge.isDown('ArrowRight')).toBe(true);
    vi.runAllTimers();
    expect(vi.getTimerCount()).toBe(0);
    expect(remote.seen).toEqual([
      'keydown ArrowRight',
      'keydown ArrowRight repeat',
      'keyup ArrowRight',
      'keydown ArrowLeft',
      'keydown ArrowLeft repeat',
      'keyup ArrowLeft',
    ]);
  });

  it('lets a flick coast a finite number of slowing steps, then leaves no timer', () => {
    const remote = bind();
    cleanup.push(() => remote.binding.unbind());
    const times: number[] = [];
    remote.bridge.addEventListener('keydown', () => times.push(Date.now()));
    drag(remote, [
      [30, 0],
      [320, 0],
    ]);
    expect(remote.seen).toEqual(['keydown ArrowRight']);
    const released = Date.now();
    // 3000 points per second: a reach of 3·τ ≈ 1498 points. The next
    // boundary is 280 points on (the finger lifted 20 past one), then one
    // every 300: 280, 580, 880, 1180 and 1480 are under the reach.
    remote.panned(ENDED, 320, 0, 3000, 0);
    expect(vi.getTimerCount()).toBe(1);
    // About 103 ms: not before, at once after.
    vi.advanceTimersByTime(Math.floor(crossing(280, 3)) - 1);
    expect(remote.seen).toHaveLength(1);
    vi.advanceTimersByTime(2);
    expect(remote.seen.at(-1)).toBe('keydown ArrowRight repeat');
    vi.runAllTimers();
    expect(remote.seen).toEqual([
      'keydown ArrowRight',
      ...Array(5).fill('keydown ArrowRight repeat'),
      'keyup ArrowRight',
    ]);
    expect(vi.getTimerCount()).toBe(0);
    expect(remote.bridge.isDown('ArrowRight')).toBe(false);
    expect(remote.reported.map((press) => press.phase)).toEqual([
      'glide',
      ...Array(5).fill('coast'),
    ]);
    // Each step at the moment the decayed distance crosses its boundary, so
    // they come further and further apart.
    const coast = times.slice(1).map((time) => time - released);
    const expected = [280, 580, 880, 1180, 1480].map((distance) =>
      crossing(distance, 3),
    );
    coast.forEach((time, i) => expect(time).toBeCloseTo(expected[i]!, -1));
    for (let i = 1; i < coast.length; i++)
      expect(coast[i]! - coast[i - 1]!).toBeGreaterThan(
        i === 1 ? coast[0]! : coast[i - 1]! - coast[i - 2]!,
      );
  });

  it('coasts the way the flick went, from where the finger lifted', () => {
    const remote = bind();
    cleanup.push(() => remote.binding.unbind());
    drag(remote, [
      [30, 0],
      [400, 0],
    ]);
    // Flicked back left at 1 point per ms: a reach of about 500 points, and
    // the boundary behind is 100 + 300 points away: one step left.
    remote.panned(ENDED, 400, 0, -1000, 0);
    vi.runAllTimers();
    expect(remote.seen).toEqual([
      'keydown ArrowRight',
      'keyup ArrowRight',
      'keydown ArrowLeft',
      'keyup ArrowLeft',
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('coasts nothing from a release too slow to reach the next boundary', () => {
    const remote = bind();
    cleanup.push(() => remote.binding.unbind());
    drag(remote, [
      [30, 0],
      [310, 0],
    ]);
    // 0.5 points per ms reaches about 250 points; the next boundary is 290.
    remote.panned(ENDED, 310, 0, 500, 0);
    expect(remote.seen).toEqual(['keydown ArrowRight', 'keyup ArrowRight']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops the coast when a finger touches the surface again', () => {
    const remote = bind();
    cleanup.push(() => remote.binding.unbind());
    drag(remote, [
      [30, 0],
      [320, 0],
    ]);
    remote.panned(ENDED, 320, 0, 3000, 0);
    vi.advanceTimersByTime(Math.ceil(crossing(280, 3)));
    expect(remote.seen).toHaveLength(2);
    remote.touch();
    expect(remote.seen.at(-1)).toBe('keyup ArrowRight');
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(5000);
    expect(remote.seen).toHaveLength(3);
  });

  it('stops the coast on a click, which steps nothing while it is down', () => {
    const remote = bind();
    cleanup.push(() => remote.binding.unbind());
    drag(remote, [
      [30, 0],
      [320, 0],
    ]);
    remote.panned(ENDED, 320, 0, 3000, 0);
    expect(remote.began(SELECT)).toBe(BEGAN);
    expect(vi.getTimerCount()).toBe(0);
    // A finger clicking moves a little, and may move a lot: no step.
    remote.panned(BEGAN, 30, 0);
    remote.panned(CHANGED, 700, 0);
    expect(remote.ended(SELECT)).toBe(ENDED);
    // Nor a coast from the touch the click was in.
    remote.panned(ENDED, 700, 0, 3000, 0);
    vi.runAllTimers();
    expect(remote.seen).toEqual([
      'keydown ArrowRight',
      'keyup ArrowRight',
      'keydown Enter',
      'keyup Enter',
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops a glide on any button, Menu too, before the press reaches the app', () => {
    const back = { handle: vi.fn(() => true) };
    const remote = bind({ back });
    cleanup.push(() => remote.binding.unbind());
    drag(remote, [
      [30, 0],
      [320, 0],
    ]);
    expect(remote.began(MENU)).toBe(BEGAN);
    expect(remote.seen).toEqual(['keydown ArrowRight', 'keyup ArrowRight']);
    expect(back.handle).toHaveBeenCalledTimes(1);
    // Steps resume once the button is up, as a fresh press.
    remote.ended(MENU);
    vi.advanceTimersByTime(FRAME);
    remote.panned(CHANGED, 650, 0);
    expect(remote.seen.at(-1)).toBe('keydown ArrowRight');
  });

  it('coasts nothing under Reduce Motion', () => {
    const remote = bind();
    cleanup.push(() => remote.binding.unbind());
    reduceMotion = true;
    drag(remote, [
      [30, 0],
      [320, 0],
    ]);
    remote.panned(ENDED, 320, 0, 3000, 0);
    expect(vi.getTimerCount()).toBe(0);
    expect(remote.seen).toEqual(['keydown ArrowRight', 'keyup ArrowRight']);
  });

  it('coasts nothing from a cancelled pan', () => {
    const remote = bind();
    cleanup.push(() => remote.binding.unbind());
    drag(remote, [
      [30, 0],
      [320, 0],
    ]);
    remote.panned(CANCELLED, 320, 0, 3000, 0);
    expect(vi.getTimerCount()).toBe(0);
    expect(remote.seen).toEqual(['keydown ArrowRight', 'keyup ArrowRight']);
  });

  it('stops the coast when the app is suspended', () => {
    const listeners = new Map<string, () => void>();
    const lifecycle = {
      on: vi.fn((event: string, handler: () => void) =>
        listeners.set(event, handler),
      ),
      off: vi.fn((event: string, handler: () => void) => {
        if (listeners.get(event) === handler) listeners.delete(event);
      }),
    };
    const remote = bind({ lifecycle });
    drag(remote, [
      [30, 0],
      [320, 0],
    ]);
    remote.panned(ENDED, 320, 0, 3000, 0);
    // The host's lifecycle binding releases the bridge's keys too; the
    // glide does not raise a second keyup.
    remote.bridge.releaseAll();
    listeners.get('suspend')!();
    expect(vi.getTimerCount()).toBe(0);
    vi.runAllTimers();
    expect(remote.seen).toEqual(['keydown ArrowRight', 'keyup ArrowRight']);
    remote.binding.unbind();
    expect(listeners.size).toBe(0);
  });

  it('unbind removes the pan and cancels the coast', () => {
    const remote = bind();
    drag(remote, [
      [30, 0],
      [320, 0],
    ]);
    remote.panned(ENDED, 320, 0, 3000, 0);
    const pan = remote.pan();
    remote.binding.unbind();
    expect(remote.attached.size).toBe(0);
    expect(pan.delegate).toBe(null);
    expect(vi.getTimerCount()).toBe(0);
    expect(remote.seen).toEqual(['keydown ArrowRight', 'keyup ArrowRight']);
    // A late action from UIKit reaches nothing.
    pan.state = CHANGED;
    pan.translation = { x: 2000, y: 0 };
    (pan.target as Record<string, (r: object) => void>)[pan.action]!(pan);
    expect(remote.seen).toHaveLength(2);
  });

  it('takes a step distance and a decay, and refuses ones that would never stop', () => {
    const remote = bind({ stepDistance: 100, decay: 0.99 });
    cleanup.push(() => remote.binding.unbind());
    drag(remote, [
      [30, 0],
      [150, 0],
      [250, 0],
    ]);
    expect(remote.seen).toHaveLength(2);
    // τ = 99.5 ms: 3 points per ms reaches about 297 points before it falls
    // to the floor, from 50 past a boundary: 50, 150 and 250 on.
    remote.panned(ENDED, 250, 0, 3000, 0);
    vi.runAllTimers();
    expect(remote.seen.filter((each) => each.endsWith('repeat'))).toHaveLength(
      4,
    );
    for (const options of [
      { stepDistance: 0 },
      { stepDistance: Infinity },
      { decay: 1 },
      { decay: 0 },
    ])
      expect(() => bind(options)).toThrow(RangeError);
  });

  it("ends the coast where UIKit's deceleration ends, at its velocity floor", () => {
    const remote = bind();
    cleanup.push(() => remote.binding.unbind());
    const times: number[] = [];
    remote.bridge.addEventListener('keydown', () => times.push(Date.now()));
    drag(remote, [
      [30, 0],
      [300, 0],
    ]);
    const released = Date.now();
    // v·τ just past the fifth boundary on, 1500 points: the decay would
    // cross it, seconds later, but the floor ends the coast first, about
    // 5 points short of it.
    const speed = 1500.5 / TAU;
    remote.panned(ENDED, 300, 0, speed * 1000, 0);
    vi.runAllTimers();
    expect(vi.getTimerCount()).toBe(0);
    expect(remote.seen.filter((each) => each.endsWith('repeat'))).toHaveLength(
      4,
    );
    expect(remote.seen.at(-1)).toBe('keyup ArrowRight');
    // The last step, the fourth boundary, comes well inside the time the
    // coast lasts: τ·ln(v / floor).
    const last = times.at(-1)! - released;
    expect(last).toBeCloseTo(crossing(1200, speed), -1);
    expect(last).toBeLessThan(TAU * Math.log(speed / FLOOR));
  });

  describe('through a focus manager', () => {
    const indexOf = () => Number(lng.activeElement()?.id?.slice(4) ?? -1);

    /** A row of `count` items the remote's bridge moves focus along. */
    async function row(count: number) {
      setCapabilities('apple-tv');
      const remote = bind();
      cleanup.push(() => remote.binding.unbind());
      const dispose = renderer.render(() => {
        useFocusManager(undefined, remote.bridge);
        return (
          <Row width={1920} height={100} autofocus>
            {Array.from({ length: count }, (_, i) => (
              <view
                id={'item' + i}
                width={100}
                height={100}
                onEnter={() => {}}
              />
            ))}
          </Row>
        );
      });
      cleanup.push(dispose);
      await vi.advanceTimersByTimeAsync(FRAME);
      expect(indexOf()).toBe(0);
      const steps: number[] = [];
      remote.bridge.addEventListener('keydown', () =>
        steps.push(performance.now()),
      );
      return { remote, steps };
    }

    it('moves focus one item per step of a slow glide', async () => {
      const { remote } = await row(20);
      remote.touch();
      remote.panned(BEGAN, 30, 0);
      for (let x = 60; x <= 1050; x += 30) {
        await vi.advanceTimersByTimeAsync(FRAME);
        remote.panned(CHANGED, x, 0);
      }
      await vi.advanceTimersByTimeAsync(FRAME);
      expect(indexOf()).toBe(3);
      remote.panned(ENDED, 1050, 0);
      expect(remote.bridge.isDown('ArrowRight')).toBe(false);
    });

    it('raises a step the finger owes a frame later, so focus takes every one', async () => {
      const { remote, steps } = await row(20);
      remote.touch();
      remote.panned(BEGAN, 30, 0);
      await vi.advanceTimersByTimeAsync(FRAME);
      // Two boundaries in one frame: the focus manager drops an arrow
      // repeat that comes sooner than 16 ms after the last, so raised at
      // once the second would be lost.
      remote.panned(CHANGED, 650, 0);
      expect(steps).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(FRAME);
      expect(steps).toHaveLength(2);
      expect(steps[1]! - steps[0]!).toBeGreaterThanOrEqual(16);
      expect(indexOf()).toBe(2);
    });

    it('moves focus by every step a hard flick coasts, one a frame at most', async () => {
      const { remote, steps } = await row(80);
      remote.touch();
      remote.panned(BEGAN, 30, 0);
      await vi.advanceTimersByTimeAsync(FRAME);
      remote.panned(CHANGED, 320, 0);
      await vi.advanceTimersByTimeAsync(FRAME);
      // 30 000 points per second: early boundaries a few ms apart.
      remote.panned(ENDED, 330, 0, 30000, 0);
      await vi.runAllTimersAsync();
      expect(vi.getTimerCount()).toBe(0);
      expect(remote.bridge.isDown('ArrowRight')).toBe(false);
      // The coast reaches (30 − 0.01)·τ ≈ 14 980 points from 30 past a
      // boundary: 50 boundaries, after the finger's one step.
      expect(steps).toHaveLength(51);
      for (let i = 1; i < steps.length; i++)
        expect(steps[i]! - steps[i - 1]!).toBeGreaterThanOrEqual(16);
      expect(indexOf()).toBe(51);
    });
  });
});
