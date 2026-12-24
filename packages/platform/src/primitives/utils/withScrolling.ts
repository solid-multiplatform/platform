import type { ElementNode, ElementText } from '../../core/index.js';
import { followingFocus } from '../../core/focusManager.js';
import {
  clipBand,
  focusBleed,
  revealOffset,
  type ClipBand,
  type FocusBleed,
  type RevealRequest,
  type ScrollPolicy,
} from '../../sdk/reveal.js';

export type Scroller = (
  selected: number | ElementNode,
  component?: ElementNode,
  selectedElement?: ElementNode | ElementText,
  lastSelected?: number,
) => void;

// Adds properties expected by withScrolling
export interface ScrollableElement extends ElementNode {
  scrollIndex?: number;
  scroll?: 'always' | 'none' | 'edge' | 'auto' | 'center' | 'bounded' | 'touch';
  selected: number;
  offset?: number;
  endOffset?: number;
  upCount?: number;
  onScrolled?: (
    elm: ScrollableElement,
    offset: number,
    isInitial: boolean,
  ) => void;
  _targetPosition?: number;
  _initialPosition?: number;
  scrollStopLast?: boolean;
}

// One request, band and bleed for every reveal: reveals run one at a time,
// on key events, and keep nothing between them.
const request: RevealRequest = {
  policy: 'auto',
  current: 0,
  max: 0,
  bandStart: 0,
  bandEnd: 0,
  itemStart: 0,
  itemEnd: 0,
  forward: true,
  index: 0,
  count: 0,
  gap: 0,
};
const band: ClipBand = { start: 0, end: 0, clipped: false, endClipped: false };
const bleed: FocusBleed = { start: 0, end: 0 };

/**
 * Moves `component` on its own axis so `selectedEl` is revealed by `policy`.
 *
 * The container moves itself: at offset `s` it sits at `base - s` (scaled by
 * its own scale), where `base` is where it rests, the app's `offset` or the
 * position it had when it first scrolled. Everything else is measured now:
 * the clip band at `base`, the item and its declared focus bleed, and the
 * range, which ends with the content's end at the band's end, less
 * `endOffset` (default 2 * gap when the stage ends the band, as a TV rail
 * bleeds to the screen's edge; 0 when a clip does).
 */
function reveal(
  component: ScrollableElement,
  isRow: boolean,
  policy: ScrollPolicy,
  selectedEl: ElementNode | ElementText,
  index: number,
  previous: number | undefined,
  forward: boolean,
  landFrom?: number,
): void {
  // Each input is read once into a local: on renderer v2 every node prop
  // read goes through an accessor.
  const axis = isRow ? 'x' : 'y';
  const dimension = isRow ? 'width' : 'height';
  if (component.parent === undefined) return;
  const scale =
    (isRow ? component.scaleX : component.scaleY) ?? component.scale ?? 1;
  if (scale === 0) return;
  const position = component[axis];
  const base = component.offset ?? component._initialPosition ?? position;
  // Where the container is going. A step starts from the target of its
  // running transition, unless something else (a window shift) has moved it
  // further in the travel direction; `nearest` from where it is.
  const target = component._targetPosition ?? position;
  const from =
    policy === 'nearest'
      ? position
      : forward
        ? Math.min(target, position)
        : Math.max(target, position);
  const children = component.children;
  const gap = component.gap || 0;
  clipBand(component, axis, base, band);
  const extent = component[dimension] || 0;
  // 2 * gap at the stage's edge is the primitives' withScrolling default
  // (vynxc/solid 9ab7982, PROVENANCE.md); 0 at a clip is what it derived
  // for a directly clipping parent. Row and Column's goldens pin both.
  const endInset = component.endOffset ?? (band.endClipped ? 0 : 2 * gap);
  const itemStart = selectedEl[axis] || 0;
  focusBleed(selectedEl, axis, bleed);
  const neighbour = children[forward ? index + 1 : index - 1];

  request.policy = policy;
  request.current = (base - from) / scale;
  request.max = Math.max(0, extent + endInset - band.end);
  request.bandStart = band.start;
  request.bandEnd = band.end;
  request.itemStart = itemStart;
  request.itemEnd = itemStart + (selectedEl[dimension] || 0);
  request.bleedStart = bleed.start;
  request.bleedEnd = bleed.end;
  if (neighbour === undefined) {
    request.neighbourStart = request.neighbourEnd = undefined;
  } else {
    const at = neighbour[axis] || 0;
    request.neighbourStart = at;
    request.neighbourEnd = at + (neighbour[dimension] || 0);
  }
  request.forward = forward;
  request.index = index;
  request.previous = previous;
  request.count = children.length;
  request.gap = gap;
  request.scrollIndex = component.scrollIndex;
  request.landFrom = landFrom;
  request.upCount = component.upCount;
  request.stopLast = component.scrollStopLast;
  request.centerScroll = selectedEl.centerScroll === true;
  const offset = revealOffset(request);
  const next = base - scale * offset;

  // One write, through the container's transition (Roku runs it natively).
  if (position === next) return;
  const onScrolled = component.onScrolled;
  if (onScrolled) {
    // At its start: a first item's focus bleed may hold the content just
    // before it (offset < 0), which is still the start.
    onScrolled.call(component, component, next, offset <= 0);
  }
  component[axis] = next;
  // Store the new position to keep track during animations
  component._targetPosition = next;
}

/**
 * Scrolls `component` so the selected child is fully inside the clip band.
 * This is the tvOS rule: content scrolls to keep the focused item visible.
 * `scroll: "none"` still opts out. Used by `scrollToIndex` and when focus
 * re-enters a container on an already selected item.
 */
export function ensureSelectionVisible(
  component: ScrollableElement,
  isRow: boolean,
  selectedElement?: ElementNode | ElementText,
): void {
  const children = component.children;
  if (component.scroll === 'none' || children.length === 0) return;
  const selected = component.selected || 0;
  const selectedEl = selectedElement ?? children[selected];
  if (selectedEl === undefined) return;
  reveal(component, isRow, 'nearest', selectedEl, selected, selected, true);
}

/**
 * A jump (`scrollToIndex`): the list scrolls, so where it rests is taken
 * first, as a step takes it. Otherwise a jump before any key became the
 * rest, and `always`, `center` and `bounded` could not return to the start.
 * Focus landing on the selected item does not take it: that can run when a
 * list mounts, before its parent's layout has placed it.
 */
function jump(
  component: ScrollableElement,
  isRow: boolean,
  selectedElement?: ElementNode | ElementText,
): void {
  if (component._initialPosition === undefined)
    component._initialPosition = component[isRow ? 'x' : 'y'];
  ensureSelectionVisible(component, isRow, selectedElement);
}

export const scrollRowIntoView = /* @__PURE__ */ (
  component: ElementNode,
  selectedElement?: ElementNode | ElementText,
): void => jump(component as ScrollableElement, true, selectedElement);
export const scrollColumnIntoView = /* @__PURE__ */ (
  component: ElementNode,
  selectedElement?: ElementNode | ElementText,
): void => jump(component as ScrollableElement, false, selectedElement);
/*
  Auto Scrolling starts scrolling right away until the last item is shown. Keeping a full view of the list.
  Edge starts scrolling when it reaches the edge of the viewport.
  Always scroll moves the list every time
*/

/**
 * Checks if the selected index is in the non-scrollable zone (last upCount items).
 */
export function checkIsInNonScrollableZone(
  componentRef: ScrollableElement,
): boolean {
  const totalItems = componentRef.children.length;
  const upCount = componentRef.upCount || 6;
  const selected = componentRef.selected || 0;
  const nonScrollableZoneStart = Math.max(0, totalItems - upCount);
  return selected >= nonScrollableZoneStart;
}

/** @deprecated Use {@link scrollRow} or {@link scrollColumn} */
export function withScrolling(isRow: boolean): Scroller {
  const axis = isRow ? 'x' : 'y';

  return (selected, component, selectedElement, lastSelected) => {
    let componentRef = component as ScrollableElement;
    if (typeof selected !== 'number') {
      componentRef = selected as ScrollableElement;
      selected = componentRef.selected || 0;
    }
    if (!componentRef) return;
    // A host without a pointer ignores `touch`: focus scrolling behaves as
    // the default `auto`.
    const scrollProp =
      componentRef.scroll === 'touch' ? 'auto' : componentRef.scroll;
    const children = componentRef.children;
    if (scrollProp === 'none' || !children.length) return;
    // Focus can land on an already selected item: a later key after a
    // programmatic `selected`, or focus re-entering the container. The scroll
    // modes would step again, so only the visibility guarantee runs here. So
    // does focus a pointer, Tab or setFocus moved (followingFocus 'reveal'):
    // the list must not move under a pointer that is over the item.
    const follow = followingFocus();
    if (selected === lastSelected || follow === 'reveal') {
      ensureSelectionVisible(
        componentRef,
        isRow,
        selectedElement || children[selected],
      );
      return;
    }

    // Where the container rests: the position it had when it first scrolled.
    if (componentRef._initialPosition === undefined)
      componentRef._initialPosition = componentRef[axis];
    const selectedEl = selectedElement || children[selected];
    if (!selectedEl) return;

    // The first placement aligns the selected item (or centres it with a
    // scrollIndex); later moves default to `auto`.
    const policy =
      scrollProp ||
      (lastSelected === undefined
        ? componentRef.scrollIndex
          ? 'center'
          : 'always'
        : 'auto');
    // A restore (followingFocus 'land') lands `auto` where a walk with the
    // arrows from the first child would have left it.
    let landFrom: number | undefined;
    if (follow === 'land' && policy === 'auto') {
      const scrollIndex = componentRef.scrollIndex;
      const from =
        children[scrollIndex && scrollIndex > 0 ? scrollIndex - 1 : 0];
      landFrom = (from?.[axis] as number | undefined) ?? 0;
    }
    reveal(
      componentRef,
      isRow,
      policy,
      selectedEl,
      selected,
      lastSelected,
      // Forward, unless the selection moved back by one.
      lastSelected === undefined || lastSelected - 1 !== selected,
      landFrom,
    );
  };
}

export const scrollRow = /* @__PURE__ */ withScrolling(true);
export const scrollColumn = /* @__PURE__ */ withScrolling(false);
