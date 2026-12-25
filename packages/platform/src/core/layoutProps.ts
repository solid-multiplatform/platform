/**
 * Accessors of the layout inputs (design: layout track, table 2.1), applied
 * to ElementNode.prototype by elementNode.ts.
 *
 * A getter returns exactly what the app wrote, or undefined. A setter returns
 * early when the value is unchanged, stores the raw value and its decoded
 * form in the node's own `LayoutStyle`, then marks what the write lays out
 * again: the node (container props), its parent (item props) or both
 * (sizes). The engine's own writes (`inLayout`) mark nothing.
 *
 * Every prop has its own getter and setter literal, with named field
 * access. V8 gives the closures of one function literal a shared inline
 * cache, so a generic `this._lstyle[name]` getter is a megamorphic keyed
 * load, on the engine's hottest path.
 */
import type { ElementNode } from './elementNode.js';
import { inLayout, markNeedsLayout } from './layout.js';
import {
  A_AUTO,
  A_STRETCH,
  ALIGN,
  DEFAULT_STYLE,
  DIRS,
  JUSTIFY,
  LayoutStyle,
  LF_AUTOSIZE,
  LF_TEXT,
  lookup,
  num,
  sideOf,
  type Sides,
  WRAPS,
} from './layoutBox.js';

/** The node's own style record, copied from the shared default on first write. */
export function ownStyle(node: ElementNode): LayoutStyle {
  let style = node._lstyle;
  if (style === DEFAULT_STYLE) style = node._lstyle = new LayoutStyle();
  return style;
}

/** A container prop changed: lay the node out again. */
function markSelf(node: ElementNode): void {
  if (!inLayout) markNeedsLayout(node);
}

/** An item prop changed: lay the parent out again. */
function markParent(node: ElementNode): void {
  if (inLayout) return;
  const parent = node._parent;
  if (parent !== undefined) markNeedsLayout(parent);
}

/** A size changed: lay out the node and its parent again. */
export function markBoth(node: ElementNode): void {
  if (inLayout) return;
  markNeedsLayout(node);
  const parent = node._parent;
  if (parent !== undefined) markNeedsLayout(parent);
}

function decodePadding(s: LayoutStyle): void {
  const p = s.padding;
  s.padT = s.paddingTop ?? sideOf(p, 0);
  s.padR = s.paddingRight ?? sideOf(p, 1);
  s.padB = s.paddingBottom ?? sideOf(p, 2);
  s.padL = s.paddingLeft ?? sideOf(p, 3);
}

function decodeMargin(s: LayoutStyle): void {
  const m = s.margin;
  s.marT = s.marginTop ?? sideOf(m, 0);
  s.marR = s.marginRight ?? sideOf(m, 1);
  s.marB = s.marginBottom ?? sideOf(m, 2);
  s.marL = s.marginLeft ?? sideOf(m, 3);
}

function decodeCenter(s: LayoutStyle): void {
  const both = s.center === true;
  s.centerBits =
    (both || s.centerX === true ? 1 : 0) | (both || s.centerY === true ? 2 : 0);
}

type Str = string | undefined;
type Num = number | undefined;
type Bool = boolean | undefined;

/** Flex and box-model props: raw and decoded values in `_lstyle`. */
export const STYLE_ACCESSORS: PropertyDescriptorMap = {
  // Container props: the node lays its children out again.
  flexDirection: {
    get(this: ElementNode) {
      return this._lstyle.flexDirection;
    },
    set(this: ElementNode, v: Str) {
      if (this._lstyle.flexDirection === v) return;
      const s = ownStyle(this);
      s.flexDirection = v;
      s.dir = lookup(DIRS, v, 0);
      markSelf(this);
    },
  },
  flexWrap: {
    get(this: ElementNode) {
      return this._lstyle.flexWrap;
    },
    set(this: ElementNode, v: Str) {
      if (this._lstyle.flexWrap === v) return;
      const s = ownStyle(this);
      s.flexWrap = v;
      s.wrap = lookup(WRAPS, v, 0);
      markSelf(this);
    },
  },
  justifyContent: {
    get(this: ElementNode) {
      return this._lstyle.justifyContent;
    },
    set(this: ElementNode, v: Str) {
      if (this._lstyle.justifyContent === v) return;
      const s = ownStyle(this);
      s.justifyContent = v;
      s.justify = lookup(JUSTIFY, v, 0);
      markSelf(this);
    },
  },
  alignItems: {
    get(this: ElementNode) {
      return this._lstyle.alignItems;
    },
    set(this: ElementNode, v: Str) {
      if (this._lstyle.alignItems === v) return;
      const s = ownStyle(this);
      s.alignItems = v;
      s.items = lookup(ALIGN, v, A_STRETCH);
      markSelf(this);
    },
  },
  direction: {
    get(this: ElementNode) {
      return this._lstyle.direction;
    },
    set(this: ElementNode, v: Str) {
      if (this._lstyle.direction === v) return;
      const s = ownStyle(this);
      s.direction = v;
      s.rtl = v === 'rtl';
      markSelf(this);
    },
  },
  flexBoundary: {
    get(this: ElementNode) {
      return this._lstyle.flexBoundary;
    },
    set(this: ElementNode, v: Str) {
      if (this._lstyle.flexBoundary === v) return;
      const s = ownStyle(this);
      s.flexBoundary = v;
      s.boundary = v === 'fixed' ? 2 : v === 'contain' ? 1 : 0;
      markSelf(this);
    },
  },
  flexCrossBoundary: {
    get(this: ElementNode) {
      return this._lstyle.flexCrossBoundary;
    },
    set(this: ElementNode, v: Str) {
      if (this._lstyle.flexCrossBoundary === v) return;
      const s = ownStyle(this);
      s.flexCrossBoundary = v;
      s.crossFixed = v === 'fixed';
      markSelf(this);
    },
  },
  gap: {
    get(this: ElementNode) {
      return this._lstyle.gap;
    },
    set(this: ElementNode, v: Num) {
      if (this._lstyle.gap === v) return;
      const s = ownStyle(this);
      s.gap = v;
      s.gapV = num(v);
      markSelf(this);
    },
  },
  rowGap: {
    get(this: ElementNode) {
      return this._lstyle.rowGap;
    },
    set(this: ElementNode, v: Num) {
      if (this._lstyle.rowGap === v) return;
      const s = ownStyle(this);
      s.rowGap = v;
      s.rowGapV = num(v);
      markSelf(this);
    },
  },
  columnGap: {
    get(this: ElementNode) {
      return this._lstyle.columnGap;
    },
    set(this: ElementNode, v: Num) {
      if (this._lstyle.columnGap === v) return;
      const s = ownStyle(this);
      s.columnGap = v;
      s.columnGapV = num(v);
      markSelf(this);
    },
  },
  padding: {
    get(this: ElementNode) {
      return this._lstyle.padding;
    },
    set(this: ElementNode, v: Sides) {
      if (this._lstyle.padding === v) return;
      const s = ownStyle(this);
      s.padding = v;
      decodePadding(s);
      markSelf(this);
    },
  },
  paddingTop: {
    get(this: ElementNode) {
      return this._lstyle.paddingTop;
    },
    set(this: ElementNode, v: Num) {
      if (this._lstyle.paddingTop === v) return;
      const s = ownStyle(this);
      s.paddingTop = v;
      decodePadding(s);
      markSelf(this);
    },
  },
  paddingRight: {
    get(this: ElementNode) {
      return this._lstyle.paddingRight;
    },
    set(this: ElementNode, v: Num) {
      if (this._lstyle.paddingRight === v) return;
      const s = ownStyle(this);
      s.paddingRight = v;
      decodePadding(s);
      markSelf(this);
    },
  },
  paddingBottom: {
    get(this: ElementNode) {
      return this._lstyle.paddingBottom;
    },
    set(this: ElementNode, v: Num) {
      if (this._lstyle.paddingBottom === v) return;
      const s = ownStyle(this);
      s.paddingBottom = v;
      decodePadding(s);
      markSelf(this);
    },
  },
  paddingLeft: {
    get(this: ElementNode) {
      return this._lstyle.paddingLeft;
    },
    set(this: ElementNode, v: Num) {
      if (this._lstyle.paddingLeft === v) return;
      const s = ownStyle(this);
      s.paddingLeft = v;
      decodePadding(s);
      markSelf(this);
    },
  },

  // Floors: the node's own size and its parent's layout.
  minWidth: {
    get(this: ElementNode) {
      return this._lstyle.minWidth;
    },
    set(this: ElementNode, v: Num) {
      if (this._lstyle.minWidth === v) return;
      const s = ownStyle(this);
      s.minWidth = v;
      s.minW = num(v);
      markBoth(this);
    },
  },
  minHeight: {
    get(this: ElementNode) {
      return this._lstyle.minHeight;
    },
    set(this: ElementNode, v: Num) {
      if (this._lstyle.minHeight === v) return;
      const s = ownStyle(this);
      s.minHeight = v;
      s.minH = num(v);
      markBoth(this);
    },
  },

  // Item props: the parent lays its children out again.
  margin: {
    get(this: ElementNode) {
      return this._lstyle.margin;
    },
    set(this: ElementNode, v: Sides) {
      if (this._lstyle.margin === v) return;
      const s = ownStyle(this);
      s.margin = v;
      decodeMargin(s);
      markParent(this);
    },
  },
  marginTop: {
    get(this: ElementNode) {
      return this._lstyle.marginTop;
    },
    set(this: ElementNode, v: Num) {
      if (this._lstyle.marginTop === v) return;
      const s = ownStyle(this);
      s.marginTop = v;
      decodeMargin(s);
      markParent(this);
    },
  },
  marginRight: {
    get(this: ElementNode) {
      return this._lstyle.marginRight;
    },
    set(this: ElementNode, v: Num) {
      if (this._lstyle.marginRight === v) return;
      const s = ownStyle(this);
      s.marginRight = v;
      decodeMargin(s);
      markParent(this);
    },
  },
  marginBottom: {
    get(this: ElementNode) {
      return this._lstyle.marginBottom;
    },
    set(this: ElementNode, v: Num) {
      if (this._lstyle.marginBottom === v) return;
      const s = ownStyle(this);
      s.marginBottom = v;
      decodeMargin(s);
      markParent(this);
    },
  },
  marginLeft: {
    get(this: ElementNode) {
      return this._lstyle.marginLeft;
    },
    set(this: ElementNode, v: Num) {
      if (this._lstyle.marginLeft === v) return;
      const s = ownStyle(this);
      s.marginLeft = v;
      decodeMargin(s);
      markParent(this);
    },
  },
  flexGrow: {
    get(this: ElementNode) {
      return this._lstyle.flexGrow;
    },
    set(this: ElementNode, v: Num) {
      if (this._lstyle.flexGrow === v) return;
      const s = ownStyle(this);
      s.flexGrow = v;
      s.grow = v !== undefined && v > 0 ? v : 0;
      markParent(this);
    },
  },
  flexShrink: {
    get(this: ElementNode) {
      return this._lstyle.flexShrink;
    },
    set(this: ElementNode, v: Num) {
      if (this._lstyle.flexShrink === v) return;
      const s = ownStyle(this);
      s.flexShrink = v;
      s.shrink = v === undefined ? 1 : v > 0 ? v : 0;
      markParent(this);
    },
  },
  flexBasis: {
    get(this: ElementNode) {
      return this._lstyle.flexBasis;
    },
    set(this: ElementNode, v: number | string | undefined) {
      if (this._lstyle.flexBasis === v) return;
      const s = ownStyle(this);
      s.flexBasis = v;
      s.basis = num(v);
      markParent(this);
    },
  },
  flexOrder: {
    get(this: ElementNode) {
      return this._lstyle.flexOrder;
    },
    set(this: ElementNode, v: Num) {
      if (this._lstyle.flexOrder === v) return;
      const s = ownStyle(this);
      s.flexOrder = v;
      s.order = num(v) || 0;
      markParent(this);
    },
  },
  flexItem: {
    get(this: ElementNode) {
      return this._lstyle.flexItem;
    },
    set(this: ElementNode, v: Bool) {
      if (this._lstyle.flexItem === v) return;
      const s = ownStyle(this);
      s.flexItem = v;
      s.isItem = v !== false;
      markParent(this);
    },
  },
  alignSelf: {
    get(this: ElementNode) {
      return this._lstyle.alignSelf;
    },
    set(this: ElementNode, v: Str) {
      if (this._lstyle.alignSelf === v) return;
      const s = ownStyle(this);
      s.alignSelf = v;
      s.self = lookup(ALIGN, v, A_AUTO);
      markParent(this);
    },
  },
  right: {
    get(this: ElementNode) {
      return this._lstyle.right;
    },
    set(this: ElementNode, v: Num) {
      if (this._lstyle.right === v) return;
      const s = ownStyle(this);
      s.right = v;
      s.rightV = num(v);
      markParent(this);
    },
  },
  bottom: {
    get(this: ElementNode) {
      return this._lstyle.bottom;
    },
    set(this: ElementNode, v: Num) {
      if (this._lstyle.bottom === v) return;
      const s = ownStyle(this);
      s.bottom = v;
      s.bottomV = num(v);
      markParent(this);
    },
  },
  center: {
    get(this: ElementNode) {
      return this._lstyle.center;
    },
    set(this: ElementNode, v: Bool) {
      if (this._lstyle.center === v) return;
      const s = ownStyle(this);
      s.center = v;
      decodeCenter(s);
      markParent(this);
    },
  },
  centerX: {
    get(this: ElementNode) {
      return this._lstyle.centerX;
    },
    set(this: ElementNode, v: Bool) {
      if (this._lstyle.centerX === v) return;
      const s = ownStyle(this);
      s.centerX = v;
      decodeCenter(s);
      markParent(this);
    },
  },
  centerY: {
    get(this: ElementNode) {
      return this._lstyle.centerY;
    },
    set(this: ElementNode, v: Bool) {
      if (this._lstyle.centerY === v) return;
      const s = ownStyle(this);
      s.centerY = v;
      decodeCenter(s);
      markParent(this);
    },
  },

  // A text's bounds and a view's size limits. The backend keeps the value (a
  // text wraps and cuts by it); `_lstyle` keeps it decoded.
  maxWidth: {
    get(this: ElementNode) {
      return (this.lng as { maxWidth?: number }).maxWidth;
    },
    set(this: ElementNode, v: Num) {
      const lng = this.lng as { maxWidth?: number };
      if (lng.maxWidth === v) return;
      lng.maxWidth = v;
      ownStyle(this).maxW = num(v);
      markBoth(this);
    },
  },
  maxHeight: {
    get(this: ElementNode) {
      return (this.lng as { maxHeight?: number }).maxHeight;
    },
    set(this: ElementNode, v: Num) {
      const lng = this.lng as { maxHeight?: number };
      if (lng.maxHeight === v) return;
      lng.maxHeight = v;
      ownStyle(this).maxH = num(v);
      markBoth(this);
    },
  },
};

type Live = { x: number; y: number; w: number; h: number };

/**
 * x, y, w and h. A write outside layout is the app's: it records the
 * authored value and the target, and marks what a size change lays out
 * again (x and y are not layout inputs yet). A write from the engine records
 * the target only. Either goes to the backend through
 * `_sendToLightningAnimatable`, which honours `transition`. Reads return the
 * target. A text reads the backend's measured size until the app sets one;
 * an autosized image always reads the backend, which sizes it to its
 * texture.
 */
export const GEOMETRY_ACCESSORS: PropertyDescriptorMap = {
  x: {
    get(this: ElementNode) {
      const target = this._lbox.x;
      return target === target ? target : (this.lng as Live).x;
    },
    set(this: ElementNode, v: number) {
      const box = this._lbox;
      const value = num(v);
      box.x = value;
      if (!inLayout) box.ax = value;
      this._sendToLightningAnimatable('x', v);
    },
  },
  y: {
    get(this: ElementNode) {
      const target = this._lbox.y;
      return target === target ? target : (this.lng as Live).y;
    },
    set(this: ElementNode, v: number) {
      const box = this._lbox;
      const value = num(v);
      box.y = value;
      if (!inLayout) box.ay = value;
      this._sendToLightningAnimatable('y', v);
    },
  },
  w: {
    get(this: ElementNode) {
      const box = this._lbox;
      const measured = box.flags & (LF_TEXT | LF_AUTOSIZE);
      if (
        measured !== 0 &&
        ((measured & LF_AUTOSIZE) !== 0 || box.aw !== box.aw)
      ) {
        return (this.lng as Live).w;
      }
      const target = box.w;
      return target === target ? target : (this.lng as Live).w;
    },
    set(this: ElementNode, v: number) {
      const box = this._lbox;
      const value = num(v);
      if (inLayout) {
        box.w = value;
        this._sendToLightningAnimatable('w', v);
        return;
      }
      const changed = value !== box.aw || value !== box.w;
      box.aw = value;
      box.w = value;
      this._sendToLightningAnimatable('w', v);
      if (changed) markBoth(this);
    },
  },
  h: {
    get(this: ElementNode) {
      const box = this._lbox;
      const measured = box.flags & (LF_TEXT | LF_AUTOSIZE);
      if (
        measured !== 0 &&
        ((measured & LF_AUTOSIZE) !== 0 || box.ah !== box.ah)
      ) {
        return (this.lng as Live).h;
      }
      const target = box.h;
      return target === target ? target : (this.lng as Live).h;
    },
    set(this: ElementNode, v: number) {
      const box = this._lbox;
      const value = num(v);
      if (inLayout) {
        box.h = value;
        this._sendToLightningAnimatable('h', v);
        return;
      }
      const changed = value !== box.ah || value !== box.h;
      box.ah = value;
      box.h = value;
      this._sendToLightningAnimatable('h', v);
      if (changed) markBoth(this);
    },
  },
  // An autosized image takes its size from its texture: its w/h getters
  // read the backend.
  autosize: {
    get(this: ElementNode) {
      return (this.lng as { autosize?: boolean }).autosize;
    },
    set(this: ElementNode, v: boolean | undefined) {
      (this.lng as { autosize?: boolean }).autosize = v;
      const box = this._lbox;
      box.flags = v ? box.flags | LF_AUTOSIZE : box.flags & ~LF_AUTOSIZE;
    },
  },
};
