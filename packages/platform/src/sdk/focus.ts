import { activeElement } from '../core/activeElement.js';
import { Config } from '../core/config.js';
import type { ElementNode } from '../core/elementNode.js';
import {
  currentFocusTrap,
  focusPath,
  pressKey,
  type KeyDefaultAction,
  type KeyEventLike,
} from '../core/focusManager.js';
import { leftScene } from '../core/leftScene.js';
import { isElementNode, isFunction } from '../core/utils.js';

/** A focus scope survives virtualization through stable item keys. */
export function createFocusScope<K>(
  options: { restore?: () => void; wrap?: boolean } = {},
) {
  const entries = new Map<K, { focus(): void; disabled?(): boolean }>();
  let key: K | undefined,
    closed = false;
  function focus(value: K) {
    const entry = entries.get(value);
    if (closed || !entry || entry.disabled?.()) return false;
    key = value;
    entry.focus();
    return true;
  }
  function move(delta: number) {
    const available = [...entries]
      .filter(([, e]) => !e.disabled?.())
      .map(([k]) => k);
    if (!available.length || !delta) return false;
    const position = key === undefined ? -1 : available.indexOf(key);
    const start = position < 0 ? (delta > 0 ? -1 : available.length) : position;
    const index =
      options.wrap === false
        ? Math.max(0, Math.min(available.length - 1, start + delta))
        : (((start + delta) % available.length) + available.length) %
          available.length;
    return focus(available[index]!);
  }
  return {
    focus,
    move,
    selected: () => key,
    register(value: K, entry: { focus(): void; disabled?(): boolean }) {
      if (closed) throw new Error('Focus scope is closed');
      entries.set(value, entry);
      if (key === value && !entry.disabled?.()) entry.focus();
      return () => {
        if (entries.get(value) === entry) entries.delete(value);
      };
    },
    close() {
      if (!closed) {
        closed = true;
        entries.clear();
        options.restore?.();
      }
    },
  };
}

export interface FocusTraversalOptions {
  /** Wrap from the last field to the first. Defaults to true. */
  wrap?: boolean;
}

export interface FocusTraversal {
  /** Focusable elements currently in the group, in Tab order. */
  items(): ElementNode[];
  /** Index of the item focus is on or in, or -1 when it is outside the group. */
  activeIndex(): number;
  /**
   * The item `delta` positions from `from` (the active element by default),
   * as `move` would reach it, without moving focus: undefined at an end
   * without wrapping.
   */
  target(delta: number, from?: ElementNode): ElementNode | undefined;
  /** Move focus by `delta` positions. Returns false when it cannot move. */
  move(delta: number): boolean;
  next(): boolean;
  previous(): boolean;
  /**
   * Handle a Tab keydown. Returns true when the group took it: focus moved,
   * or it is on the group's last item (first, for Shift+Tab) and the group
   * does not wrap, which keeps it there. Pass the real event; `shiftKey`
   * reverses the direction.
   */
  handleTab(event: {
    key: string;
    shiftKey?: boolean;
    preventDefault?(): void;
  }): boolean;
}

/**
 * Ordered Tab traversal over an explicit list of fields. This is the
 * React Native `focusable` / HTML tab-order contract for scene-drawn forms,
 * where the browser cannot see the individual fields. The list is read on
 * every move, so fields can mount, unmount or be conditionally disabled
 * without rebuilding the traversal.
 */
export function createFocusTraversal(
  source: () => readonly (ElementNode | undefined)[],
  options: FocusTraversalOptions = {},
): FocusTraversal {
  const items = () =>
    source().filter((item): item is ElementNode => !!item && !leftScene(item));
  // Focus inside an item counts as being on it.
  const indexOnPath = (available: ElementNode[]) => {
    const path = focusPath();
    for (let i = 0; i < path.length; i++) {
      const index = available.indexOf(path[i]!);
      if (index !== -1) return index;
    }
    return -1;
  };
  const activeIndex = () => indexOnPath(items());

  const target = (delta: number, from?: ElementNode) => {
    const available = items();
    if (!available.length || !delta) return undefined;
    const current =
      from === undefined ? indexOnPath(available) : available.indexOf(from);
    let next: number;
    if (current < 0) {
      next = delta > 0 ? 0 : available.length - 1;
    } else {
      next = current + delta;
      if (options.wrap === false) {
        if (next < 0 || next >= available.length) return undefined;
      } else {
        next =
          ((next % available.length) + available.length) % available.length;
      }
    }
    return available[next];
  };
  const move = (delta: number) => {
    const to = target(delta);
    if (to === undefined) return false;
    to.setFocus();
    return true;
  };

  return {
    items,
    activeIndex,
    target,
    move,
    next: () => move(1),
    previous: () => move(-1),
    handleTab(event) {
      if (event.key !== 'Tab') return false;
      const took =
        move(event.shiftKey ? -1 : 1) ||
        (options.wrap === false && activeIndex() !== -1);
      if (took) event.preventDefault?.();
      return took;
    },
  };
}

/**
 * Moves focus to the next stop under `root` in tree order (the previous one
 * with `reverse`), around at the ends: Tab on a keyboard. From a node that is
 * no stop it goes to the one that follows (or precedes) it. A stop is a node a
 * click could focus (it has `onEnter`, `onFocus` or a focus style) and is
 * not disabled; hidden, `skipFocus` and leaving subtrees are skipped, and an
 * active focus trap is the root. False when there is no stop.
 */
export function focusNext(root: ElementNode, reverse = false): boolean {
  const stops: ElementNode[] = [];
  const active = activeElement();
  // Where focus is among them when it is on none, as after a removal left it
  // on the container.
  let from = 0;
  const collect = (node: ElementNode) => {
    if (node === active) from = stops.length;
    if (
      (node.onEnter || node.onFocus || node[Config.focusStateKey]) &&
      node.ariaDisabled !== true
    ) {
      stops.push(node);
    }
    for (const child of node.children) {
      if (
        isElementNode(child) &&
        child.rendered &&
        child.alpha !== 0 &&
        !child.skipFocus &&
        !child._leaving
      ) {
        collect(child);
      }
    }
  };
  collect(currentFocusTrap() ?? root);
  if (stops.length === 0) return false;
  const path = focusPath();
  let index = stops.indexOf(active!);
  // Focus inside a stop counts as being on it.
  for (let i = 0; index === -1 && i < path.length; i++) {
    index = stops.indexOf(path[i]!);
  }
  const next =
    index === -1 ? from - (reverse ? 1 : 0) : index + (reverse ? -1 : 1);
  stops[(next + stops.length) % stops.length]!.setFocus();
  return true;
}

// Handlers written for a browser may call either method.
const ENTER: KeyEventLike = Object.freeze({
  key: 'Enter',
  keyCode: 13,
  repeat: false,
  preventDefault() {},
  stopPropagation() {},
});

/**
 * The roles Space presses, as on the web. A node with `onEnter` and no role is
 * a button, as it is to assistive technology (`sdk/semantics.ts`).
 */
const pressesOnSpace = (node: ElementNode): boolean => {
  if (node.ariaDisabled === true) return false;
  const role = node.role;
  if (role === undefined) return isFunction(node.onEnter);
  return (
    role === 'button' ||
    role === 'checkbox' ||
    role === 'radio' ||
    role === 'switch'
  );
};

/**
 * The scene's default actions for the keys a keyboard has and a remote does
 * not, run when nothing on the focus path took the key (`mountApp` hands it
 * to the focus manager):
 *
 * - Tab and Shift+Tab move focus through the stops under `root`
 *   ({@link focusNext}). A `FocusGroup`, or any `onTab` on the path, takes
 *   Tab first.
 * - Space pressed and released on a button, checkbox, radio or switch, with
 *   focus still there, presses Enter on it once, as a browser clicks a
 *   button on Space's key-up.
 *
 * With Ctrl, Alt or Meta held either is a shortcut, the app's or the system's
 * (Alt+Tab, Cmd+Space), and does neither.
 */
export function keyboardDefaults(root: ElementNode): KeyDefaultAction {
  // The control Space went down on, while it is down.
  let spaced: ElementNode | undefined;
  return (event, mapped, up) => {
    const shortcut = event.ctrlKey || event.altKey || event.metaKey;
    if (mapped === 'Tab') {
      if (up || shortcut || !focusNext(root, event.shiftKey === true))
        return false;
      event.preventDefault?.();
      return true;
    }
    if (mapped !== 'Space') return false;
    const focused = activeElement();
    if (!up) {
      spaced =
        !shortcut && focused !== undefined && pressesOnSpace(focused)
          ? focused
          : undefined;
      if (spaced === undefined) return false;
      // A browser scrolls the page on Space.
      event.preventDefault?.();
      return true;
    }
    const target = spaced;
    spaced = undefined;
    if (target === undefined || target !== focused) return false;
    pressKey('Enter', ENTER);
    return true;
  };
}
