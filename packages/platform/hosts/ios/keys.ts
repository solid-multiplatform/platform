// A hardware keyboard on iOS (an iPad's Magic Keyboard, any Bluetooth
// keyboard): the scene's view controller is the first responder, and its
// presses become key events on the host's key bridge. Type-checked against
// the iOS typings by `pnpm typecheck:apple`; compiled by the app's webpack
// build.
import {
  ALT,
  CTRL,
  META,
  SHIFT,
  type KeyBridge,
} from '@solid-multiplatform/platform/nativescript';
import { observe } from '../nativescript/providers/apple/observe.js';

/** A key's DOM name and legacy `keyCode`. */
export interface KeyName {
  key: string;
  code: number;
}

// UIKeyboardHIDUsage. The typings' enum is an ambient const enum, which an
// isolated module cannot read.
const NAMED: Readonly<Record<number, KeyName>> = {
  40: { key: 'Enter', code: 13 }, // keyboardReturnOrEnter
  88: { key: 'Enter', code: 13 }, // keypadEnter
  41: { key: 'Escape', code: 27 }, // keyboardEscape
  42: { key: 'Backspace', code: 8 }, // keyboardDeleteOrBackspace
  43: { key: 'Tab', code: 9 }, // keyboardTab
  44: { key: ' ', code: 32 }, // keyboardSpacebar
  74: { key: 'Home', code: 36 }, // keyboardHome
  75: { key: 'PageUp', code: 33 }, // keyboardPageUp
  77: { key: 'End', code: 35 }, // keyboardEnd
  78: { key: 'PageDown', code: 34 }, // keyboardPageDown
  79: { key: 'ArrowRight', code: 39 }, // keyboardRightArrow
  80: { key: 'ArrowLeft', code: 37 }, // keyboardLeftArrow
  81: { key: 'ArrowDown', code: 40 }, // keyboardDownArrow
  82: { key: 'ArrowUp', code: 38 }, // keyboardUpArrow
};

// UIKeyModifierFlags.
const FLAG_SHIFT = 1 << 17;
const FLAG_CONTROL = 1 << 18;
const FLAG_ALTERNATE = 1 << 19;
const FLAG_COMMAND = 1 << 20;

/**
 * The DOM key a `UIKey` is, as a browser names it: the named keys by HID
 * usage, letters and digits by the character the key types without
 * modifiers (a letter in upper case with Shift, as `KeyboardEvent.key`
 * has it). Null for any other key: the app does not get it.
 */
export function keyName(key: UIKey): KeyName | null {
  const named = NAMED[key.keyCode];
  if (named !== undefined) return named;
  const typed = key.charactersIgnoringModifiers;
  if (typed.length !== 1) return null;
  const lower = typed.toLowerCase();
  if (lower >= 'a' && lower <= 'z') {
    const upper = lower.toUpperCase();
    return {
      key: (key.modifierFlags & FLAG_SHIFT) !== 0 ? upper : lower,
      code: upper.charCodeAt(0),
    };
  }
  if (lower >= '0' && lower <= '9')
    return { key: lower, code: lower.charCodeAt(0) };
  return null;
}

/** The bridge's modifier bits for a key's `UIKeyModifierFlags`. */
export function modifiersOf(flags: number): number {
  let modifiers = 0;
  if ((flags & FLAG_SHIFT) !== 0) modifiers |= SHIFT;
  if ((flags & FLAG_CONTROL) !== 0) modifiers |= CTRL;
  if ((flags & FLAG_ALTERNATE) !== 0) modifiers |= ALT;
  if ((flags & FLAG_COMMAND) !== 0) modifiers |= META;
  return modifiers;
}

/**
 * The presses of one binding: which keys the app holds, by HID usage, with
 * the name their `keydown` had (Shift may be let go before the letter), and
 * which presses went on to the next responder, whose end goes there too.
 */
class KeyResponder {
  private readonly held = new Map<number, string>();
  private readonly passed = new Set<number>();

  constructor(private readonly bridge: KeyBridge) {}

  /** Raises the presses' key-downs; returns the ones the app did not take. */
  began(presses: NSSet<UIPress>): UIPress[] {
    const rest: UIPress[] = [];
    const all = presses.allObjects;
    for (let i = 0; i < all.count; i++) {
      const press = all.objectAtIndex(i);
      const key = press.key;
      if (key === null) {
        rest.push(press);
        continue;
      }
      const name = keyName(key);
      if (name === null) {
        this.passed.add(key.keyCode);
        rest.push(press);
        continue;
      }
      this.held.set(key.keyCode, name.key);
      const modifiers = modifiersOf(key.modifierFlags);
      if (this.bridge.down(name.key, name.code, modifiers) === false) continue;
      // No listener took it: the system's shortcuts and focus still may.
      this.passed.add(key.keyCode);
      rest.push(press);
    }
    return rest;
  }

  /** Raises the presses' key-ups; returns the ones the system began with. */
  ended(presses: NSSet<UIPress>): UIPress[] {
    const rest: UIPress[] = [];
    const all = presses.allObjects;
    for (let i = 0; i < all.count; i++) {
      const press = all.objectAtIndex(i);
      const key = press.key;
      if (key === null) {
        rest.push(press);
        continue;
      }
      const name = this.held.get(key.keyCode);
      if (name !== undefined) {
        this.held.delete(key.keyCode);
        this.release(name);
      }
      if (this.passed.delete(key.keyCode)) rest.push(press);
    }
    return rest;
  }

  releaseAll(): void {
    for (const name of this.held.values()) this.release(name);
    this.held.clear();
    this.passed.clear();
  }

  private release(name: string): void {
    // The bridge may have let it go already: its releaseAll on suspend.
    if (this.bridge.isDown(name)) this.bridge.up(name);
  }
}

/** The scene controller as the press overrides see it. */
export interface KeyHost extends UIViewController {
  /** The binding {@link bindIOSKeys} made, while it lasts. */
  solidKeys?: KeyResponder | null;
}

type PressMethod =
  | 'pressesBeganWithEvent'
  | 'pressesEndedWithEvent'
  | 'pressesCancelledWithEvent';

/** Hands `rest` of `presses` to UIViewController's own method: the next responder. */
function forward(
  controller: KeyHost,
  method: PressMethod,
  presses: NSSet<UIPress>,
  rest: UIPress[] | null,
  event: UIPressesEvent,
): void {
  if (rest !== null && rest.length === 0) return;
  const set =
    rest === null || rest.length === presses.count
      ? presses
      : NSSet.setWithArray<UIPress>(rest);
  UIViewController.prototype[method].call(controller, set, event);
}

function hasFirstResponder(view: UIView): boolean {
  if (view.isFirstResponder) return true;
  const subviews = view.subviews;
  for (let i = 0; i < subviews.count; i++)
    if (hasFirstResponder(subviews.objectAtIndex(i))) return true;
  return false;
}

/**
 * The overrides the scene controller (`SolidPhoneSceneController`,
 * `system-bars.mjs`) takes, with `canBecomeFirstResponder` true. Each press
 * method declares both parameters: the runtime matches a JS method to a
 * selector by name and parameter count. Without a binding every press goes
 * on to the next responder.
 */
export const keyControllerMethods: ThisType<KeyHost> & {
  viewDidAppear(animated: boolean): void;
  pressesBeganWithEvent(presses: NSSet<UIPress>, event: UIPressesEvent): void;
  pressesEndedWithEvent(presses: NSSet<UIPress>, event: UIPressesEvent): void;
  pressesCancelledWithEvent(
    presses: NSSet<UIPress>,
    event: UIPressesEvent,
  ): void;
} = {
  viewDidAppear(animated) {
    UIViewController.prototype.viewDidAppear.call(this, animated);
    // Keys go to the first responder: the scene, unless an editor in it
    // has them.
    if (!hasFirstResponder(this.view)) this.becomeFirstResponder();
  },
  pressesBeganWithEvent(presses, event) {
    const keys = this.solidKeys;
    const rest =
      keys === undefined || keys === null ? null : keys.began(presses);
    forward(this, 'pressesBeganWithEvent', presses, rest, event);
  },
  pressesEndedWithEvent(presses, event) {
    const keys = this.solidKeys;
    const rest =
      keys === undefined || keys === null ? null : keys.ended(presses);
    forward(this, 'pressesEndedWithEvent', presses, rest, event);
  },
  pressesCancelledWithEvent(presses, event) {
    const keys = this.solidKeys;
    const rest =
      keys === undefined || keys === null ? null : keys.ended(presses);
    forward(this, 'pressesCancelledWithEvent', presses, rest, event);
  },
};

/**
 * Feeds a hardware keyboard's presses to `bridge` through `controller`, the
 * scene controller that carries {@link keyControllerMethods}.
 *
 * @remarks
 * The controller is the first responder whenever its view is on screen and
 * nothing else has the keys, so presses come to it first: arrows, Enter,
 * Escape, Tab, Backspace, Space, Page Up and Down, Home and End by name,
 * letters and digits by the key they type, each with Shift, Control, Option
 * and Command as the event's modifier fields. Arrows repeat on the bridge's
 * timer while held. A press the app does not name, or whose `keydown` no
 * listener consumed with `preventDefault()`, goes on to the next responder,
 * so the system's shortcuts keep working; a press an editor in the scene
 * leaves to its next responder reaches the scene too, as a key an input
 * does not use bubbles to `document` in a browser.
 *
 * A native editor becomes first responder while it edits. When one ends
 * editing, the controller takes the keys back on the next turn of the run
 * loop, unless another view of the scene, the next editor, has them by
 * then, or the controller is presenting another (an alert, a share sheet).
 *
 * Returns the unbinding: it releases held keys and stops observing.
 */
export function bindIOSKeys(
  controller: KeyHost,
  bridge: KeyBridge,
): () => void {
  const responder = new KeyResponder(bridge);
  controller.solidKeys = responder;
  const claim = (): void => {
    if (controller.solidKeys !== responder) return;
    if (controller.presentedViewController !== null) return;
    if (hasFirstResponder(controller.view)) return;
    controller.becomeFirstResponder();
  };
  claim();
  let pending: ReturnType<typeof setTimeout> | null = null;
  const ended = (): void => {
    if (pending !== null) return;
    // The editor resigns before the next one, if that is what ended it,
    // becomes first responder.
    pending = setTimeout(() => {
      pending = null;
      claim();
    }, 0);
  };
  const stopField = observe(UITextFieldTextDidEndEditingNotification, ended);
  const stopView = observe(UITextViewTextDidEndEditingNotification, ended);
  return () => {
    stopField();
    stopView();
    if (pending !== null) clearTimeout(pending);
    pending = null;
    responder.releaseAll();
    if (controller.solidKeys === responder) controller.solidKeys = null;
  };
}
