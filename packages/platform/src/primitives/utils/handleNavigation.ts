import * as s from 'solid-js';
import * as lng from '../../index.js';
import * as lngp from '../index.js';
import { clipBand, type ClipBand } from '../../sdk/reveal.js';
import { motion as tokens, TRACKING } from '../../core/motion/tokens.js';

// Focus scrolling in a Row or Column runs the platform's scroll token, one
// curve for both directions: a reversal never changes curve (on Roku, never
// leaves the compositor), and a press that takes a moving list over carries
// its speed. Read when a press runs, so `setMotion` before render applies.
const scrollX = {
  get x() {
    return tokens().scroll;
  },
};
const scrollY = {
  get y() {
    return tokens().scroll;
  },
};
/** A Row's `transitionLeft`: the platform's scroll token on `x`. */
export const defaultTransitionBack: { readonly x: lng.AnimationSettings } =
  scrollX;
/** A Row's `transitionRight`: the platform's scroll token on `x`. */
export const defaultTransitionForward: { readonly x: lng.AnimationSettings } =
  scrollX;
/** A Column's `transitionDown`: the platform's scroll token on `y`. */
export const defaultTransitionDown: { readonly y: lng.AnimationSettings } =
  scrollY;
/** A Column's `transitionUp`: the platform's scroll token on `y`. */
export const defaultTransitionUp: { readonly y: lng.AnimationSettings } =
  scrollY;

function idxInArray(idx: number, arr: readonly unknown[]): boolean {
  return idx >= 0 && idx < arr.length;
}

/**
 * Whether navigation passes over a child: always one whose exit is running,
 * else `skipFocus` decides when it is set.
 * Otherwise a text is a label, not a focus stop, unless it takes focus the way
 * a pointer target does: `onEnter`, `onFocus` or a focus-state style.
 */
function skipsFocus(child: lng.ElementNode['children'][number]): boolean {
  if ((child as lng.ElementNode)._leaving) return true;
  const skip = child.skipFocus as boolean | undefined;
  if (skip !== undefined || child._type === lng.NodeType.Element) {
    return !!skip;
  }
  return !(child.onEnter || child.onFocus || child[lng.Config.focusStateKey]);
}

function findFirstFocusableChildIdx(
  el: lngp.NavigableElement,
  from = 0,
  delta = 1,
): number {
  const children = el.children;
  const length = children.length;
  const wrap = el.wrap;
  // Visits each child at most once, so with wrap and every child skipFocus
  // the search ends (B1). With no children there is nothing to find: -1.
  let i = from;
  for (let n = 0; n < length; n++, i += delta) {
    if (!(i >= 0 && i < length)) {
      if (wrap) {
        i = ((i % length) + length) % length;
      } else break;
    }
    const child = children[i];
    if (child !== undefined && !skipsFocus(child)) {
      return i;
    }
  }
  return -1;
}

function selectChild(el: lngp.NavigableElement, index: number): boolean {
  const child = el.children[index];

  if (child == null || skipsFocus(child)) {
    el.selected = -1;
    return false;
  }

  const lastSelected = el.selected;
  el.selected = index;

  if (!lng.isFocused(child)) {
    child.setFocus();
  }

  // Always call onSelectedChanged on first focus for clients
  el.onSelectedChanged?.(index, el, child as lng.ElementNode, lastSelected);

  return true;
}

/** @deprecated Use {@link navigableForwardFocus} instead */
export function onGridFocus(
  _?: lngp.OnSelectedChanged,
): lng.ForwardFocusHandler {
  return function () {
    return navigableForwardFocus.call(this, this);
  };
}

/**
 * Forwards focus to the first focusable child of a {@link lngp.NavigableElement} and
 * selects it.
 *
 * @example
 * ```tsx
 * <view
 *   selected={0}
 *   forwardFocus={navigableForwardFocus}
 *   onSelectedChanged={(idx, el, child, lastIdx) => {...}}
 * >
 * ```
 */
export const navigableForwardFocus: lng.ForwardFocusHandler = function () {
  const navigable = this as lngp.NavigableElement;

  // A wrapper with forwardFocus but no `selected` prop has none: `Math.max`
  // on undefined is NaN, and the search below then never finds its index —
  // it spun forever (a hung page, an ANR on a TV).
  let selected = Number.isFinite(navigable.selected)
    ? Math.max(navigable.selected!, 0)
    : 0;

  if (this.children.length === 0) {
    return false;
  }

  if (selected !== 0) {
    selected = lng.clamp(selected, 0, Math.max(0, this.children.length - 1));
    while (!idxInArray(selected, this.children)) {
      selected--;
    }
  }

  const from = selected;
  selected = findFirstFocusableChildIdx(navigable, from);
  // None from there on (the selected child is the last one and is leaving):
  // the nearest one before it.
  if (selected === -1 && from > 0)
    selected = findFirstFocusableChildIdx(navigable, from - 1, -1);
  // update selected as firstfocusable maybe different if first element has skipFocus
  navigable.selected = selected;
  return selectChild(navigable, selected);
};

type Transition = Record<string, unknown>;

/** The settings of one tracking leg. Never changed once made. */
type TrackingLeg = Readonly<lng.AnimationSettings>;

/**
 * One leg per whole millisecond and role, shared: a backend keeps a running
 * animation and retargets it while it is handed the same settings object,
 * so a leg is never edited, and a held arrow's steady repeats reuse one.
 */
const trackingLegs = new Map<number, TrackingLeg>();
const ROLES = [undefined, 'ui', 'scroll', 'gesture'] as const;

function trackingLeg(
  duration: number,
  role: lng.AnimationSettings['role'],
): TrackingLeg {
  const key = duration * ROLES.length + ROLES.indexOf(role);
  let leg = trackingLegs.get(key);
  if (leg === undefined) {
    leg = { easing: TRACKING.easing, duration, role };
    trackingLegs.set(key, leg);
  }
  return leg;
}

/** A list's navigation motion, kept out of the node. */
interface NavMotion {
  /** The transition the app set, which every step goes on top of. */
  base: Transition | undefined;
  /** What the list's `transition` is set to: one object for every step. */
  applied: Transition;
  /** The step transition `applied` carries the keys of. */
  step: Transition | undefined;
  /** When the previous step ran, on the `performance.now()` clock. */
  last: number;
}

const navMotion = new WeakMap<lng.ElementNode, NavMotion>();

/**
 * Sets a list's `transition` for one navigation step, before the step moves
 * it. A press animates with `step` (the list's `transitionUp`, `Down`,
 * `Left` or `Right`) under the transition the app set, which wins for a prop
 * both name. A held arrow's repeats (`repeat`) track instead: each leg is
 * linear and lasts `TRACKING.lead` (1.5) times the time since the previous
 * step, at most the configured duration, so a repeat that comes late (timer
 * jitter, a slow frame) still finds the leg running and takes it over at
 * its speed, rather than a list that has stopped. At a steady repeat rate
 * the legs settle to exactly that rate's speed. A leg keeps the role of the
 * settings it stands in for. Roku runs a linear leg natively. A spring is
 * left as it is: retargeted, it goes on at the speed it has.
 *
 * The list keeps one transition object; a repeat allocates nothing.
 */
export function applyNavigationTransition(
  el: lng.ElementNode,
  step: lng.NodeStyles['transition'] | undefined,
  repeat: boolean,
): void {
  const now = performance.now();
  let motion = navMotion.get(el);
  if (motion === undefined) {
    motion = { base: undefined, applied: {}, step: undefined, last: -Infinity };
    navMotion.set(el, motion);
  }
  const since = now - motion.last;
  motion.last = now;
  if (typeof step !== 'object' || step === null) return;

  const applied = motion.applied;
  const current = el.transition;
  if (current !== applied) {
    // Set from outside, at the first step or by the app since: the new base.
    for (const key in applied) applied[key] = undefined;
    const base =
      typeof current === 'object' && current !== null
        ? (current as Transition)
        : undefined;
    if (base !== undefined) for (const key in base) applied[key] = base[key];
    motion.base = base;
    motion.step = undefined;
  }
  const base = motion.base;
  const previous = motion.step;
  if (previous !== undefined && previous !== step) {
    for (const key in previous)
      applied[key] = base === undefined ? undefined : base[key];
  }
  motion.step = step as Transition;

  const elapsed = since > 0 ? since : 0;
  for (const key in step) {
    const setting =
      base !== undefined && key in base ? base[key] : (step as Transition)[key];
    // `true` animates with the node's settings.
    const settings =
      setting === true
        ? el.animationSettings
        : (setting as lng.AnimationSettings | undefined | false);
    // A spring already tracks: retargeted, it goes on at the speed it has.
    const configured = settings ? settings.duration : undefined;
    if (
      repeat &&
      settings &&
      settings.spring === undefined &&
      configured !== undefined
    ) {
      const leg = elapsed * TRACKING.lead;
      applied[key] = trackingLeg(
        Math.round(leg < configured ? leg : configured),
        settings.role,
      );
    } else {
      applied[key] = setting;
    }
  }
  el.transition = applied as lng.ElementNode['transition'];
}

/**
 * One arrow step. Focus is on the list itself, in none of its items, where the
 * focused one left it on a pointer-first host: forward is then the item that
 * took its place, not the one after.
 */
function step(el: lngp.NavigableElement, delta: 1 | -1): boolean {
  if (delta === 1 && s.untrack(lng.activeElement) === el) {
    const index = findFirstFocusableChildIdx(el, el.selected);
    if (index !== -1) return selectChild(el, index);
  }
  return moveSelection(el, delta);
}

export function handleNavigation(
  direction: 'up' | 'right' | 'down' | 'left',
): lng.KeyHandler {
  return function (e) {
    const el = this as lngp.NavigableElement;
    applyNavigationTransition(
      el,
      direction === 'up'
        ? el.transitionUp
        : direction === 'down'
          ? el.transitionDown
          : direction === 'left'
            ? el.transitionLeft
            : el.transitionRight,
      e !== undefined && e.repeat === true,
    );

    return step(el, direction === 'up' || direction === 'left' ? -1 : 1);
  };
}

/**
 * Which arrow a press is: the key map name the handler was given (`Left`,
 * `Right`, `Up`, `Down`), else the browser's key name. A key the app mapped
 * to an arrow reaches handlers only as the former.
 */
function arrowOf(
  e: KeyboardEvent | undefined,
  mapped: string | undefined,
): 'Left' | 'Right' | 'Up' | 'Down' | undefined {
  const name =
    mapped === 'Left' ||
    mapped === 'Right' ||
    mapped === 'Up' ||
    mapped === 'Down'
      ? mapped
      : e?.key;
  switch (name) {
    case 'Left':
    case 'ArrowLeft':
      return 'Left';
    case 'Right':
    case 'ArrowRight':
      return 'Right';
    case 'Up':
    case 'ArrowUp':
      return 'Up';
    case 'Down':
    case 'ArrowDown':
      return 'Down';
  }
  return undefined;
}

/**
 * Handles navigation key events for navigable elements, \
 * such as {@link lngp.Row} and {@link lngp.Column}.
 *
 * Uses {@link moveSelection} to select the next or previous child based on the key pressed.
 *
 * @example
 * ```tsx
 * <view
 *   selected={0}
 *   onUp={navigableHandleNavigation}
 *   onDown={navigableHandleNavigation}
 *   onSelectedChanged={(idx, el, child, lastIdx) => {...}}
 * >
 * ```
 */
export const navigableHandleNavigation: lng.KeyHandler = function (
  e,
  _handlerElm,
  _focusedElm,
  mappedEvent,
) {
  const arrow = arrowOf(e, mappedEvent);
  return step(
    this as lngp.NavigableElement,
    arrow === 'Up' || arrow === 'Left' ? -1 : 1,
  );
};

const pageBand: ClipBand = {
  start: 0,
  end: 0,
  clipped: false,
  endClipped: false,
};

/**
 * How many items fit in what is drawn of the list, at least one: its clip
 * band (the stage cut by every clipping ancestor, in the list's units) and
 * its own box when it clips. With nothing clipping, the list's own length.
 */
function visibleItems(
  el: lngp.NavigableElement,
  slot: number,
  axis: 'x' | 'y',
): number {
  if (!(slot > 0)) return 1;
  const size = el[axis === 'x' ? 'width' : 'height'] || 0;
  const clipping = el.clipping;
  const band = clipBand(el, axis, undefined, pageBand);
  let visible = size;
  if (clipping || band.clipped) {
    const start = clipping && band.start < 0 ? 0 : band.start;
    const end = clipping && band.end > size ? size : band.end;
    visible = end > start ? end - start : 0;
  }
  return Math.max(1, Math.floor(visible / slot));
}

/** The size one item takes along the list's axis, including the gap. */
function itemSlot(
  el: lngp.NavigableElement,
  dimension: 'width' | 'height',
): number {
  const children = el.children;
  const selected =
    children[Math.max(0, Math.min(el.selected, children.length - 1))];
  const size =
    (selected as lng.ElementNode | undefined)?.[dimension] ||
    (children[0] as lng.ElementNode | undefined)?.[dimension] ||
    0;
  return (size || 0) + (el.gap || 0);
}

/** Wheel accumulations per list, kept out of the node. */
const wheelPending = new WeakMap<lngp.NavigableElement, number>();

/**
 * Scrolls a focus-driven list by whole items for a wheel delta. The framework
 * lists move by selecting a row (their scroll follows the selection), so a
 * wheel step is one row, as Up/Down would be; the accumulator keeps a
 * trackpad's small deltas from losing the fraction between events.
 */
export function wheelMoveSelection(
  el: lngp.NavigableElement,
  delta: number,
  axis: 'x' | 'y' = 'y',
): boolean {
  const slot = itemSlot(el, axis === 'x' ? 'width' : 'height');
  if (!(slot > 0)) return true;
  const pending = (wheelPending.get(el) ?? 0) + delta;
  const steps = Math.trunc(pending / slot);
  if (steps === 0) {
    wheelPending.set(el, pending);
    return true;
  }
  wheelPending.set(el, 0);
  // At either end the wheel belongs to whatever contains the list.
  return moveSteps(el, steps);
}

/**
 * Moves the selection `count` items, one at a time: a windowed list shifts
 * its window by one slot per selection change, so a multi-row jump is a run
 * of single moves rather than one large delta.
 */
function moveSteps(el: lngp.NavigableElement, count: number): boolean {
  const direction = count < 0 ? -1 : 1;
  const steps = Math.min(Math.abs(count), 50);
  let moved = false;
  for (let i = 0; i < steps; i++) {
    if (!moveSelection(el, direction)) break;
    moved = true;
  }
  return moved;
}

/**
 * The wheel handler a `Column` or `Row` installs: vertical lists take
 * `deltaY`, horizontal ones `deltaX`. A list with `scroll="none"` leaves the
 * wheel to its ancestors.
 */
export function wheelNavigation(axis: 'x' | 'y') {
  return function (
    this: lng.ElementNode,
    event: { deltaX: number; deltaY: number },
  ): boolean {
    const el = this as lngp.NavigableElement;
    if (el.scroll === 'none') return false;
    const delta = axis === 'x' ? event.deltaX : event.deltaY;
    if (!delta) return false;
    return wheelMoveSelection(el, delta, axis);
  };
}

/**
 * PageUp/PageDown move by the number of rows the list shows, not one row:
 * the keyboard's counterpart of a page scroll (Apple HIG, Scroll views).
 */
export function pageNavigation(axis: 'x' | 'y') {
  const dimension = axis === 'x' ? 'width' : 'height';
  return function (this: lng.ElementNode, e: KeyboardEvent): boolean {
    if (e.key !== 'PageUp' && e.key !== 'PageDown') return false;
    const el = this as lngp.NavigableElement;
    const page = visibleItems(el, itemSlot(el, dimension), axis);
    return moveSteps(el, e.key === 'PageDown' ? page : -page);
  };
}

/**
 * Moves the selection within a {@link lngp.NavigableElement}.
 */
export function moveSelection(
  el: lngp.NavigableElement,
  delta: number,
): boolean {
  let selected = findFirstFocusableChildIdx(el, el.selected + delta, delta);

  if (selected === -1) {
    if (
      !idxInArray(el.selected, el.children) ||
      skipsFocus(el.children[el.selected]!) ||
      lng.isFocused(el.children[el.selected]!)
    ) {
      return false;
    }
    selected = el.selected;
  }

  const active = el.children[selected]!;

  if (el.plinko) {
    // Set the next item to have the same selected index
    // so we move up / down directly
    const lastSelectedChild = el.children[el.selected];
    lng.assertTruthy(lastSelectedChild instanceof lng.ElementNode);

    const num = lastSelectedChild.selected || 0;
    active.selected =
      num < active.children.length ? num : active.children.length - 1;
  }

  return selectChild(el, selected);
}

function squaredDistanceBetweenRectCenters(a: lng.Rect, b: lng.Rect): number {
  const dx = a.x + a.width / 2 - (b.x + b.width / 2);
  const dy = a.y + a.height / 2 - (b.y + b.height / 2);
  return dx * dx + dy * dy;
}

function findClosestFocusableChildIdx(
  el: lng.ElementNode,
  prevEl: lng.ElementNode,
): number {
  // select child closest to the previous active element
  const prevRect = lng.getElementScreenRect(prevEl);
  const elRect = lng.getElementScreenRect(el);
  const childRect: lng.Rect = { x: 0, y: 0, width: 0, height: 0 };

  let closestIdx = -1;
  let closestDist = Infinity;

  const children = el.children;
  for (let idx = 0; idx < children.length; idx++) {
    const child = children[idx]!;
    if (!skipsFocus(child)) {
      lng.getElementScreenRect(child, el, childRect);
      childRect.x += elRect.x;
      childRect.y += elRect.y;
      const distance = squaredDistanceBetweenRectCenters(prevRect, childRect);
      if (distance < closestDist) {
        closestDist = distance;
        closestIdx = idx;
      }
    }
  }

  return closestIdx;
}

/**
 * Forwards focus to the closest or first focusable child of a {@link lngp.NavigableElement} and
 * selects it.
 *
 * To determine the closest child, it uses the distance between the center of the previous focused element
 * and the center of each child element.
 *
 * @example
 * ```tsx
 * <view
 *   selected={0}
 *   forwardFocus={spatialForwardFocus}
 *   onSelectedChanged={(idx, el, child, lastIdx) => {...}}
 * >
 * ```
 */
export const spatialForwardFocus: lng.ForwardFocusHandler = function () {
  const prevEl = s.untrack(lng.activeElement);
  if (prevEl) {
    const idx = findClosestFocusableChildIdx(this, prevEl);
    const selected = selectChild(this as lngp.NavigableElement, idx);
    if (selected) return true;
  }
  const idx = findFirstFocusableChildIdx(this as lngp.NavigableElement);
  return selectChild(this as lngp.NavigableElement, idx);
};

/**
 * Handles spatial navigation within a {@link lngp.NavigableElement} by moving focus
 * based on the arrow keys pressed.
 *
 * This function allows for navigation in a grid-like manner for flex-wrap containers, \
 * where pressing the arrow keys will either:
 * - move focus to the next/prev child in the same row/column
 * - or find the closest child in the next/prev row/column.
 *
 * @example
 * ```tsx
 * <view
 *   selected={0}
 *   display="flex"
 *   flexWrap="wrap"
 *   onUp={spatialHandleNavigation}
 *   onDown={spatialHandleNavigation}
 *   onSelectedChanged={(idx, el, child, lastIdx) => {...}}
 * >
 * ```
 */
export const spatialHandleNavigation: lng.KeyHandler = function (
  e,
  _handlerElm,
  _focusedElm,
  mappedEvent,
) {
  let selected = this.selected;

  if (typeof selected !== 'number' || !idxInArray(selected, this.children)) {
    selected = findFirstFocusableChildIdx(this as lngp.NavigableElement);
    return selectChild(this as lngp.NavigableElement, selected);
  }

  const prevChild = this.children[selected]!;

  const move = { x: 0, y: 0 };
  switch (arrowOf(e, mappedEvent)) {
    case 'Left':
      move.x = -1;
      break;
    case 'Right':
      move.x = 1;
      break;
    case 'Up':
      move.y = -1;
      break;
    case 'Down':
      move.y = 1;
      break;
    default:
      return false;
  }

  const flexDir = this.flexDirection === 'column' ? 'y' : 'x';
  const crossDir = flexDir === 'x' ? 'y' : 'x';
  const flexDelta = move[flexDir];
  const crossDelta = move[crossDir];

  // Select next/prev child in the current column/row
  if (flexDelta !== 0) {
    for (
      let i = selected + flexDelta;
      idxInArray(i, this.children);
      i += flexDelta
    ) {
      const child = this.children[i]!;
      if (skipsFocus(child)) continue;

      // Different column/row
      if (child[crossDir] !== prevChild[crossDir]) break;

      return selectChild(this as lngp.NavigableElement, i);
    }
  }
  // Find child in next/prev column/row
  else {
    let closestIdx = -1;
    let closestDist = Infinity;

    for (
      let i = selected + crossDelta;
      idxInArray(i, this.children);
      i += crossDelta
    ) {
      const child = this.children[i]!;
      if (skipsFocus(child)) continue;

      // Same column/row, skip
      if (child[crossDir] === prevChild[crossDir]) continue;

      // Different column/row, check distance
      const distance = Math.abs(child[flexDir] - prevChild[flexDir]);
      if (distance >= closestDist) break; // getting further away

      closestDist = distance;
      closestIdx = i;
    }

    // No child in an adjacent column/row - keep the current selection so the
    // next key press resumes from here instead of resetting to the first child.
    if (closestIdx === -1) return false;

    return selectChild(this as lngp.NavigableElement, closestIdx);
  }

  return false;
};
