/**
 * Focus reveal: where a scroller's content rests so a focused item is drawn.
 *
 * The policies are pure functions of numbers in offset space, on the scroll
 * axis and in the content's units: the content rests at offset 0 and is drawn
 * moved back by `s` at offset `s`, so at offset `s` the part
 * `[bandStart + s, bandEnd + s]` of the content is drawn.
 *
 * Two measurements feed them, both taken when a key moves focus and never
 * kept: the clip band (what of the scene is drawn: the stage cut by every
 * clipping ancestor, in the scroller's units, scale included) and an item's
 * declared focus bleed (how far its `$focus` scale draws it past its box).
 * Nothing here schedules anything or touches a backend node.
 */
import { Config } from '../core/config.js';
import type { ElementNode } from '../core/elementNode.js';
import type { ElementText, Styles } from '../core/intrinsicTypes.js';

/**
 * How a scroller follows focus. The TV stepping modes (`auto`, `edge`,
 * `always`, `center`, `bounded`) are Row and Column's `scroll` prop;
 * `nearest` moves only as far as needed (UIScrollView `scrollRectToVisible`,
 * CSS `scrollIntoView({ block: 'nearest' })`, the tvOS focus reveal).
 */
export type ScrollPolicy =
  | 'auto'
  | 'edge'
  | 'always'
  | 'center'
  | 'bounded'
  | 'nearest'
  | 'none';

/** One reveal, in offset space (see the module comment). */
export interface RevealRequest {
  policy: ScrollPolicy;
  /** The logical offset now: where a running motion ends, not where it is drawn. */
  current: number;
  /** The furthest offset at rest; the least is 0. */
  max: number;
  /** The drawn band at offset 0. */
  bandStart: number;
  bandEnd: number;
  /** The item's laid-out box. */
  itemStart: number;
  itemEnd: number;
  /** How far its declared focus scale draws it past each end of the box. */
  bleedStart?: number;
  bleedEnd?: number;
  /** The next item in the travel direction; unset at the end of the list. */
  neighbourStart?: number;
  neighbourEnd?: number;
  /** Towards the end of the list. The first placement counts as forward. */
  forward: boolean;
  index: number;
  /** The index selected before; unset at the first placement. */
  previous?: number;
  count: number;
  gap: number;
  /** `auto`: the index from which a forward step scrolls. */
  scrollIndex?: number;
  /**
   * `auto`, landing at once (a screen-history restore) where steps from the
   * start would have left the content: the start of the item from which a
   * step scrolls (the first, or the one before `scrollIndex`). Unset for a
   * step.
   */
  landFrom?: number;
  /** `bounded`: the last `upCount` items do not move the content (default 6). */
  upCount?: number;
  /** `auto`/`edge`: the last item steps like the others, not to the end. */
  stopLast?: boolean;
  /** The item asks to be centred whatever the policy. */
  centerScroll?: boolean;
  /** `nearest`: room kept between the item and the band's edge. */
  margin?: number;
}

/**
 * The offset `req` reveals the item at. Ported from `withScrolling`'s modes
 * with the stage replaced by the band; Row and Column's goldens
 * (`tests/contract-row-column.test.tsx`) are its oracle, clamp quirks
 * included.
 */
export function revealOffset(req: RevealRequest): number {
  const policy = req.policy;
  const current = req.current;
  if (policy === 'none') return current;
  const max = req.max;
  const b0 = req.bandStart;
  const b1 = req.bandEnd;
  const i0 = req.itemStart;
  const i1 = req.itemEnd;
  const e0 = i0 - (req.bleedStart ?? 0);
  const e1 = i1 + (req.bleedEnd ?? 0);
  const margin = req.margin ?? 0;
  if (policy === 'nearest')
    return nearest(current, e0, e1, b0, b1, margin, max);

  const forward = req.forward;
  const centerScroll = req.centerScroll === true;
  const atEnd = req.neighbourStart === undefined;
  const stopLast = req.stopLast === true && atEnd && forward;
  const step = i1 - i0 + req.gap;
  // The item's centre on the band's centre.
  const centred = (e0 + e1 - b0 - b1) / 2;
  let s = current;
  if (centerScroll) {
    s = centred;
  } else if (policy === 'always') {
    s = i0;
  } else if (policy === 'bounded') {
    // upCount 6: the default of the primitives' withScrolling this ports
    // (vynxc/solid 9ab7982, PROVENANCE.md); Row and Column's goldens pin it.
    const zone = Math.max(0, req.count - (req.upCount || 6));
    const index = req.index;
    const previous = req.previous;
    // Before the zone the item pins to the start; in it the content stays,
    // except on the zone's first item when it is entered or left backwards.
    if (
      index < zone ||
      (index === zone &&
        (forward ? previous !== undefined && previous < zone : true))
    )
      s = i0;
  } else if (policy === 'center') {
    s = centred < 0 ? 0 : centred > max ? max : centred;
  } else if (atEnd) {
    s = stopLast ? current + step : forward ? max : 0;
  } else if (policy === 'auto') {
    const scrollIndex = req.scrollIndex;
    if (req.landFrom !== undefined) {
      // Each step from there scrolled by one item: the selected item sits
      // where that item started.
      s = Math.max(0, i0 - req.landFrom);
    } else if (scrollIndex !== undefined && scrollIndex > 0) {
      if (forward && req.index >= scrollIndex) s = current + step;
      else if (!forward && req.index < req.count - scrollIndex)
        s = current - step;
    } else {
      s = forward ? current + step : current - step;
    }
  } else if (
    !(req.neighbourStart! < b1 + current && req.neighbourEnd! > b0 + current)
  ) {
    // `edge`: the next item no longer intersects what is drawn.
    s = forward ? current + step : i0;
  }

  // Forward moves stop at the end, backward ones at the start. `always` and
  // `bounded` pin past the end, and so does a `stopLast` step.
  s =
    forward && policy !== 'always' && policy !== 'bounded' && !stopLast
      ? Math.min(s, max)
      : Math.max(s, 0);

  // The stepping modes assume uniform items; the item is then shown whole.
  if ((policy === 'auto' || policy === 'edge') && !centerScroll)
    s = nearest(s, e0, e1, b0, b1, margin, max);
  return s;
}

/**
 * The offset nearest `s` that draws `[e0, e1]` inside the band, with
 * `margin`; its start when it is larger than the band. Kept in `[0, max]`,
 * widened only as far as the item's own extent needs (a focused poster's
 * scaled edge at either end of the list).
 */
function nearest(
  s: number,
  e0: number,
  e1: number,
  b0: number,
  b1: number,
  margin: number,
  max: number,
): number {
  // The largest offset that draws the start, the least that draws the end.
  const startShown = e0 - margin - b0;
  const endShown = e1 + margin - b1;
  const next =
    s > startShown || endShown > startShown
      ? startShown
      : s < endShown
        ? endShown
        : s;
  const least = Math.min(0, e0 - b0);
  const most = Math.max(max, e1 - b1);
  return next < least ? least : next > most ? most : next;
}

/** What of the scene is drawn on one axis, in a node's own units. */
export interface ClipBand {
  start: number;
  end: number;
  /** An ancestor clips (the band is not just the stage). */
  clipped: boolean;
  /** The band's end is a clipping ancestor's, not the stage's. */
  endClipped: boolean;
}

type Axis = 'x' | 'y';

function scaleOf(node: ElementNode, axis: Axis): number {
  const scale = axis === 'x' ? node.scaleX : node.scaleY;
  return scale ?? node.scale ?? 1;
}

/**
 * Where `node`'s local `0` lies in its parent's units on `axis`, given its
 * position `at`, scale `scale` and size `size`: the position less the mount,
 * then the scale about the pivot.
 */
function originOf(
  node: ElementNode,
  axis: Axis,
  at: number,
  scale: number,
  size: number,
): number {
  const mount = (axis === 'x' ? node.mountX : node.mountY) ?? node.mount ?? 0;
  let origin = at - size * mount;
  if (scale !== 1) {
    const pivot =
      (axis === 'x' ? node.pivotX : node.pivotY) ?? node.pivot ?? 0.5;
    origin += size * pivot * (1 - scale);
  }
  return origin;
}

/**
 * The clip band of `node` on `axis`: the stage cut by the box of every
 * clipping ancestor (not `node`'s own), in `node`'s own units with `node` at
 * `at` on that axis (where it is, by default).
 *
 * Composed from the contract's props (position, mount, scale about the
 * pivot) at call time, not from a backend's last composed frame, which is
 * empty before a new subtree's first frame. Rotation is not followed. An
 * array `clipping` counts as the box: the contract reads it as `[x, y, w, h]`
 * inside the box (Roku), WebGL and Canvas as margins around it.
 */
export function clipBand(
  node: ElementNode,
  axis: Axis,
  at?: number,
  out: ClipBand = { start: 0, end: 0, clipped: false, endClipped: false },
): ClipBand {
  const dimension = axis === 'x' ? 'width' : 'height';
  let start = -Infinity;
  let end = Infinity;
  let clipped = false;
  let endClipped = false;
  // `o + k * u` maps a point `u` in the parent's units to the units of the
  // ancestor being visited.
  let o = 0;
  let k = 1;
  for (
    let m: ElementNode | undefined = node.parent;
    m !== undefined;
    m = m.parent
  ) {
    const size = m[dimension] || 0;
    const stage = m.parent === undefined;
    if (stage || m.clipping) {
      if (k === 0) {
        // A scale of 0 on the way: nothing is drawn.
        start = end = 0;
        break;
      }
      let lo = -o / k;
      let hi = (size - o) / k;
      if (lo > hi) {
        const t = lo;
        lo = hi;
        hi = t;
      }
      if (lo > start) start = lo;
      // The stage is visited last; a clip that ends with it keeps the flag.
      if (hi < end) {
        end = hi;
        endClipped = !stage;
      }
      if (!stage) clipped = true;
    }
    const scale = scaleOf(m, axis);
    o = originOf(m, axis, m[axis] || 0, scale, size) + scale * o;
    k *= scale;
  }
  if (node.parent === undefined) start = end = 0;
  // Into the node's own units.
  const scale = scaleOf(node, axis);
  const origin = originOf(
    node,
    axis,
    at ?? (node[axis] || 0),
    scale,
    node[dimension] || 0,
  );
  if (scale === 0) {
    start = end = 0;
  } else {
    start = (start - origin) / scale;
    end = (end - origin) / scale;
    if (start > end) {
      const t = start;
      start = end;
      end = t;
    }
  }
  out.start = start;
  out.end = end;
  out.clipped = clipped;
  out.endClipped = endClipped;
  return out;
}

/** How far an item is drawn past each end of its box. */
export interface FocusBleed {
  start: number;
  end: number;
}

/**
 * How far `item` draws past its box on `axis` at its declared focus scale
 * (`$focus.scale`, else its own `scale`), about its pivot. The declaration,
 * not the live scale: when focus moves the scale may still be on its way.
 */
export function focusBleed(
  item: ElementNode | ElementText,
  axis: Axis,
  out: FocusBleed = { start: 0, end: 0 },
): FocusBleed {
  const focus = item[Config.focusStateKey] as Styles | undefined;
  const scale = focus?.scale ?? item.scale ?? 1;
  if (scale === 1) {
    out.start = out.end = 0;
    return out;
  }
  const size = (axis === 'x' ? item.width : item.height) || 0;
  // `size * scale - size`, not `size * (scale - 1)`: 1.2 - 1 is not 0.2 in
  // binary, and the position written would be 29.999999999999993, not 30.
  const grow = size * scale - size;
  // Every backend's default pivot is the centre (WebGL, DOM and Roku nodes).
  const pivot = (axis === 'x' ? item.pivotX : item.pivotY) ?? item.pivot ?? 0.5;
  out.start = grow * pivot;
  out.end = grow * (1 - pivot);
  return out;
}
