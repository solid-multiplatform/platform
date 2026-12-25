// An iPad's hardware keyboard on iOS (hosts/ios/keys.ts) against stand-ins
// for UIKit: the scene controller's press overrides are driven with UIPress
// sets the way the responder chain drives them, and what they hand on to
// UIViewController's own methods is what reaches the next responder and the
// system. The scene is real: a focus manager on the key bridge, the Back
// dispatcher bound to it as runIOS binds it, the scene pointer `startApp`
// connects (Tab), and the keyEvents service (shortcuts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSignal } from 'solid-js';
import * as lng from '@solid-multiplatform/platform';
import { Modal } from '@solid-multiplatform/platform/primitives';
import { useFocusManager } from '@solid-multiplatform/platform/focusManager';
import { HostScope } from '../src/app/context.js';
import { setFocusPath } from '../src/core/focusManager.js';
import { getRenderer, setRendererFactory } from '../src/core/lightningInit.js';
import { mountApp } from '../src/host.js';
import { setCapabilities } from '../src/sdk/capabilities.js';
import { createInputScope } from '../src/sdk/input.js';
import { installServices } from '../src/sdk/services.js';
import { bindBackKey, createShortcuts } from '../src/sdk/shortcuts.js';
import {
  KeyBridge,
  type KeyBridgeEvent,
} from '../src/hosts/nativescript/KeyBridge.js';
import { appleServices } from '../hosts/nativescript/providers/apple/manifest.js';
import {
  bindIOSKeys,
  keyControllerMethods,
  keyName,
  modifiersOf,
  type KeyHost,
} from '../hosts/ios/keys.js';
import { flush } from './contract-focus-helpers.js';
import { renderer, waitForUpdate } from './setup.js';

// UIKeyboardHIDUsage
const RETURN = 40;
const ESCAPE = 41;
const BACKSPACE = 42;
const TAB = 43;
const SPACE = 44;
const F1 = 58;
const HOME = 74;
const PAGE_UP = 75;
const END = 77;
const PAGE_DOWN = 78;
const RIGHT = 79;
const LEFT = 80;
const DOWN = 81;
const UP = 82;
const KEYPAD_ENTER = 88;
const K = 14;
const ONE = 30;

// UIKeyModifierFlags
const SHIFT = 1 << 17;
const CONTROL = 1 << 18;
const OPTION = 1 << 19;
const COMMAND = 1 << 20;

interface FakeKey {
  keyCode: number;
  charactersIgnoringModifiers: string;
  modifierFlags: number;
}
type FakePress = { key: FakeKey | null };
interface FakeSet {
  count: number;
  allObjects: { count: number; objectAtIndex(index: number): FakePress };
  presses: FakePress[];
}

/** A `UIPress` of a keyboard key. */
const press = (keyCode: number, typed = '', flags = 0): FakePress => ({
  key: { keyCode, charactersIgnoringModifiers: typed, modifierFlags: flags },
});

/** An `NSSet` of presses, as `pressesBegan:withEvent:` receives it. */
const pressSet = (...presses: FakePress[]): FakeSet => ({
  count: presses.length,
  allObjects: {
    count: presses.length,
    objectAtIndex: (index) => presses[index]!,
  },
  presses,
});

/** What UIViewController's own press methods received: the next responder's. */
const forwarded: { method: string; presses: FakePress[]; set: FakeSet }[] = [];
const superAppeared = vi.fn();

/** The notification center's observers. */
const observers = new Map<object, { name: string; block: () => void }>();

function stubUIKit() {
  forwarded.length = 0;
  observers.clear();
  const record = (method: string) =>
    function (this: unknown, set: FakeSet) {
      forwarded.push({ method, presses: set.presses, set });
    };
  vi.stubGlobal('UIViewController', {
    prototype: {
      viewDidAppear: superAppeared,
      pressesBeganWithEvent: record('began'),
      pressesEndedWithEvent: record('ended'),
      pressesCancelledWithEvent: record('cancelled'),
    },
  });
  vi.stubGlobal('NSSet', {
    setWithArray: (presses: FakePress[]) => pressSet(...presses),
  });
  vi.stubGlobal('NSNotificationCenter', {
    defaultCenter: {
      addObserverForNameObjectQueueUsingBlock(
        name: string,
        _object: unknown,
        _queue: unknown,
        block: () => void,
      ) {
        const token = {};
        observers.set(token, { name, block });
        return token;
      },
      removeObserver: (token: object) => observers.delete(token),
    },
  });
  vi.stubGlobal('NSOperationQueue', { mainQueue: {} });
  vi.stubGlobal(
    'UITextFieldTextDidEndEditingNotification',
    'UITextFieldTextDidEndEditingNotification',
  );
  vi.stubGlobal(
    'UITextViewTextDidEndEditingNotification',
    'UITextViewTextDidEndEditingNotification',
  );
}

const post = (name: string) => {
  for (const observer of [...observers.values()])
    if (observer.name === name) observer.block();
};

/** A view and its subviews, as `hasFirstResponder` walks them. */
class FakeView {
  isFirstResponder = false;
  children: FakeView[] = [];
  get subviews() {
    const children = this.children;
    return {
      count: children.length,
      objectAtIndex: (index: number) => children[index]!,
    };
  }
}

/** SolidPhoneSceneController: the overrides system-bars.mjs gives it. */
class FakeController {
  solidKeys?: unknown;
  presentedViewController: object | null = null;
  view = new FakeView();
  becomeFirstResponder = vi.fn(() => true);
}
Object.assign(FakeController.prototype, keyControllerMethods);

type Controller = FakeController & typeof keyControllerMethods;

function controller(): Controller {
  return new FakeController() as Controller;
}

/** A bridge that records every event it raises, before any listener. */
function recordedBridge() {
  const bridge = new KeyBridge();
  const events: KeyBridgeEvent[] = [];
  const seen: string[] = [];
  const record = (event: KeyBridgeEvent) => {
    events.push(event);
    seen.push(event.type + ' ' + event.key + (event.repeat ? ' repeat' : ''));
  };
  bridge.addEventListener('keydown', record);
  bridge.addEventListener('keyup', record);
  return { bridge, events, seen };
}

function bound() {
  const keys = recordedBridge();
  const scene = controller();
  const unbind = bindIOSKeys(scene as unknown as KeyHost, keys.bridge);
  cleanup.push(unbind);
  const event = {};
  return {
    ...keys,
    scene,
    unbind,
    began: (...presses: FakePress[]) =>
      scene.pressesBeganWithEvent(
        pressSet(...presses) as never,
        event as never,
      ),
    ended: (...presses: FakePress[]) =>
      scene.pressesEndedWithEvent(
        pressSet(...presses) as never,
        event as never,
      ),
    cancelled: (...presses: FakePress[]) =>
      scene.pressesCancelledWithEvent(
        pressSet(...presses) as never,
        event as never,
      ),
    /** A press begun and ended. */
    tap(each: FakePress) {
      this.began(each);
      this.ended(each);
    },
  };
}

const cleanup: (() => void)[] = [];
beforeEach(() => {
  stubUIKit();
  setCapabilities('ios');
});
afterEach(() => {
  for (const run of cleanup.splice(0).reverse()) run();
  setFocusPath([]);
  setCapabilities('web');
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('iOS hardware keyboard: key names', () => {
  it('names the keys a browser names, and no other', () => {
    const name = (code: number, typed = '', flags = 0) =>
      keyName(press(code, typed, flags).key as never)?.key ?? null;
    expect(
      [
        RETURN,
        KEYPAD_ENTER,
        ESCAPE,
        BACKSPACE,
        TAB,
        SPACE,
        HOME,
        PAGE_UP,
        END,
        PAGE_DOWN,
        RIGHT,
        LEFT,
        DOWN,
        UP,
      ].map((code) => name(code)),
    ).toEqual([
      'Enter',
      'Enter',
      'Escape',
      'Backspace',
      'Tab',
      ' ',
      'Home',
      'PageUp',
      'End',
      'PageDown',
      'ArrowRight',
      'ArrowLeft',
      'ArrowDown',
      'ArrowUp',
    ]);
    // Letters by the key they type, upper case with Shift as a browser has
    // it; digits as they are.
    expect(name(K, 'k')).toBe('k');
    expect(name(K, 'k', SHIFT)).toBe('K');
    expect(name(K, 'K', SHIFT)).toBe('K');
    expect(name(K, 'k', COMMAND)).toBe('k');
    expect(name(ONE, '1', SHIFT)).toBe('1');
    expect(keyName(press(K, 'k').key as never)?.code).toBe(75);
    expect(keyName(press(ONE, '1').key as never)?.code).toBe(49);
    // Function keys, punctuation and anything typing no single character.
    expect(name(F1)).toBe(null);
    expect(name(47, '[')).toBe(null);
    expect(name(0, '')).toBe(null);
  });

  it('maps each modifier flag to the bridge bit', () => {
    expect(modifiersOf(0)).toBe(0);
    expect(modifiersOf(SHIFT)).toBe(1);
    expect(modifiersOf(CONTROL)).toBe(2);
    expect(modifiersOf(OPTION)).toBe(4);
    expect(modifiersOf(COMMAND)).toBe(8);
    // Caps Lock and the numeric pad are no modifier of a key event.
    expect(modifiersOf(SHIFT | COMMAND | (1 << 16) | (1 << 21))).toBe(9);
  });
});

describe('iOS hardware keyboard: the scene controller', () => {
  it('raises keydown and keyup with the modifiers held, and repeats a held arrow', () => {
    vi.useFakeTimers();
    const keys = bound();
    keys.began(press(K, 'k', SHIFT | CONTROL | OPTION | COMMAND));
    keys.ended(press(K, 'k', 0));
    expect(keys.seen).toEqual(['keydown K', 'keyup K']);
    const [down, up] = keys.events;
    expect(down).toMatchObject({
      keyCode: 75,
      shiftKey: true,
      ctrlKey: true,
      altKey: true,
      metaKey: true,
    });
    // The keyup names the key its keydown did, though Shift was let go.
    expect(up!.key).toBe('K');

    keys.began(press(DOWN));
    vi.advanceTimersByTime(400 + 80);
    keys.ended(press(DOWN));
    vi.advanceTimersByTime(1000);
    expect(keys.seen.slice(2)).toEqual([
      'keydown ArrowDown',
      'keydown ArrowDown repeat',
      'keydown ArrowDown repeat',
      'keyup ArrowDown',
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('hands the next responder the presses the app did not take, and their ends', () => {
    const keys = bound();
    keys.bridge.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') event.preventDefault();
    });
    const enter = press(RETURN);
    const f1 = press(F1);
    const right = press(RIGHT);
    const pencil: FakePress = { key: null };
    keys.began(enter, f1, right, pencil);
    // Enter was consumed; F1 has no name; no listener took the arrow; a
    // press with no key is not a keyboard's.
    expect(forwarded).toHaveLength(1);
    expect(forwarded[0]!.method).toBe('began');
    expect(forwarded[0]!.presses).toEqual([f1, right, pencil]);
    keys.ended(enter, f1, right, pencil);
    expect(forwarded[1]!.method).toBe('ended');
    expect(forwarded[1]!.presses).toEqual([f1, right, pencil]);
    expect(keys.seen).toEqual([
      'keydown Enter',
      'keydown ArrowRight',
      'keyup Enter',
      'keyup ArrowRight',
    ]);

    // All of a set unhandled: UIKit's own set goes on, as it came.
    forwarded.length = 0;
    const set = pressSet(f1);
    keys.scene.pressesBeganWithEvent(set as never, {} as never);
    expect(forwarded[0]!.set).toBe(set);
    // All of it handled: nothing goes on.
    forwarded.length = 0;
    keys.tap(press(RETURN));
    expect(forwarded).toEqual([]);
    // A cancelled press ends as an ended one does.
    keys.began(press(UP));
    keys.cancelled(press(UP));
    expect(forwarded.map((each) => each.method)).toEqual([
      'began',
      'cancelled',
    ]);
    expect(keys.bridge.isDown('ArrowUp')).toBe(false);
  });

  it('hands every press on while no keys are bound, and takes the keys when it appears', () => {
    const scene = controller();
    scene.pressesBeganWithEvent(pressSet(press(RIGHT)) as never, {} as never);
    scene.pressesEndedWithEvent(pressSet(press(RIGHT)) as never, {} as never);
    expect(forwarded.map((each) => each.method)).toEqual(['began', 'ended']);
    scene.viewDidAppear(true);
    expect(superAppeared).toHaveBeenCalledWith(true);
    expect(scene.becomeFirstResponder).toHaveBeenCalledTimes(1);
    // Back from a presented controller with an editor still editing: the
    // editor keeps the keys.
    const field = new FakeView();
    field.isFirstResponder = true;
    scene.view.children.push(field);
    scene.viewDidAppear(false);
    expect(scene.becomeFirstResponder).toHaveBeenCalledTimes(1);
  });

  it('raises no second keyup for a key the bridge released on suspend', () => {
    const keys = bound();
    keys.began(press(RIGHT));
    keys.bridge.releaseAll();
    keys.ended(press(RIGHT));
    expect(keys.seen).toEqual(['keydown ArrowRight', 'keyup ArrowRight']);
  });
});

describe('iOS hardware keyboard: first responder', () => {
  it('takes the keys when bound, and back on the next turn after an editor ends editing', () => {
    vi.useFakeTimers();
    const keys = bound();
    const become = keys.scene.becomeFirstResponder;
    expect(become).toHaveBeenCalledTimes(1);
    expect([...observers.values()].map((each) => each.name).sort()).toEqual([
      'UITextFieldTextDidEndEditingNotification',
      'UITextViewTextDidEndEditingNotification',
    ]);

    // An editor resigned and nothing else has the keys.
    post('UITextFieldTextDidEndEditingNotification');
    post('UITextViewTextDidEndEditingNotification');
    expect(become).toHaveBeenCalledTimes(1);
    vi.runAllTimers();
    expect(become).toHaveBeenCalledTimes(2);

    // The next editor took over: it keeps the keys.
    const editor = new FakeView();
    const field = new FakeView();
    editor.children.push(field);
    keys.scene.view.children.push(editor);
    post('UITextFieldTextDidEndEditingNotification');
    field.isFirstResponder = true;
    vi.runAllTimers();
    expect(become).toHaveBeenCalledTimes(2);
    field.isFirstResponder = false;

    // An alert the scene presents has them.
    keys.scene.presentedViewController = {};
    post('UITextFieldTextDidEndEditingNotification');
    vi.runAllTimers();
    expect(become).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('unbinds: releases held keys, stops observing, and leaves the presses to UIKit', () => {
    vi.useFakeTimers();
    const keys = bound();
    keys.began(press(RIGHT));
    post('UITextFieldTextDidEndEditingNotification');
    keys.unbind();
    expect(keys.seen).toEqual(['keydown ArrowRight', 'keyup ArrowRight']);
    expect(observers.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(keys.scene.solidKeys).toBe(null);
    forwarded.length = 0;
    keys.began(press(LEFT));
    expect(forwarded).toHaveLength(1);
    expect(keys.seen).toHaveLength(2);
  });
});

describe('iOS hardware keyboard: the scene', () => {
  it('makes Escape Back through the dispatcher, once, and never a key the scene sees', async () => {
    const keys = bound();
    const back = lng.createBackDispatcher();
    const handle = vi.spyOn(back, 'handle');
    // runIOS binds it before the app's focus manager listens.
    cleanup.push(bindBackKey(keys.bridge as unknown as EventTarget, back));
    const [open, setOpen] = createSignal(false);
    const close = vi.fn(() => setOpen(false));
    const pressed = vi.fn(() => false);
    const dispose = renderer.render(() => {
      useFocusManager(undefined, keys.bridge);
      return (
        <HostScope.Provider value={{ back }}>
          <view width={800} height={600} onEscape={pressed}>
            <view width={100} height={40} autofocus onEscape={pressed} />
            <Modal visible={open} label="Confirm" onRequestClose={close}>
              <view width={320} height={200} onEscape={pressed} />
            </Modal>
          </view>
        </HostScope.Provider>
      );
    });
    cleanup.push(dispose);
    await flush();
    setOpen(true);
    await flush();

    keys.tap(press(ESCAPE));
    // The dispatcher's one synthetic Back closed the dialog; the real
    // Escape stopped at the dispatcher, so no handler saw it as well.
    expect(handle).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
    expect(pressed).not.toHaveBeenCalled();
    // Consumed: it does not go on to the system.
    expect(forwarded).toEqual([]);
    await waitForUpdate();

    // Backspace is a text key on a keyboard, not Back.
    keys.tap(press(BACKSPACE));
    expect(handle).toHaveBeenCalledTimes(1);
    expect(keys.seen).toContain('keydown Backspace');
  });

  it('moves focus with Tab and Shift+Tab through the scene pointer startApp connects', async () => {
    const keys = bound();
    const scope = createInputScope();
    const focused: string[] = [];
    const shared = getRenderer();
    setRendererFactory(() => shared as never);
    let dispose: () => void;
    try {
      dispose = mountApp(
        () => (
          <view width={800} height={600}>
            {['first', 'second', 'third'].map((id, index) => (
              <view
                id={id}
                x={index * 120}
                width={100}
                height={40}
                autofocus={index === 0}
                onEnter={() => true}
                onFocus={() => focused.push(id)}
              />
            ))}
          </view>
        ),
        { keys: keys.bridge, pointer: scope },
      );
    } finally {
      setRendererFactory(undefined);
    }
    cleanup.push(dispose);
    await flush();
    expect(lng.activeElement()?.id).toBe('first');

    keys.tap(press(TAB));
    await flush();
    expect(lng.activeElement()?.id).toBe('second');
    keys.tap(press(TAB));
    await flush();
    expect(lng.activeElement()?.id).toBe('third');
    keys.tap(press(TAB, '', SHIFT));
    await flush();
    expect(lng.activeElement()?.id).toBe('second');
    // Each Tab moved focus once, and was consumed.
    expect(forwarded).toEqual([]);
    expect(focused).toEqual(['first', 'second', 'third', 'second']);
  });

  it('gives Cmd-K to createShortcuts through the keyEvents service iOS installs', () => {
    const keys = bound();
    const remove = installServices(
      appleServices({
        form: 'phone',
        keyTarget: keys.bridge as unknown as EventTarget,
      }),
    );
    cleanup.push(remove);
    const search = vi.fn(() => true);
    const layer = createShortcuts([{ combo: 'Mod+K', handler: search }]);
    cleanup.push(() => layer.dispose());

    keys.tap(press(K, 'k', COMMAND));
    expect(search).toHaveBeenCalledTimes(1);
    expect(forwarded).toEqual([]);
    // Control is not Mod on Apple, and a plain k is no shortcut: both go on.
    keys.tap(press(K, 'k', CONTROL));
    keys.tap(press(K, 'k'));
    expect(search).toHaveBeenCalledTimes(1);
    expect(forwarded.map((each) => each.method)).toEqual([
      'began',
      'ended',
      'began',
      'ended',
    ]);
  });
});
