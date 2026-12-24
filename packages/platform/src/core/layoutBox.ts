/**
 * The fixed-shape layout records every ElementNode carries (design: layout
 * track, section 1.1). `LayoutBox` holds the geometry the app authored and
 * the targets of x/y/w/h; `LayoutStyle` holds the flex and box-model inputs
 * as written and decoded. Every field is initialised in the class body, so
 * each record has one hidden class whatever props a node sets.
 */
import { isDev } from './env.js';

/** `LayoutBox.flags` bits. */
export const LF_TEXT = 1; // a <text> node: its w/h come from the backend until authored
export const LF_AUTOSIZE = 2; // an autosized image: the same rule as text
export const LF_LOADED = 4; // the batched `loaded` listener is registered

export class LayoutBox {
  flags: number;
  // Authored geometry: what the app wrote, NaN when it wrote nothing.
  ax = NaN;
  ay = NaN;
  aw = NaN;
  ah = NaN;
  // Targets: the last value written by the app, layout, render()'s snapshot
  // or the end of a landing animation. NaN until the first write; the
  // getters then read the backend.
  x = NaN;
  y = NaN;
  w = NaN;
  h = NaN;
  /** Scratch for the layout flush: the node's depth in the tree. */
  depth = 0;

  constructor(flags: number) {
    this.flags = flags;
  }
}

// Decoded alignment (LayoutStyle.items and .self).
export const A_AUTO = 0;
export const A_START = 1;
export const A_END = 2;
export const A_CENTER = 3;
export const A_STRETCH = 4;

type Sides = number | number[] | undefined;

export class LayoutStyle {
  // Raw values, returned unchanged by the getters (undefined = not written).
  display: 'flex' | 'block' | undefined = undefined;
  flexDirection: string | undefined = undefined;
  flexWrap: string | undefined = undefined;
  justifyContent: string | undefined = undefined;
  alignItems: string | undefined = undefined;
  alignSelf: string | undefined = undefined;
  direction: string | undefined = undefined;
  flexBoundary: string | undefined = undefined;
  flexCrossBoundary: string | undefined = undefined;
  gap: number | undefined = undefined;
  rowGap: number | undefined = undefined;
  columnGap: number | undefined = undefined;
  padding: Sides = undefined;
  paddingTop: number | undefined = undefined;
  paddingRight: number | undefined = undefined;
  paddingBottom: number | undefined = undefined;
  paddingLeft: number | undefined = undefined;
  margin: Sides = undefined;
  marginTop: number | undefined = undefined;
  marginRight: number | undefined = undefined;
  marginBottom: number | undefined = undefined;
  marginLeft: number | undefined = undefined;
  flexGrow: number | undefined = undefined;
  flexShrink: number | undefined = undefined;
  flexBasis: number | string | undefined = undefined;
  flexOrder: number | undefined = undefined;
  flexItem: boolean | undefined = undefined;
  minWidth: number | undefined = undefined;
  minHeight: number | undefined = undefined;
  right: number | undefined = undefined;
  bottom: number | undefined = undefined;
  center: boolean | undefined = undefined;
  centerX: boolean | undefined = undefined;
  centerY: boolean | undefined = undefined;

  // Decoded, read by the engine; updated in the setters.
  /** 0 row, 1 column, 2 row-reverse, 3 column-reverse */
  dir = 0;
  /** 0 nowrap, 1 wrap, 2 wrap-reverse */
  wrap = 0;
  /** 0 start, 1 end, 2 center, 3 between, 4 around, 5 evenly */
  justify = 0;
  items = A_STRETCH;
  self = A_AUTO;
  rtl = false;
  /** 0 unset, 1 contain, 2 fixed */
  boundary = 0;
  crossFixed = false;
  padT = 0;
  padR = 0;
  padB = 0;
  padL = 0;
  marT = 0;
  marR = 0;
  marB = 0;
  marL = 0;
  gapV = NaN;
  rowGapV = NaN;
  columnGapV = NaN;
  grow = 0;
  shrink = 1;
  basis = NaN;
  order = 0;
  isItem = true;
  minW = NaN;
  minH = NaN;
  maxW = NaN;
  maxH = NaN;
  rightV = NaN;
  bottomV = NaN;
  /** bit 1 centerX, bit 2 centerY */
  centerBits = 0;
  aspect = NaN;
}

/**
 * Shared by every node until its first style write, which gives the node
 * its own copy. Frozen only in development: in V8 a frozen object has a
 * hidden class of its own, which would make the engine's style reads
 * polymorphic in production.
 */
export const DEFAULT_STYLE = new LayoutStyle();
if (isDev) Object.freeze(DEFAULT_STYLE);

/** A number, or NaN for anything else (undefined, a string). */
export function num(v: unknown): number {
  return typeof v === 'number' ? v : NaN;
}

/** One side of a CSS-order `[top, right, bottom, left]` shorthand. */
export function sideOf(val: Sides, index: number): number {
  if (val === undefined) return 0;
  if (typeof val === 'number') return val;
  const len = val.length;
  const v =
    len === 2
      ? val[index % 2]
      : len === 3
        ? val[index === 0 ? 0 : index === 2 ? 2 : 1]
        : val[index];
  return typeof v === 'number' ? v : 0;
}

const DIRS: Record<string, number> = {
  row: 0,
  column: 1,
  'row-reverse': 2,
  'column-reverse': 3,
};
const WRAPS: Record<string, number> = { nowrap: 0, wrap: 1, 'wrap-reverse': 2 };
const JUSTIFY: Record<string, number> = {
  flexStart: 0,
  flexEnd: 1,
  center: 2,
  spaceBetween: 3,
  spaceAround: 4,
  spaceEvenly: 5,
};
const ALIGN: Record<string, number> = {
  flexStart: A_START,
  flexEnd: A_END,
  center: A_CENTER,
  stretch: A_STRETCH,
};

function lookup(table: Record<string, number>, v: unknown, d: number) {
  if (typeof v !== 'string') return d;
  const r = table[v];
  return r === undefined ? d : r;
}

/** Writes the decoded field(s) of one style prop from its raw value. */
export type Decode = (s: LayoutStyle) => void;

function decodePadding(s: LayoutStyle) {
  const p = s.padding;
  s.padT = s.paddingTop ?? sideOf(p, 0);
  s.padR = s.paddingRight ?? sideOf(p, 1);
  s.padB = s.paddingBottom ?? sideOf(p, 2);
  s.padL = s.paddingLeft ?? sideOf(p, 3);
}

function decodeMargin(s: LayoutStyle) {
  const m = s.margin;
  s.marT = s.marginTop ?? sideOf(m, 0);
  s.marR = s.marginRight ?? sideOf(m, 1);
  s.marB = s.marginBottom ?? sideOf(m, 2);
  s.marL = s.marginLeft ?? sideOf(m, 3);
}

function decodeCenter(s: LayoutStyle) {
  const both = s.center === true;
  s.centerBits =
    (both || s.centerX === true ? 1 : 0) | (both || s.centerY === true ? 2 : 0);
}

/** How a write of a layout prop invalidates (design table 2.1). */
export const MARK_SELF = 1;
export const MARK_PARENT = 2;
export const MARK_BOTH = 3;

/**
 * The flex and box-model props kept in `LayoutStyle`: name, what a write
 * marks dirty, and its decoder. `display`, `aspectRatio`, `maxWidth` and
 * `maxHeight` have accessors of their own in elementNode.ts.
 */
export const STYLE_PROPS: ReadonlyArray<
  [name: keyof LayoutStyle & string, mark: number, decode: Decode]
> = [
  [
    'flexDirection',
    MARK_SELF,
    (s) => (s.dir = lookup(DIRS, s.flexDirection, 0)),
  ],
  ['flexWrap', MARK_SELF, (s) => (s.wrap = lookup(WRAPS, s.flexWrap, 0))],
  [
    'justifyContent',
    MARK_SELF,
    (s) => (s.justify = lookup(JUSTIFY, s.justifyContent, 0)),
  ],
  [
    'alignItems',
    MARK_SELF,
    (s) => (s.items = lookup(ALIGN, s.alignItems, A_STRETCH)),
  ],
  ['direction', MARK_SELF, (s) => (s.rtl = s.direction === 'rtl')],
  [
    'flexBoundary',
    MARK_SELF,
    (s) =>
      (s.boundary =
        s.flexBoundary === 'fixed' ? 2 : s.flexBoundary === 'contain' ? 1 : 0),
  ],
  [
    'flexCrossBoundary',
    MARK_SELF,
    (s) => (s.crossFixed = s.flexCrossBoundary === 'fixed'),
  ],
  ['gap', MARK_SELF, (s) => (s.gapV = num(s.gap))],
  ['rowGap', MARK_SELF, (s) => (s.rowGapV = num(s.rowGap))],
  ['columnGap', MARK_SELF, (s) => (s.columnGapV = num(s.columnGap))],
  ['padding', MARK_SELF, decodePadding],
  ['paddingTop', MARK_SELF, decodePadding],
  ['paddingRight', MARK_SELF, decodePadding],
  ['paddingBottom', MARK_SELF, decodePadding],
  ['paddingLeft', MARK_SELF, decodePadding],
  ['minWidth', MARK_BOTH, (s) => (s.minW = num(s.minWidth))],
  ['minHeight', MARK_BOTH, (s) => (s.minH = num(s.minHeight))],
  ['margin', MARK_PARENT, decodeMargin],
  ['marginTop', MARK_PARENT, decodeMargin],
  ['marginRight', MARK_PARENT, decodeMargin],
  ['marginBottom', MARK_PARENT, decodeMargin],
  ['marginLeft', MARK_PARENT, decodeMargin],
  [
    'flexGrow',
    MARK_PARENT,
    (s) =>
      (s.grow = s.flexGrow !== undefined && s.flexGrow > 0 ? s.flexGrow : 0),
  ],
  [
    'flexShrink',
    MARK_PARENT,
    (s) =>
      (s.shrink =
        s.flexShrink === undefined ? 1 : s.flexShrink > 0 ? s.flexShrink : 0),
  ],
  ['flexBasis', MARK_PARENT, (s) => (s.basis = num(s.flexBasis))],
  ['flexOrder', MARK_PARENT, (s) => (s.order = num(s.flexOrder) || 0)],
  ['flexItem', MARK_PARENT, (s) => (s.isItem = s.flexItem !== false)],
  [
    'alignSelf',
    MARK_PARENT,
    (s) => (s.self = lookup(ALIGN, s.alignSelf, A_AUTO)),
  ],
  ['right', MARK_PARENT, (s) => (s.rightV = num(s.right))],
  ['bottom', MARK_PARENT, (s) => (s.bottomV = num(s.bottom))],
  ['center', MARK_PARENT, decodeCenter],
  ['centerX', MARK_PARENT, decodeCenter],
  ['centerY', MARK_PARENT, decodeCenter],
];
