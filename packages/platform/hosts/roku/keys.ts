/**
 * The Roku remote as a key event target.
 *
 * SceneGraph reports a key as `(key, press)`. Each becomes one `keydown` or
 * `keyup` object carrying the fields the focus manager reads. Arrows, Select
 * and Back use the names the framework's default key map already knows
 * (`ArrowLeft`, `Enter`, `Backspace` for Back); the other keys use the W3C
 * `KeyboardEvent.key` names, which an app maps with {@link rokuKeyMap}.
 *
 * A held key arrives as one press and, when let go, one release, with nothing
 * in between (Roku OS 16; SceneGraph's own grids run a hold timer of their
 * own). So the source repeats a held key itself, as a keyboard does: a
 * `keydown` with `repeat` set after `delay` ms, then every `interval` ms. Only
 * the newest key repeats, and only while the app consumes it: the timer is
 * armed by a consumed key-down and gone after a repeat nothing consumed (the
 * end of a list), the release, another key's press, {@link
 * RokuKeySource.releaseAll} or {@link RokuKeySource.dispose}. So there is
 * one timer at most, and none while no key is held. A press the firmware
 * sends itself while the key is down is a repeat too, and the timer restarts
 * from it: the two never double up.
 */
import type {
  KeyEventLike,
  KeyEventTarget,
  KeyMap,
} from '@solid-multiplatform/platform';
import { reportError } from './report';

type Listener = (event: KeyEventLike) => void;

/** Firmware key name (lower case) to `[key, keyCode]`. */
const KEYS: Record<string, readonly [string, number]> = {
  left: ['ArrowLeft', 37],
  right: ['ArrowRight', 39],
  up: ['ArrowUp', 38],
  down: ['ArrowDown', 40],
  ok: ['Enter', 13],
  enter: ['Enter', 13],
  back: ['Backspace', 8],
  backspace: ['Backspace', 8],
  play: ['MediaPlayPause', 179],
  playonly: ['MediaPlay', 0],
  pause: ['MediaPause', 0],
  stop: ['MediaStop', 178],
  rewind: ['MediaRewind', 0],
  fastforward: ['MediaFastForward', 0],
  replay: ['InstantReplay', 0],
  options: ['Info', 0],
  search: ['Search', 0],
  guide: ['Guide', 0],
  channelup: ['ChannelUp', 0],
  channeldown: ['ChannelDown', 0],
};

/**
 * Handler names for the remote's media keys, for `startApp`'s `keyMap`:
 * `onPlayPause`, `onRewind`, `onFastForward`, `onInfo`, `onInstantReplay`.
 * Arrows, Enter and Back need no entry.
 */
export const rokuKeyMap: Partial<KeyMap> = {
  PlayPause: 'MediaPlayPause',
  Play: 'MediaPlay',
  Pause: 'MediaPause',
  Stop: 'MediaStop',
  Rewind: 'MediaRewind',
  FastForward: 'MediaFastForward',
  InstantReplay: 'InstantReplay',
  Info: 'Info',
};

class RokuKeyEvent implements KeyEventLike {
  defaultPrevented = false;
  constructor(
    readonly type: 'keydown' | 'keyup',
    readonly key: string,
    readonly keyCode: number,
    public repeat: boolean,
  ) {}
  preventDefault(): void {
    this.defaultPrevented = true;
  }
}

/** How the host repeats a held key; see {@link createKeySource}. */
export interface RokuKeyRepeat {
  /** Milliseconds from the press to the first repeat. Defaults to 400. */
  delay?: number;
  /** Milliseconds between repeats. Defaults to 110. */
  interval?: number;
  /**
   * The keys that repeat, by their `key` name. Defaults to the four arrows;
   * OK, Back and the media keys act once per press.
   */
  keys?: readonly string[];
}

const ARROWS = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];

export interface RokuKeySource extends KeyEventTarget {
  /**
   * Raises one remote key event. True when a handler consumed it: the focus
   * manager calls `preventDefault` on a handled key when
   * `Config.preventDefaultOnHandledKeys` is set, which the host sets.
   */
  dispatch(key: string, press: boolean): boolean;
  /**
   * Forgets the keys that are down and stops a repeat. Called when the
   * remote goes elsewhere while a key may be down (a system dialog opens,
   * the app is suspended, the anchor loses SceneGraph focus): that key's
   * release goes elsewhere too.
   */
  releaseAll(): void;
  /** Stops a repeat and raises nothing more. */
  dispose(): void;
}

/**
 * The key source of one anchor. `repeat` is how a held key repeats, or
 * `false` for one `keydown` per press.
 */
export function createKeySource(
  repeat: RokuKeyRepeat | false = {},
): RokuKeySource {
  const listeners: Record<'keydown' | 'keyup', Listener[]> = {
    keydown: [],
    keyup: [],
  };
  const held = new Set<string>();
  const options: RokuKeyRepeat = repeat || { keys: [] };
  const repeating = options.keys ?? ARROWS;
  const delay = options.delay ?? 400;
  const interval = options.interval ?? 110;
  // The key the timer repeats, while it is armed.
  let timer: ReturnType<typeof setTimeout> | undefined;
  let current: string | undefined;
  let currentCode = 0;

  /** Raises one event; true when a handler consumed it. */
  const emit = (
    type: 'keydown' | 'keyup',
    key: string,
    keyCode: number,
    isRepeat: boolean,
  ): boolean => {
    const event = new RokuKeyEvent(type, key, keyCode, isRepeat);
    // A copy: a handler may remove itself.
    const list = listeners[type].slice();
    for (let i = 0; i < list.length; i++) {
      try {
        list[i]!(event);
      } catch (error) {
        reportError('ROKU_KEY handler failed', error);
      }
    }
    return event.defaultPrevented;
  };
  const stop = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    current = undefined;
  };
  /**
   * Repeats `key` in `ms`. Called after its key-down was consumed; nothing
   * happens when a handler of that key-down let go of the key or armed
   * another.
   */
  const arm = (key: string, keyCode: number, ms: number) => {
    if (timer !== undefined || !held.has(key) || !repeating.includes(key))
      return;
    current = key;
    currentCode = keyCode;
    timer = setTimeout(tick, ms);
  };
  const tick = () => {
    const key = current!;
    const keyCode = currentCode;
    timer = undefined;
    current = undefined;
    if (emit('keydown', key, keyCode, true)) arm(key, keyCode, interval);
  };
  return {
    addEventListener(type, listener) {
      const list = listeners[type];
      if (list && !list.includes(listener)) list.push(listener);
    },
    removeEventListener(type, listener) {
      const list = listeners[type];
      const at = list ? list.indexOf(listener) : -1;
      if (at !== -1) list.splice(at, 1);
    },
    dispatch(key, press) {
      const known = KEYS[key.toLowerCase()];
      const name = known ? known[0] : key;
      const keyCode = known ? known[1] : 0;
      if (press) {
        // Only the newest key repeats, and a press the firmware sends while
        // the key is down replaces the timer.
        stop();
        const isRepeat = held.has(name);
        held.add(name);
        const handled = emit('keydown', name, keyCode, isRepeat);
        if (handled) arm(name, keyCode, isRepeat ? interval : delay);
        return handled;
      }
      // A release whose press went elsewhere (it closed a system dialog) is
      // not this app's key.
      if (!held.delete(name)) return false;
      if (current === name) stop();
      return emit('keyup', name, keyCode, false);
    },
    releaseAll() {
      stop();
      held.clear();
    },
    dispose() {
      stop();
      held.clear();
      listeners.keydown.length = 0;
      listeners.keyup.length = 0;
    },
  };
}
