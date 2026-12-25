import { createSignal, getOwner, onCleanup, runWithOwner } from 'solid-js';
import { Config, isDev } from './config.js';
import { supports } from '../sdk/capabilities.js';
export type * from './focusKeyTypes.js';
import { ElementNode } from './elementNode.js';
import type { KeyNameOrKeyCode, KeyMap } from './focusKeyTypes.js';
import { isFunction } from './utils.js';
import {
  activeElement,
  setActiveElement as setActiveElementSignal,
} from './activeElement.js';
import { focusVisibility } from '../sdk/capabilities.js';
import { leftScene, nearestLiveAncestor } from './leftScene.js';
import { focusRequested, requestFocus } from './postMutation.js';

let _signalWrapper: (cb: () => void) => void = (cb) => cb();

// ---------------------------------------------------------------------------
// Focus visibility
// ---------------------------------------------------------------------------
//
// Focus always exists (so Enter works from launch), but on a pointer-first
// host the ring is only drawn after a keyboard/D-pad interaction, as the
// web's `:focus-visible` does. The policy lives in the host's capabilities;
// this module keeps the modality the policy is about, and owns the `$focus`
// state that styles are drawn from.
//
// Turning the ring on or off touches only the current focus path: nothing
// here schedules work while the scene is idle.

/** Whether the last focus-moving interaction was a keyboard/D-pad one. */
const [focusVisible, setFocusVisible] = createSignal(false);
export { focusVisible };

/**
 * Whether a focused element should draw its focus style right now, given
 * the host's {@link focusVisibility} policy: what an app reads to say
 * whether the ring is drawn (`focusVisible` is only the modality, and a TV
 * draws the ring before any key). Reactive.
 */
export function isFocusVisible(): boolean {
  const policy = focusVisibility();
  if (policy === 'always') return true;
  if (policy === 'never') return false;
  return focusVisible();
}

const applyFocusState = (
  path: readonly ElementNode[],
  visible: boolean,
): void => {
  for (let i = 0; i < path.length; i++) {
    const elm = path[i]!;
    if (visible) elm.states?.add(Config.focusStateKey);
    else elm.states?.remove(Config.focusStateKey);
  }
};

/**
 * A pointer press focused something: hide the ring until a key moves focus.
 * Called by the scene pointer for every press; a policy of `always` ignores it.
 */
export function hideFocusVisible(): void {
  if (focusVisibility() !== 'auto' || !focusVisible()) return;
  setFocusVisible(false);
  applyFocusState(focusPath(), false);
}

/** A keyboard/D-pad key arrived: from now on focus draws its ring. */
const showFocusVisible = (): void => {
  if (focusVisibility() !== 'auto' || focusVisible()) return;
  setFocusVisible(true);
  applyFocusState(focusPath(), true);
};

type KeyMapEntries = Record<KeyNameOrKeyCode, string>;

const keyMapEntries: KeyMapEntries = {
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  Enter: 'Enter',
  ' ': 'Space',
  Tab: 'Tab',
  Backspace: 'Back',
  Escape: 'Escape',
};

/**
 * The event name a key maps to. Backspace is Back on a remote (Roku, a browser
 * TV, an Android TV bridge), where it is the Back button; on a keyboard it is
 * a text-editing key and must not navigate.
 */
const mappedEntry = (
  key: KeyNameOrKeyCode,
  keyCode: number,
): string | undefined => {
  if ((key === 'Backspace' || keyCode === 8) && !supports('remote'))
    return undefined;
  return keyMapEntries[key] || keyMapEntries[keyCode];
};

const flattenKeyMap = (
  keyMap: Partial<KeyMap>,
  targetMap: KeyMapEntries,
): KeyMapEntries => {
  const newTargetMap = targetMap;
  for (const [key, value] of Object.entries(keyMap)) {
    if (Array.isArray(value)) {
      value.forEach((v) => {
        newTargetMap[v] = key;
      });
    } else if (value === null) {
      // Unmap every key mapped to this name, defaults included (B4). The
      // entry keyed by the name itself goes too, as it always did.
      for (const mapped in newTargetMap) {
        if (newTargetMap[mapped] === key) delete newTargetMap[mapped];
      }
      delete newTargetMap[key];
    } else {
      newTargetMap[value as KeyNameOrKeyCode] = key;
    }
  }
  return newTargetMap;
};

// The handler prop names dispatch looks up for one key, built at the key's
// first event (per mapped name, or per `e.key` of an unmapped key) so that no
// event concatenates strings.
interface HandlerNames {
  /** `on<Name>`; undefined for an unmapped key, which only onKeyPress hears. */
  on: string | undefined;
  onRelease: string | undefined;
  onCapture: string;
  onCaptureRelease: string;
}

const mappedHandlerNames = new Map<string, HandlerNames>();
const unmappedHandlerNames = new Map<string, HandlerNames>();

let needFocusDebugStyles = true;
const addFocusDebug = (
  prevFocusPath: ElementNode[],
  newFocusPath: ElementNode[],
) => {
  if (needFocusDebugStyles) {
    const style = document.createElement('style');
    style.type = 'text/css';
    style.innerHTML = `
      [data-focus="3"] {
        border: 2px solid rgba(255, 33, 33, 0.2);
        border-radius: 5px;
        transition: border-color 0.3s ease;
      }

      [data-focus="2"] {
        border: 2px solid rgba(255, 33, 33, 0.4);
        border-radius: 5px;
        transition: border-color 0.3s ease;
      }

      [data-focus="1"] {
        border: 4px solid rgba(255, 33, 33, 0.9);
        border-radius: 5px;
        transition: border-color 0.5s ease;
      }
    `;
    document.head.appendChild(style);
    needFocusDebugStyles = false;
  }

  prevFocusPath.forEach((elm) => {
    elm.data = {
      ...elm.data,
      focus: undefined,
    };
  });

  newFocusPath.forEach((elm, i) => {
    elm.data = {
      ...elm.data,
      focus: i + 1,
    };
  });
};

// ---------------------------------------------------------------------------
// Focus History
// ---------------------------------------------------------------------------

export interface FocusHistoryEntry {
  timestamp: number;
  keyPressed: string | number | undefined;
  mappedKey: string | undefined;
  prev: ElementNode | undefined;
  next: ElementNode;
}

const MAX_FOCUS_HISTORY = 50;
const focusHistory: FocusHistoryEntry[] = [];

/**
 * WeakMap keyed by ElementNode so entries are automatically eligible for GC
 * when the element is no longer referenced elsewhere.
 */
const elementFocusData = new WeakMap<
  ElementNode,
  { focusCount: number; lastFocusedAt: number }
>();

/**
 * The key that triggered the most recent (non-throttled) propagation pass.
 * One record, updated in place: history entries copy its fields.
 */
const _pendingHistoryKey: {
  keyPressed: string | number | undefined;
  mappedKey: string | undefined;
} = { keyPressed: undefined, mappedKey: undefined };

const getElementLabel = (elm: ElementNode | undefined): string => {
  if (!elm) return 'None';
  // ElementNode exposes _id internally; componentName comes from the Babel devtools plugin
  const id = elm.id ?? elm._id;
  return id ?? elm.componentName ?? 'Unknown';
};

const recordFocusHistory = (
  next: ElementNode,
  prev: ElementNode | undefined,
): void => {
  if (isDev && Config.focusHistoryDebug > 0) {
    const now = performance.now();

    // Update WeakMap metadata for the element gaining focus
    const existing = elementFocusData.get(next);
    elementFocusData.set(next, {
      focusCount: (existing?.focusCount ?? 0) + 1,
      lastFocusedAt: now,
    });

    const entry: FocusHistoryEntry = {
      timestamp: now,
      keyPressed: _pendingHistoryKey.keyPressed,
      mappedKey: _pendingHistoryKey.mappedKey,
      prev,
      next,
    };

    focusHistory.push(entry);
    if (focusHistory.length > MAX_FOCUS_HISTORY) {
      focusHistory.shift();
    }

    printFocusHistory(Config.focusHistoryDebug);
  }
};

/** Returns a snapshot of the focus history ring buffer (up to 50 entries). */
export const getFocusHistory = (): Readonly<FocusHistoryEntry[]> =>
  focusHistory;

if (isDev) {
  console.log(
    'DEBUG: Last focus target stored in $f, use inspect($f) to jump to it in the Elements panel. Enable with Config.focusHistoryDebug = n',
  );
}
/**
 * Prints the last `count` focus history entries as a console.table.
 * Callable at any time from the browser console:  `printFocusHistory(20)`
 */
export const printFocusHistory = (count: number): void => {
  const entries = focusHistory.slice(-count);
  console.table(
    entries.map((e) => ({
      prev: getElementLabel(e.prev),
      key: e.mappedKey ?? e.keyPressed ?? '—',
      next: getElementLabel(e.next),
      nextElm: e.next,
      nextDiv: (e.next.lng as { div?: HTMLElement }).div,
    })),
  );

  // 2. Expose the most recent element for easy inspection
  const lastEntry = entries[entries.length - 1];
  if (lastEntry) {
    const lastElm = (lastEntry.next.lng as { div?: HTMLElement })?.div;
    if (lastElm) {
      (window as any).$f = lastElm;
    }
  }
};

// ---------------------------------------------------------------------------

/**
 * Built-in "apply focus" routine: diffs the focus path, fires
 * `onFocus`/`onBlur`/`onFocusChanged`, records history, then publishes the
 * active element through the `Config.setActiveElement` hook.
 *
 * This is what `ElementNode.setFocus()` ultimately invokes. It is intentionally
 * *not* the public `setActiveElement` export — that name is the raw signal
 * setter (see {@link ./activeElement.ts}). Keeping them separate is what stops
 * a custom `Config.setActiveElement` (wired to a setter) from recursing back
 * through the focus-path logic.
 */
/**
 * Modal-style focus containment. The innermost trap wins. Elements outside
 * the trap cannot become active until it is released, so a dialog keeps
 * directional navigation and programmatic focus inside its panel.
 */
const focusTraps: ElementNode[] = [];

/** Push a focus trap. The returned function removes it. */
export function pushFocusTrap(root: ElementNode): () => void {
  focusTraps.push(root);
  return () => {
    const index = focusTraps.lastIndexOf(root);
    if (index >= 0) focusTraps.splice(index, 1);
  };
}

/** The innermost active focus trap, if any. */
export function currentFocusTrap(): ElementNode | undefined {
  // A trap whose root was destroyed can no longer release itself: drop it
  // rather than refuse every focus move for a dialog that is gone. One whose
  // exit is running holds focus no longer, but may turn round.
  for (let i = focusTraps.length - 1; i >= 0; i--) {
    const trap = focusTraps[i]!;
    if (trap.destroyed === true) focusTraps.splice(i, 1);
    else if (!leftScene(trap)) return trap;
  }
  return undefined;
}

const insideFocusTrap = (elm: ElementNode, root: ElementNode): boolean => {
  let node: ElementNode | undefined = elm;
  while (node) {
    if (node === root) return true;
    node = node.parent;
  }
  return false;
};

export const setActiveElementCore = (elm: ElementNode) => {
  const trap = currentFocusTrap();
  if (trap && !insideFocusTrap(elm, trap)) return;
  const prev = activeElement();
  if (elm === prev) return;
  updateFocusPath(elm, prev);
  recordFocusHistory(elm, prev);
  // Reset key attribution so programmatic focus changes show '—' for key fields
  _pendingHistoryKey.keyPressed = undefined;
  _pendingHistoryKey.mappedKey = undefined;
  // Publish through the swappable hook rather than writing the signal directly,
  // so the active-element signal stays decoupled from this focus manager.
  Config.setActiveElement(elm);
};

export const [focusPath, setFocusPath] = createSignal<ElementNode[]>([]);

/**
 * The nearest live ancestor of `from` that can take focus, focused. Used when
 * the focused element itself is gone: tvOS moves focus to a nearby remaining
 * item rather than leaving the indicator nowhere. An ancestor whose
 * `forwardFocus` names nothing, or a node that is itself gone, is passed over;
 * when all of them are, the nearest live ancestor takes focus as it is.
 * Returns false when nothing of the old subtree remains (a screen change owns
 * the next focus).
 */
export function focusNearestLiveAncestor(
  from: ElementNode | undefined,
): boolean {
  const live = from === undefined ? undefined : nearestLiveAncestor(from);
  if (live === undefined) return false;
  for (
    let node: ElementNode | undefined = live;
    node !== undefined;
    node = node.parent
  ) {
    if (
      node.forwardFocus !== undefined ||
      node.onFocus !== undefined ||
      node.onEnter !== undefined ||
      node[Config.focusStateKey] !== undefined
    ) {
      node.setFocus();
      if (focusRequested()) return true;
    }
  }
  requestFocus(live, false);
  return true;
}

/**
 * How a container scrolls to a child that focus entered without a directional
 * step of its own (see {@link followingFocus}):
 *
 * - `reveal`: the least movement that shows the child whole, and none when it
 *   is already on screen. A pointer, Tab, hover focus and `setFocus()` from
 *   code: a list must not move under a pointer that is over it.
 * - `land`: where a walk with the arrows to that child would have left the
 *   container, at once. Screen-history restore: the screen comes back as the
 *   viewer left it.
 */
export type FocusFollow = 'reveal' | 'land';

let following: FocusFollow | undefined;

/**
 * Set while the focus manager tells the containers on a new focus path that
 * focus entered one of their children by something other than their own
 * arrow keys; undefined otherwise. A container's `onSelectedChanged` reads it
 * to scroll for that move rather than for a step.
 */
export function followingFocus(): FocusFollow | undefined {
  return following;
}

/**
 * Tells `container` that focus is in `child`, one of its children. A container
 * with `onChildFocused` handles it itself. Otherwise one with a numeric
 * `selected` (a `Row`, a `Column`) selects the child and runs
 * `onSelectedChanged(index, container, child, lastIndex)`, as an arrow key
 * would have. A container whose arrow keys moved focus already selected the
 * child: that is the identity test, and the key path stops there.
 */
const followChild = (container: ElementNode, child: ElementNode): void => {
  const hook = container.onChildFocused;
  if (typeof hook === 'function') {
    hook.call(container, child, container);
    return;
  }
  const selected = container.selected;
  if (typeof selected !== 'number') return;
  const children = container.children;
  if (children[selected] === child) return;
  const index = children.indexOf(child);
  if (index === -1) return;
  container.selected = index;
  const changed = container.onSelectedChanged;
  if (typeof changed === 'function')
    changed.call(container, index, container, child, selected);
};

/**
 * Brings the containers above `node` in line with focus at `node`, leaf
 * first, without waiting for focus to apply: every ancestor with a selection
 * selects the child `node` is in and scrolls for `mode`. The focus manager
 * does this (`reveal`) whenever focus moves; screen-history restore calls it
 * (`land`) right after `setFocus()`, inside {@link withoutTransitions}, so the
 * restored screen is in place before its first frame.
 */
export function followFocus(node: ElementNode, mode: FocusFollow): void {
  const previous = following;
  following = mode;
  try {
    let child = node;
    for (
      let current = node.parent;
      current !== undefined;
      current = current.parent
    ) {
      followChild(current, child);
      child = current;
    }
  } finally {
    following = previous;
  }
}

/**
 * A child that left moved the ones after it down an index: the containers
 * around focus select the child it is in where that child is now, so the next
 * arrow steps from there. Nothing is reported, as focus has not moved.
 */
const reselectFocused = (): void => {
  const path = focusPath();
  for (let i = 1; i < path.length; i++) {
    const container = path[i]!;
    if (
      typeof container.selected !== 'number' ||
      typeof container.onChildFocused === 'function'
    )
      continue;
    const index = container.children.indexOf(path[i - 1]!);
    if (index !== -1) container.selected = index;
  }
};

/**
 * Moves focus off the focused element when it has left the scene, so that keys
 * stop reaching the handlers of a node that is gone. Where the ring is
 * always drawn, focus goes to one of the remaining items, as tvOS does when
 * the focused item disappears, so the indicator stays somewhere the viewer
 * can find it ({@link focusNearestLiveAncestor}). Where it is not, focus goes
 * to the nearest ancestor still in the scene without a ring, as a browser
 * blurs a removed element: a following Enter activates nothing that was not
 * already around the removed node.
 *
 * Called by the post-mutation flush after an element left and no newer request
 * is pending. The focus phase calls it with the node of a request that has
 * left by then (a dialog's trigger, removed with the dialog): the surroundings
 * of that node are where focus goes. Focus on a node in the scene stays, as
 * after `focus()` on a detached element.
 */
export function restoreFocusAfterRemoval(
  from: ElementNode | undefined = activeElement(),
): void {
  if (from === undefined) return;
  reselectFocused();
  const focused = activeElement();
  if (focused !== undefined && !leftScene(focused)) return;
  if (focusVisibility() === 'always') {
    focusNearestLiveAncestor(from);
    return;
  }
  const live = nearestLiveAncestor(from);
  if (live === undefined) return;
  hideFocusVisible();
  requestFocus(live, false);
}

const updateFocusPath = (
  currentFocusedElm: ElementNode,
  prevFocusedElm: ElementNode | undefined,
) => {
  const prevFp = focusPath();
  const visible = isFocusVisible();
  // fp escapes through the focusPath signal, so it must be a fresh array; the
  // membership tests below run on paths of a handful of elements every single
  // keypress, where a linear scan beats allocating and hashing a Set.
  const fp: ElementNode[] = [];
  // Membership first, whatever the ring shows: hasFocus() reads it, and the
  // handlers below must see the new path. The old path is cleared and the new
  // one set, so a node on both ends up set.
  for (let i = 0; i < prevFp.length; i++) prevFp[i]!._inFocusPath = false;
  for (
    let current: ElementNode | undefined = currentFocusedElm;
    current !== undefined;
    current = current.parent
  ) {
    current._inFocusPath = true;
    fp.push(current);
  }

  // Every container on the path selects the child focus is in, before any
  // onFocus runs, as an arrow key selects before focus applies: a click, Tab
  // or restore leaves the next arrow moving from the focused child.
  followFocus(currentFocusedElm, 'reveal');

  for (let i = 0; i < fp.length; i++) {
    const current = fp[i]!;
    // Focus exists whether or not it is drawn: onFocus fires for a new path
    // member either way. `$focus` is the style state, so it follows the
    // visibility policy.
    if (prevFp.indexOf(current) === -1 || current === currentFocusedElm) {
      if (visible) current.states?.add(Config.focusStateKey);
      if (typeof current.onFocus === 'function')
        current.onFocus.call(
          current,
          currentFocusedElm,
          prevFocusedElm,
          current,
        );
      if (typeof current.onFocusChanged === 'function')
        current.onFocusChanged.call(
          current,
          true,
          currentFocusedElm,
          prevFocusedElm,
          current,
        );
    }
  }

  for (let i = 0; i < prevFp.length; i++) {
    const elm = prevFp[i]!;
    if (fp.indexOf(elm) === -1) {
      elm.states?.remove(Config.focusStateKey);
      if (typeof elm.onBlur === 'function')
        elm.onBlur.call(elm, currentFocusedElm, prevFocusedElm!, elm);
      if (typeof elm.onFocusChanged === 'function')
        elm.onFocusChanged.call(
          elm,
          false,
          currentFocusedElm,
          prevFocusedElm,
          elm,
        );
    }
  }

  if (Config.focusDebug) {
    addFocusDebug(prevFp, fp);
  }

  _signalWrapper(() => setFocusPath(fp));
};

let lastGlobalKeyPressTime = 0;
let lastInputKey: string | number | undefined;

// Per-element throttleInput applies to key presses only, like the global
// Config.throttleInput: a release is never dropped and never starts a window
// (B3).
const isElementThrottled = (
  elm: ElementNode,
  sameKey: boolean,
  currentTime: number,
): boolean =>
  elm.throttleInput !== undefined &&
  sameKey &&
  elm._lastAnyKeyPressTime !== undefined &&
  currentTime - elm._lastAnyKeyPressTime < elm.throttleInput;

const propagateKeyPress = (
  e: KeyboardEvent,
  mappedEvent?: string,
  isUp: boolean = false,
): boolean => {
  const currentTime = performance.now();
  const key: KeyNameOrKeyCode = e.key || e.keyCode;
  const sameKey = lastInputKey === key;
  lastInputKey = key;

  if (!isUp && Config.throttleInput) {
    if (
      sameKey &&
      currentTime - lastGlobalKeyPressTime < Config.throttleInput
    ) {
      if (isDev && Config.keyDebug) {
        console.log(
          `Keypress throttled by global Config.throttleInput: ${Config.throttleInput}ms`,
        );
      }
      // Dropped on purpose, so consumed: the same answer an element's own
      // throttleInput gives below, and what a host asking through
      // Config.preventDefaultOnHandledKeys needs to hear.
      return true;
    }
    lastGlobalKeyPressTime = currentTime;
  }

  // Keyup events don't trigger focus changes, so don't record their key.
  if (!isUp) {
    _pendingHistoryKey.keyPressed = key;
    _pendingHistoryKey.mappedKey = mappedEvent;
  }

  const fp = focusPath();
  if (fp.length === 0) return false;

  // The handler prop names for this key, built at its first event. This and
  // the two walks below are written out here rather than in helpers: a
  // helper with this one call site becomes a closure per event under
  // terser's default reduce_funcs.
  const keyBase = mappedEvent || e.key;
  const names = mappedEvent ? mappedHandlerNames : unmappedHandlerNames;
  let handlerNames = names.get(keyBase);
  if (handlerNames === undefined) {
    handlerNames = {
      on: mappedEvent ? 'on' + keyBase : undefined,
      onRelease: mappedEvent ? 'on' + keyBase + 'Release' : undefined,
      onCapture: 'onCapture' + keyBase,
      onCaptureRelease: 'onCapture' + keyBase + 'Release',
    };
    names.set(keyBase, handlerNames);
  }

  // Capture phase: walk the focus path root→leaf. A capture handler that
  // returns true claims the event, as does an element that is rate-limited.
  let finalFocusElm = fp[0]!;
  const captureEvent = isUp
    ? handlerNames.onCaptureRelease
    : handlerNames.onCapture;
  const captureKey = isUp ? 'onCaptureKeyRelease' : 'onCaptureKey';

  for (let i = fp.length - 1; i >= 0; i--) {
    const elm = fp[i]!;
    if (!isUp && isElementThrottled(elm, sameKey, currentTime)) return true;

    const captureHandler = elm[captureEvent] || elm[captureKey];
    if (
      isFunction(captureHandler) &&
      captureHandler.call(elm, e, elm, finalFocusElm, mappedEvent) === true
    ) {
      if (!isUp) elm._lastAnyKeyPressTime = currentTime;
      return true;
    }
  }

  // Bubble phase: walk the focus path leaf→root, reading its leaf again as
  // the capture phase did. lastHandlerSeen is the last element that had
  // *any* matching handler, for the no-handler debug log.
  finalFocusElm = fp[0]!;
  const eventHandlerKey = isUp ? handlerNames.onRelease : handlerNames.on;
  let lastHandlerSeen: ElementNode | undefined;

  for (let i = 0; i < fp.length; i++) {
    const elm = fp[i]!;
    if (!isUp && isElementThrottled(elm, sameKey, currentTime)) return true;

    let handled = false;
    if (eventHandlerKey) {
      const eventHandler = elm[eventHandlerKey];
      if (isFunction(eventHandler)) {
        lastHandlerSeen = elm;
        handled =
          eventHandler.call(elm, e, elm, finalFocusElm, mappedEvent) === true;
      }
    }
    if (!handled && !isUp) {
      const fallbackHandler = elm.onKeyPress;
      if (isFunction(fallbackHandler)) {
        lastHandlerSeen = elm;
        handled =
          fallbackHandler.call(elm, e, mappedEvent, elm, finalFocusElm) ===
          true;
      }
    }

    if (handled) {
      if (!isUp) elm._lastAnyKeyPressTime = currentTime;
      return true;
    }
  }

  if (isDev && Config.keyDebug && !isUp) {
    const detail = `key="${e.key}", mappedEvent=${mappedEvent}, isUp=${isUp}`;
    if (lastHandlerSeen) {
      console.log(`Keypress bubbled, ${detail}`, lastHandlerSeen);
    } else {
      console.log(`No event handler available for keypress: ${detail}`);
    }
  }

  return false;
};

// `key` is not a stable identity for a physical key across key-down and key-up.
// webOS reports Back's key-down as { key: 'GoBack', keyCode: 461 } and its
// key-up as { key: 'Unidentified', keyCode: 461 } — same key, two names, with
// only the keyCode shared. So a key is identified by *every* name its event
// carries, and two events are the same key if any identity matches.
const UNIDENTIFIED = 'Unidentified';

// An event's two identities, read as two values so that key dispatch builds
// no array; undefined when the event does not carry that one.
// 'Unidentified' names no particular key. Treating it as an identity would
// conflate every key that reports it.
const keyNameId = (e: KeyboardEvent): KeyNameOrKeyCode | undefined =>
  e.key && e.key !== UNIDENTIFIED ? e.key : undefined;
const keyCodeId = (e: KeyboardEvent): KeyNameOrKeyCode | undefined =>
  e.keyCode ? e.keyCode : undefined;

const keyIdentities = (
  keyOrEvent: KeyboardEvent | KeyNameOrKeyCode,
): KeyNameOrKeyCode[] => {
  if (typeof keyOrEvent !== 'object') return [keyOrEvent];
  const ids: KeyNameOrKeyCode[] = [];
  const name = keyNameId(keyOrEvent);
  if (name !== undefined) ids.push(name);
  const code = keyCodeId(keyOrEvent);
  if (code !== undefined) ids.push(code);
  return ids;
};

// Keys whose auto-repeat key-downs are dropped before propagation.
//
// A hold action typically moves focus (opening a context menu, say) while the
// key is still physically down. Two things then go wrong, and neither can be
// fixed by the element that owns the hold, because it is no longer in the focus
// path: the trailing auto-repeats propagate down the *new* focus path and fire
// whatever just took focus, and the key-up goes there too, so the owner's
// release handler never runs.
//
// Both are propagation concerns, so the latch lives here. The release callback
// is what lets a suppressor still learn about a key-up it can no longer receive
// through the focus path.
type Suppression = {
  ids: KeyNameOrKeyCode[];
  onRelease?: () => void;
};

// Indexed under every identity of the suppressed key, so a key-up naming the
// key differently still finds it. Entries for one key share a Suppression.
const suppressedKeys = new Map<KeyNameOrKeyCode, Suppression>();

// An event's entry in a map keyed by key identity: looked up under its name,
// then its keyCode (keyNameId, keyCodeId), either of which may be undefined.
const findByIdentity = <T>(
  map: Map<KeyNameOrKeyCode, T>,
  name: KeyNameOrKeyCode | undefined,
  code: KeyNameOrKeyCode | undefined,
): T | undefined => {
  let found: T | undefined;
  if (name !== undefined) found = map.get(name);
  if (found === undefined && code !== undefined) found = map.get(code);
  return found;
};

const findSuppression = (
  name: KeyNameOrKeyCode | undefined,
  code: KeyNameOrKeyCode | undefined,
): Suppression | undefined => findByIdentity(suppressedKeys, name, code);

// Every key that is down with no key-up yet. Indexed under every identity
// like suppressedKeys, so a key-up naming the key differently (webOS Back)
// still ends the press. One entry per press: its repeats reuse it.
type HeldKey = {
  ids: KeyNameOrKeyCode[];
  /** When the key last sent a key-down, for Config.inferKeyRepeat. */
  time: number;
  /** When a key-down of this press last reached the focus path, for coalescing. */
  delivered: number;
  /** Whether an auto-repeat of this press has arrived. */
  repeated: boolean;
};
const heldKeys = new Map<KeyNameOrKeyCode, HeldKey>();

// A repeat this soon after the last delivered key-down of its key (the press
// or a repeat) is dropped: a stalled thread replays the press and its queued
// repeats in one frame, and each would move focus and lay out again for a
// frame nobody sees.
const REPEAT_COALESCE_MS = 16;

// Records a key-down in heldKeys and returns its entry; undefined for a key
// with no identity. With Config.inferKeyRepeat set, a key-down that follows a
// key-down of the same key, with no key-up between, by less than that many ms
// is marked as a repeat. KeyboardEvent.repeat is a read-only getter; an own
// property shadows it, so handlers, useHold and the checks in handleKeyEvents
// all read the same value.
const holdKey = (
  e: KeyboardEvent,
  name: KeyNameOrKeyCode | undefined,
  code: KeyNameOrKeyCode | undefined,
  now: number,
): HeldKey | undefined => {
  const held = findByIdentity(heldKeys, name, code);
  if (held === undefined) {
    if (name === undefined && code === undefined) return undefined;
    const ids = keyIdentities(e);
    const entry: HeldKey = {
      ids,
      time: now,
      delivered: -Infinity,
      repeated: e.repeat === true,
    };
    for (let i = 0; i < ids.length; i++) heldKeys.set(ids[i]!, entry);
    return entry;
  }
  const windowMs = Config.inferKeyRepeat;
  if (!e.repeat && windowMs && now - held.time < windowMs) {
    Object.defineProperty(e, 'repeat', { value: true });
  }
  held.time = now;
  // A fresh key-down with no key-up since the last one is a new press: the
  // key-up went missing (webOS), and the repeats seen belong to the old one.
  held.repeated = e.repeat === true;
  return held;
};

const releaseHeldKey = (
  name: KeyNameOrKeyCode | undefined,
  code: KeyNameOrKeyCode | undefined,
): void => {
  const held = findByIdentity(heldKeys, name, code);
  if (!held) return;
  const ids = held.ids;
  for (let i = 0; i < ids.length; i++) heldKeys.delete(ids[i]!);
};

/**
 * Whether a key is held down: no key-up has arrived since its key-down, and
 * either an auto-repeat of it has arrived or the host's key-ups are reliable
 * (`Config.keyUpReliable`). With `requireRepeat`, only once an auto-repeat has
 * arrived. Repeats the focus manager consumed count too, so a key that acts
 * once per press (Enter) still tells a hold from a tap.
 *
 * Pass the `KeyboardEvent` of the press where you have one: the key is then
 * matched on both its name and its keyCode, as a key-up is.
 */
export const isKeyHeld = (
  keyOrEvent: KeyboardEvent | KeyNameOrKeyCode,
  requireRepeat = false,
): boolean => {
  const held =
    typeof keyOrEvent !== 'object'
      ? heldKeys.get(keyOrEvent)
      : findByIdentity(heldKeys, keyNameId(keyOrEvent), keyCodeId(keyOrEvent));
  if (held === undefined) return false;
  return held.repeated || (!requireRepeat && Config.keyUpReliable);
};

const liftSuppression = (found: Suppression | undefined): void => {
  if (!found) return;
  // Drop every alias, not just the one that matched.
  const ids = found.ids;
  for (let i = 0; i < ids.length; i++) suppressedKeys.delete(ids[i]!);
  found.onRelease?.();
};

/**
 * Drop auto-repeat key-downs for `keyOrEvent` until the key is released.
 *
 * Suppression is lifted by the key's key-up, or by the next fresh (non-repeat)
 * key-down — the latter so platforms that swallow key-up (webOS) can't wedge a
 * key permanently. Non-repeat key-downs are never suppressed. `onRelease` runs
 * when suppression lifts, whichever way it lifts, and is delivered regardless of
 * where focus has moved in the meantime.
 *
 * Pass the `KeyboardEvent` where you have one: the key is then matched on both
 * its name and its keyCode, which is what lets a key-up reporting a different
 * `key` for the same physical key (webOS Back) still lift the suppression.
 *
 * `useHold` calls this itself when a hold fires; call it directly only when
 * implementing hold behavior outside that primitive.
 */
export const suppressKeyUntilRelease = (
  keyOrEvent: KeyboardEvent | KeyNameOrKeyCode,
  onRelease?: () => void,
): void => {
  const ids = keyIdentities(keyOrEvent);
  if (ids.length === 0) return;
  const suppression: Suppression = { ids, onRelease };
  for (const id of ids) suppressedKeys.set(id, suppression);
};

/**
 * Lift suppression added by {@link suppressKeyUntilRelease} early, running its
 * release callback.
 */
export const releaseKeySuppression = (
  keyOrEvent: KeyboardEvent | KeyNameOrKeyCode,
): void => {
  liftSuppression(
    typeof keyOrEvent !== 'object'
      ? suppressedKeys.get(keyOrEvent)
      : findSuppression(keyNameId(keyOrEvent), keyCodeId(keyOrEvent)),
  );
};

/**
 * What a key does when nothing on the focus path took it, as a browser's
 * default action: Tab moving focus, say. `mapped` is the key map's name for
 * the key, `up` says whether this is its key-up. Returns whether it acted,
 * which counts as the app consuming the event.
 */
export type KeyDefaultAction = (
  event: KeyEventLike,
  mapped: string | undefined,
  up: boolean,
) => boolean;

// The mounted focus manager's default action (one focus manager, as with its
// owner below).
let defaultAction: KeyDefaultAction | undefined;

// Returns whether the app consumed the event: a handler took it, the default
// action acted, or the focus manager dropped it on purpose (a suppressed or
// non-repeating repeat, a throttled press).
const handleKeyEvents = (
  keydown?: KeyboardEvent,
  keyup?: KeyboardEvent,
): boolean => {
  if (keydown) {
    // A real key reached the app: on a pointer-first host this is what makes
    // the focus ring appear. Synthetic presses (pressKey) do not come here.
    showFocusVisible();
    const name = keyNameId(keydown);
    const code = keyCodeId(keydown);
    const now = performance.now();
    const held = holdKey(keydown, name, code, now);
    const mapped = mappedEntry(keydown.key, keydown.keyCode);
    if (keydown.repeat) {
      if (findSuppression(name, code)) return true;
      if (mapped !== undefined) {
        // One press is one action, whatever the host repeats: of the mapped
        // keys only the repeating ones (the arrows) act again while held.
        // Enter, Back, Space and Escape repeats stop here.
        if (Config.repeatingKeys.indexOf(mapped) === -1) return true;
        if (held !== undefined && now - held.delivered < REPEAT_COALESCE_MS)
          return true;
      }
    } else {
      // A fresh press starts a new gesture, so the previous one is over even
      // though its key-up never arrived. Settle it before handling this press.
      liftSuppression(findSuppression(name, code));
    }
    if (held !== undefined) held.delivered = now;

    return (
      propagateKeyPress(keydown, mapped) ||
      (defaultAction !== undefined && defaultAction(keydown, mapped, false))
    );
  }
  if (keyup) {
    // The key is up: whatever was suppressing its repeats is done. Settle it
    // before propagating, so a suppressor that is still in the focus path sees
    // its own release callback rather than a second one via the key-up below.
    const name = keyNameId(keyup);
    const code = keyCodeId(keyup);
    releaseHeldKey(name, code);
    liftSuppression(findSuppression(name, code));

    const mapped = mappedEntry(keyup.key, keyup.keyCode);
    return (
      propagateKeyPress(keyup, mapped, true) ||
      (defaultAction !== undefined && defaultAction(keyup, mapped, true))
    );
  }
  return false;
};

/**
 * What the focus manager reads off a key event. A browser's `KeyboardEvent`
 * has these; a host without a DOM raises objects that carry at least them,
 * and key handlers receive whichever object the host raised.
 */
export interface KeyEventLike {
  readonly key: string;
  readonly keyCode: number;
  readonly repeat: boolean;
  /** Held with the key; optional, as a host's own event objects vary. */
  readonly shiftKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly altKey?: boolean;
  readonly metaKey?: boolean;
  /** The app's own hardware-Back event, not a real key press. */
  readonly synthetic?: boolean;
  /**
   * Called on an event the app consumed when
   * `Config.preventDefaultOnHandledKeys` is set; optional, since a host's
   * own event objects need not have it.
   */
  preventDefault?(): void;
}

/**
 * Where {@link useFocusManager} listens for `keydown` and `keyup`: `document`
 * in a browser, or anything with the same two methods on a host without one,
 * such as a native key bridge.
 */
export interface KeyEventTarget {
  addEventListener(
    type: 'keydown' | 'keyup',
    listener: (event: KeyEventLike) => void,
  ): void;
  removeEventListener(
    type: 'keydown' | 'keyup',
    listener: (event: KeyEventLike) => void,
  ): void;
}

// The key event being dispatched, handed to dispatchKeyDown/dispatchKeyUp so
// that a key event allocates no closure. Each takes it on entry, so a handler
// that raises another key event cannot disturb the one in progress.
let _dispatchEvent: KeyEventLike | undefined;

// Handlers are typed as KeyboardEvent throughout; on a host that raises its
// own objects they see those, which carry the fields read here.
const dispatchKeyDown = (): void => {
  const event = _dispatchEvent!;
  _dispatchEvent = undefined;
  if (
    handleKeyEvents(event as KeyboardEvent, undefined) &&
    Config.preventDefaultOnHandledKeys
  ) {
    event.preventDefault?.();
  }
};

const dispatchKeyUp = (): void => {
  const event = _dispatchEvent!;
  _dispatchEvent = undefined;
  if (
    handleKeyEvents(undefined, event as KeyboardEvent) &&
    Config.preventDefaultOnHandledKeys
  ) {
    event.preventDefault?.();
  }
};

/**
 * Sends one mapped key through the focus path as a key press from the host
 * would, then releases it: `pressKey('Enter', …)` runs the same capture,
 * `onEnter` and `onKeyPress` handlers, throttling included. It is how input
 * that is not a key acts as one: a pointer click, a wheel step, an action
 * from assistive technology. Returns whether a handler took the press.
 */
export const pressKey = (mapped: string, event: KeyEventLike): boolean => {
  let handled = false;
  _signalWrapper(() => {
    handled = propagateKeyPress(event as KeyboardEvent, mapped);
    propagateKeyPress(event as KeyboardEvent, mapped, true);
  });
  return handled;
};

/**
 * Listens for keys on `target` (`document` by default) and sends them along
 * the focus path, with `userKeyMap` merged over the default key map. A key
 * no handler took goes to `unhandled`, the scene's default action (`mountApp`
 * passes Tab and Space there).
 */
export const useFocusManager = (
  userKeyMap?: Partial<KeyMap>,
  target?: KeyEventTarget,
  unhandled?: KeyDefaultAction,
) => {
  if (userKeyMap) {
    flattenKeyMap(userKeyMap, keyMapEntries);
  }
  defaultAction = unhandled;

  // Before the target parameter existed the second argument was ignored, and
  // an object that cannot listen (the removed hold options, say) still is.
  const eventTarget: KeyEventTarget =
    target !== undefined && isFunction(target.addEventListener)
      ? target
      : document;

  // Capture the calling owner so signal updates and key-event reactions
  // can run inside it — needed for programmatic .setFocus(), post-mutation
  // focus, and any effect subscribers that rely on onCleanup.
  const owner = getOwner();
  const ownerContext = (cb: () => void) => {
    runWithOwner(owner, cb);
  };
  _signalWrapper = ownerContext;
  // Drive the active-element signal inside this owner so its effect subscribers
  // have a parent for cleanup. Consumers replacing the focus manager can wire
  // Config.setActiveElement themselves instead of calling useFocusManager.
  Config.setActiveElement = (elm) =>
    ownerContext(() => setActiveElementSignal(elm));

  // One listener per event type, run inside the owner like ownerContext,
  // with no closure per event.
  const keyPressHandler = (event: KeyEventLike) => {
    _dispatchEvent = event;
    runWithOwner(owner, dispatchKeyDown);
  };
  const keyUpHandler = (event: KeyEventLike) => {
    _dispatchEvent = event;
    runWithOwner(owner, dispatchKeyUp);
  };

  eventTarget.addEventListener('keydown', keyPressHandler);
  eventTarget.addEventListener('keyup', keyUpHandler);

  onCleanup(() => {
    eventTarget.removeEventListener('keydown', keyPressHandler);
    eventTarget.removeEventListener('keyup', keyUpHandler);
    suppressedKeys.clear();
    heldKeys.clear();
    if (defaultAction === unhandled) defaultAction = undefined;
  });
};
