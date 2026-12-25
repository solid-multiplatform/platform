/**
 * The part of `KeyboardEvent` a focus manager reads, raised by
 * {@link KeyBridge} on hosts that have no DOM to raise the real thing.
 */
export interface KeyBridgeEvent {
  /** `keydown` or `keyup`. */
  readonly type: string;
  /** DOM key name: `ArrowLeft`, `Enter`, `Backspace`, ... */
  readonly key: string;
  /** Legacy key code for the key, 0 when unknown. */
  readonly keyCode: number;
  /** True on the key-downs a held key repeats. */
  readonly repeat: boolean;
  /** Shift was down with the key. */
  readonly shiftKey: boolean;
  /** Control was down with the key. */
  readonly ctrlKey: boolean;
  /** Alt (Option) was down with the key. */
  readonly altKey: boolean;
  /** Meta (Command) was down with the key. */
  readonly metaKey: boolean;
  /** Milliseconds on the `performance.now()` clock. */
  readonly timeStamp: number;
  /** Set by {@link KeyBridgeEvent.preventDefault}. */
  readonly defaultPrevented: boolean;
  preventDefault(): void;
  /**
   * No listener after this one, and not the bridge's target, gets the
   * event: for one that owns the key, as `bindBackKey` owns Escape.
   */
  stopImmediatePropagation(): void;
}

export type KeyBridgeEventType = 'keydown' | 'keyup';

export type KeyBridgeListener = (event: KeyBridgeEvent) => void;

/** Where {@link KeyBridgeOptions.target} takes the bridge's events. */
export interface KeyBridgeTarget {
  dispatchEvent(event: KeyBridgeEvent): boolean;
}

/** Shift, in the `modifiers` bitmask of {@link KeyBridge.down}. */
export const SHIFT = 1;
/** Control, in the `modifiers` bitmask of {@link KeyBridge.down}. */
export const CTRL = 2;
/** Alt (Option), in the `modifiers` bitmask of {@link KeyBridge.down}. */
export const ALT = 4;
/** Meta (Command), in the `modifiers` bitmask of {@link KeyBridge.down}. */
export const META = 8;

export interface KeyBridgeOptions {
  /**
   * Milliseconds a key is held before its first repeat. 0 turns the bridge's
   * own repeats off, for a host that raises native repeats through
   * {@link KeyBridge.raiseRepeat}. Default 400.
   */
  repeatDelay?: number;
  /** Milliseconds between repeats. Default 80. */
  repeatInterval?: number;
  /**
   * The keys the bridge repeats while held. Default the four arrows: OK and
   * Menu are one `keydown` and one `keyup` however long they are held, as a
   * native control activates once per press.
   */
  repeatKeys?: readonly string[];
  /**
   * An event target every event is also dispatched to, after the bridge's
   * own listeners: `document`, for a focus manager that listens there as a
   * browser app's does. Its listeners get the same event object, so a
   * `preventDefault()` there counts too.
   */
  target?: KeyBridgeTarget;
}

/**
 * Legacy `keyCode` values for the key names a TV remote produces, for
 * listeners that identify keys by code.
 */
export const KEY_CODES: Readonly<Record<string, number>> = {
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Enter: 13,
  Backspace: 8,
  Escape: 27,
  ' ': 32,
  MediaPlayPause: 179,
};

const DEFAULT_REPEAT_DELAY = 400;
const DEFAULT_REPEAT_INTERVAL = 80;
const DEFAULT_REPEAT_KEYS: readonly string[] = [
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
];

const codeOf = (key: string): number => {
  const code = KEY_CODES[key];
  return code === undefined ? 0 : code;
};

class KeyEvent implements KeyBridgeEvent {
  defaultPrevented = false;
  stopped = false;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;

  constructor(
    readonly type: KeyBridgeEventType,
    readonly key: string,
    readonly keyCode: number,
    readonly repeat: boolean,
    modifiers: number,
    readonly timeStamp: number,
  ) {
    this.shiftKey = (modifiers & SHIFT) !== 0;
    this.ctrlKey = (modifiers & CTRL) !== 0;
    this.altKey = (modifiers & ALT) !== 0;
    this.metaKey = (modifiers & META) !== 0;
  }

  preventDefault(): void {
    this.defaultPrevented = true;
  }

  stopImmediatePropagation(): void {
    this.stopped = true;
  }
}

class HeldKey {
  timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    readonly key: string,
    readonly keyCode: number,
    public modifiers: number,
    /** The repeat timer's callback, one per press; null for a key that does not repeat. */
    readonly tick: (() => void) | null,
  ) {}
}

/**
 * Turns native presses into key events for a focus manager.
 *
 * @remarks
 * The host calls {@link KeyBridge.down} when a press starts and
 * {@link KeyBridge.up} when it ends; the bridge raises `keydown` and `keyup`
 * events on the listeners it was given, shaped like a browser's. While an
 * arrow is down it repeats the `keydown` with `repeat` set, keyboard style:
 * first after `repeatDelay`, then every `repeatInterval`, so list navigation
 * keeps moving while the key is held. Other keys do not repeat (see
 * {@link KeyBridgeOptions.repeatKeys}): a timer runs only while a repeating
 * key is held. A host whose platform repeats keys itself turns the timer off
 * (`repeatDelay: 0`) and raises each native repeat with
 * {@link KeyBridge.raiseRepeat}. Which native input maps to which key name
 * is the host's business; a Menu button is `Backspace`, the name SolidTV maps
 * to `Back`.
 *
 * The bridge is the event target: pass it where a focus manager would take
 * `document`.
 *
 * `down`, `up` and `tap` return what `dispatchEvent` would: `false` when a
 * listener called `preventDefault()`, so the host can tell an unhandled press
 * from a consumed one.
 */
export class KeyBridge {
  readonly repeatDelay: number;
  readonly repeatInterval: number;
  readonly repeatKeys: readonly string[];
  private readonly target: KeyBridgeTarget | null;
  private readonly keydownListeners: KeyBridgeListener[] = [];
  private readonly keyupListeners: KeyBridgeListener[] = [];
  private readonly held: HeldKey[] = [];

  constructor(options?: KeyBridgeOptions) {
    this.repeatDelay =
      options === undefined || options.repeatDelay === undefined
        ? DEFAULT_REPEAT_DELAY
        : options.repeatDelay;
    this.repeatInterval =
      options === undefined || options.repeatInterval === undefined
        ? DEFAULT_REPEAT_INTERVAL
        : options.repeatInterval;
    this.repeatKeys =
      options === undefined || options.repeatKeys === undefined
        ? DEFAULT_REPEAT_KEYS
        : options.repeatKeys;
    this.target =
      options === undefined || options.target === undefined
        ? null
        : options.target;
  }

  addEventListener(
    type: KeyBridgeEventType,
    listener: KeyBridgeListener,
  ): void {
    const list =
      type === 'keydown' ? this.keydownListeners : this.keyupListeners;
    if (list.indexOf(listener) !== -1) {
      return;
    }
    list.push(listener);
  }

  removeEventListener(
    type: KeyBridgeEventType,
    listener: KeyBridgeListener,
  ): void {
    const list =
      type === 'keydown' ? this.keydownListeners : this.keyupListeners;
    const index = list.indexOf(listener);
    if (index === -1) {
      return;
    }
    list.splice(index, 1);
  }

  /**
   * A press started. Raises `keydown` and, for a repeating key, starts the
   * repeat timer. A key that is already down starts over as a fresh press.
   * `modifiers` is a bitmask of {@link SHIFT}, {@link CTRL}, {@link ALT} and
   * {@link META}, held with the key.
   */
  down(key: string, keyCode?: number, modifiers = 0): boolean {
    return this.press(key, keyCode, modifiers, true);
  }

  /**
   * A press whose repeats the host raises itself: `keydown` as
   * {@link KeyBridge.down} raises it, with no repeat timer whatever
   * `repeatDelay` is. For input that steps in its own rhythm, such as a touch
   * surface the finger glides over: each later step is a
   * {@link KeyBridge.raiseRepeat}, and {@link KeyBridge.up} ends the press.
   */
  hold(key: string, keyCode?: number, modifiers = 0): boolean {
    return this.press(key, keyCode, modifiers, false);
  }

  /** A press ended. Stops its repeats and raises `keyup`. */
  up(key: string, keyCode?: number, modifiers?: number): boolean {
    let code = keyCode;
    let mods = modifiers;
    const entry = this.find(key);
    if (entry !== null) {
      this.stopTimer(entry);
      this.held.splice(this.held.indexOf(entry), 1);
      if (code === undefined) {
        code = entry.keyCode;
      }
      if (mods === undefined) {
        mods = entry.modifiers;
      }
    }
    return this.dispatch(
      'keyup',
      key,
      code === undefined ? codeOf(key) : code,
      false,
      mods === undefined ? 0 : mods,
    );
  }

  /** A press with no hold: `down` then `up`. Returns the `down` result. */
  tap(key: string, keyCode?: number, modifiers = 0): boolean {
    const result = this.down(key, keyCode, modifiers);
    this.up(key, keyCode, modifiers);
    return result;
  }

  /**
   * Raises one repeat `keydown` for a held key, with no timer: for a host
   * whose platform repeats keys itself (Android's `repeatCount`). A key that
   * is not down raises nothing and returns true.
   */
  raiseRepeat(key: string): boolean {
    const entry = this.find(key);
    if (entry === null) {
      return true;
    }
    return this.dispatch(
      'keydown',
      entry.key,
      entry.keyCode,
      true,
      entry.modifiers,
    );
  }

  /** Whether `key` is between `down` and `up`. */
  isDown(key: string): boolean {
    return this.find(key) !== null;
  }

  /**
   * Releases every held key, raising its `keyup`. For the host's suspend
   * event: a press that was down when the app left the foreground has no
   * release coming.
   */
  releaseAll(): void {
    while (this.held.length > 0) {
      const entry = this.held[this.held.length - 1] as HeldKey;
      this.up(entry.key, entry.keyCode);
    }
  }

  private press(
    key: string,
    keyCode: number | undefined,
    modifiers: number,
    timed: boolean,
  ): boolean {
    const code = keyCode === undefined ? codeOf(key) : keyCode;
    let entry = this.find(key);
    if (entry === null) {
      const repeats =
        this.repeatDelay > 0 && this.repeatKeys.indexOf(key) !== -1;
      const created: HeldKey = new HeldKey(
        key,
        code,
        modifiers,
        repeats
          ? () => {
              this.repeat(created);
            }
          : null,
      );
      entry = created;
      this.held.push(entry);
    } else {
      this.stopTimer(entry);
      entry.modifiers = modifiers;
    }
    if (timed && entry.tick !== null) {
      entry.timer = setTimeout(entry.tick, this.repeatDelay);
    }
    return this.dispatch('keydown', key, code, false, modifiers);
  }

  private find(key: string): HeldKey | null {
    const held = this.held;
    for (let i = 0; i < held.length; i++) {
      const entry = held[i] as HeldKey;
      if (entry.key === key) {
        return entry;
      }
    }
    return null;
  }

  private stopTimer(entry: HeldKey): void {
    if (entry.timer === null) {
      return;
    }
    clearTimeout(entry.timer);
    entry.timer = null;
  }

  private repeat(entry: HeldKey): void {
    // Schedule before dispatching, so an `up` from inside a listener clears
    // this timer rather than racing a timer set after it.
    entry.timer = setTimeout(entry.tick as () => void, this.repeatInterval);
    this.dispatch('keydown', entry.key, entry.keyCode, true, entry.modifiers);
  }

  private dispatch(
    type: KeyBridgeEventType,
    key: string,
    keyCode: number,
    repeat: boolean,
    modifiers: number,
  ): boolean {
    const event = new KeyEvent(
      type,
      key,
      keyCode,
      repeat,
      modifiers,
      performance.now(),
    );
    // A copy: a listener may remove itself, or another, while this runs.
    const listeners = (
      type === 'keydown' ? this.keydownListeners : this.keyupListeners
    ).slice();
    for (let i = 0; i < listeners.length && !event.stopped; i++) {
      (listeners[i] as KeyBridgeListener)(event);
    }
    if (this.target !== null && !event.stopped) {
      this.target.dispatchEvent(event);
    }
    return event.defaultPrevented === false;
  }
}
