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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSignal, Show, type Accessor } from 'solid-js';
import * as lng from '@solid-multiplatform/platform';
import { Modal } from '@solid-multiplatform/platform/primitives';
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
  direction?: number;
  pressesBeganWithEvent(presses: Presses, event: object): void;
  pressesEndedWithEvent(presses: Presses, event: object): void;
  pressesCancelledWithEvent(presses: Presses, event: object): void;
}

interface Delegate {
  gestureRecognizerShouldRecognizeSimultaneouslyWithGestureRecognizer(
    recognizer: object,
    other: object,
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

class FakeSwipe extends FakeRecognizer {
  direction = 0;
  constructor(
    readonly target: object,
    readonly action: string,
  ) {
    super();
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
const UISwipeGestureRecognizer = {
  alloc: () => ({
    initWithTargetAction: (target: object, action: string) =>
      new FakeSwipe(target, action),
  }),
};

function stubRuntime() {
  vi.stubGlobal('NSObject', NSObject);
  vi.stubGlobal('UIGestureRecognizer', UIGestureRecognizer);
  vi.stubGlobal('UISwipeGestureRecognizer', UISwipeGestureRecognizer);
  vi.stubGlobal('UIGestureRecognizerDelegate', {});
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
      if (recognizer.allowedPressTypes[0] === type) return recognizer;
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
  return {
    bridge,
    seen,
    attached,
    reported,
    binding,
    recognizerFor,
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

  it('recognizes two buttons at once, and a swipe with neither', () => {
    const remote = bind();
    cleanup.push(() => remote.binding.unbind());
    const down = remote.recognizerFor(DOWN);
    const select = remote.recognizerFor(SELECT);
    const swipe = [...remote.attached].find(
      (recognizer) => recognizer instanceof FakeSwipe,
    )!;
    const delegate = down.delegate!;
    expect(
      delegate.gestureRecognizerShouldRecognizeSimultaneouslyWithGestureRecognizer(
        down,
        select,
      ),
    ).toBe(true);
    expect(
      delegate.gestureRecognizerShouldRecognizeSimultaneouslyWithGestureRecognizer(
        down,
        swipe,
      ),
    ).toBe(false);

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

  it('taps one arrow per swipe on the touch surface', () => {
    const remote = bind();
    const swipes = [...remote.attached].filter(
      (recognizer): recognizer is Recognizer & FakeSwipe =>
        recognizer instanceof FakeSwipe,
    );
    const swipe = (direction: number) => {
      const recognizer = swipes.find((each) => each.direction === direction)!;
      const target = recognizer.target as Record<string, (r: object) => void>;
      target[recognizer.action]!(recognizer);
    };
    expect(swipes.map((each) => each.action)).toEqual([
      'swiped',
      'swiped',
      'swiped',
      'swiped',
    ]);
    // UISwipeGestureRecognizerDirection: right 1, left 2, up 4, down 8.
    for (const direction of [1, 2, 4, 8]) swipe(direction);
    expect(remote.seen).toEqual([
      'keydown ArrowRight',
      'keyup ArrowRight',
      'keydown ArrowLeft',
      'keyup ArrowLeft',
      'keydown ArrowUp',
      'keyup ArrowUp',
      'keydown ArrowDown',
      'keyup ArrowDown',
    ]);
    expect(remote.reported.map((press) => press.phase)).toEqual([
      'swipe',
      'swipe',
      'swipe',
      'swipe',
    ]);
    // A recognizer reporting no single direction raises nothing.
    const target = swipes[0]!.target as Record<string, (r: object) => void>;
    target.swiped!({ direction: 3 });
    expect(remote.seen).toHaveLength(8);
    remote.binding.unbind();
    swipe(1);
    expect(remote.seen).toHaveLength(8);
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
    // Seven buttons and four swipe directions.
    expect(recognizers).toHaveLength(11);
    remote.binding.unbind();
    expect(remote.attached.size).toBe(0);
    for (const recognizer of recognizers) {
      expect(recognizer.delegate).toBe(null);
      if (recognizer instanceof FakeSwipe) continue;
      recognizer.pressesBeganWithEvent(
        presses(...recognizer.allowedPressTypes),
        {},
      );
      expect(recognizer.state).toBe(0);
    }
    expect(remote.seen).toEqual([]);
  });
});
