/**
 * The fixed-shape layout records every ElementNode carries (design: layout
 * track, section 1.1). `LayoutBox` holds the geometry the app authored and
 * the targets of x/y/w/h; `LayoutStyle` holds the flex and box-model inputs
 * as written and decoded. Every field is assigned in the constructor, so
 * each record has one hidden class whatever props a node sets. The
 * accessors that fill them are in layoutProps.ts.
 */
import { isDev } from './env.js';

/** `LayoutBox.flags` bits. */
export const LF_TEXT = 1; // a <text> node: its w/h come from the backend until authored
export const LF_AUTOSIZE = 2; // an autosized image: the same rule as text
export const LF_LOADED = 4; // the batched `loaded` listener is registered

export class LayoutBox {
  declare flags: number;
  // Authored geometry: what the app wrote, NaN when it wrote nothing.
  declare ax: number;
  declare ay: number;
  declare aw: number;
  declare ah: number;
  // Targets: the last value written by the app, layout, render()'s snapshot
  // or the end of a landing animation. NaN until the first write; the
  // getters then read the backend.
  declare x: number;
  declare y: number;
  declare w: number;
  declare h: number;
  /** Scratch for the layout flush: the last round the node joined. */
  declare round: number;

  // Fields are assigned here, not initialised in the class body: an app
  // build that lowers class fields for an old engine turns each initialiser
  // into an Object.defineProperty call.
  constructor(flags: number) {
    this.flags = flags;
    this.ax = NaN;
    this.ay = NaN;
    this.aw = NaN;
    this.ah = NaN;
    this.x = NaN;
    this.y = NaN;
    this.w = NaN;
    this.h = NaN;
    this.round = 0;
  }
}

// Decoded alignment (LayoutStyle.items and .self).
export const A_AUTO = 0;
export const A_START = 1;
export const A_END = 2;
export const A_CENTER = 3;
export const A_STRETCH = 4;

export type Sides = number | number[] | undefined;

export class LayoutStyle {
  // Raw values, returned unchanged by the getters (undefined = not written).
  declare display: 'flex' | 'block' | undefined;
  declare flexDirection: string | undefined;
  declare flexWrap: string | undefined;
  declare justifyContent: string | undefined;
  declare alignItems: string | undefined;
  declare alignSelf: string | undefined;
  declare direction: string | undefined;
  declare flexBoundary: string | undefined;
  declare flexCrossBoundary: string | undefined;
  declare gap: number | undefined;
  declare rowGap: number | undefined;
  declare columnGap: number | undefined;
  declare padding: Sides;
  declare paddingTop: number | undefined;
  declare paddingRight: number | undefined;
  declare paddingBottom: number | undefined;
  declare paddingLeft: number | undefined;
  declare margin: Sides;
  declare marginTop: number | undefined;
  declare marginRight: number | undefined;
  declare marginBottom: number | undefined;
  declare marginLeft: number | undefined;
  declare flexGrow: number | undefined;
  declare flexShrink: number | undefined;
  declare flexBasis: number | string | undefined;
  declare flexOrder: number | undefined;
  declare flexItem: boolean | undefined;
  declare minWidth: number | undefined;
  declare minHeight: number | undefined;
  declare right: number | undefined;
  declare bottom: number | undefined;
  declare center: boolean | undefined;
  declare centerX: boolean | undefined;
  declare centerY: boolean | undefined;

  // Decoded, read by the engine; updated in the setters.
  /** 0 row, 1 column, 2 row-reverse, 3 column-reverse */
  declare dir: number;
  /** 0 nowrap, 1 wrap, 2 wrap-reverse */
  declare wrap: number;
  /** 0 start, 1 end, 2 center, 3 between, 4 around, 5 evenly */
  declare justify: number;
  declare items: number;
  declare self: number;
  declare rtl: boolean;
  /** 0 unset, 1 contain, 2 fixed */
  declare boundary: number;
  declare crossFixed: boolean;
  declare padT: number;
  declare padR: number;
  declare padB: number;
  declare padL: number;
  declare marT: number;
  declare marR: number;
  declare marB: number;
  declare marL: number;
  declare gapV: number;
  declare rowGapV: number;
  declare columnGapV: number;
  declare grow: number;
  declare shrink: number;
  declare basis: number;
  declare order: number;
  declare isItem: boolean;
  declare minW: number;
  declare minH: number;
  declare maxW: number;
  declare maxH: number;
  declare rightV: number;
  declare bottomV: number;
  /** bit 1 centerX, bit 2 centerY */
  declare centerBits: number;
  declare aspect: number;

  constructor() {
    this.display = undefined;
    this.flexDirection = undefined;
    this.flexWrap = undefined;
    this.justifyContent = undefined;
    this.alignItems = undefined;
    this.alignSelf = undefined;
    this.direction = undefined;
    this.flexBoundary = undefined;
    this.flexCrossBoundary = undefined;
    this.gap = undefined;
    this.rowGap = undefined;
    this.columnGap = undefined;
    this.padding = undefined;
    this.paddingTop = undefined;
    this.paddingRight = undefined;
    this.paddingBottom = undefined;
    this.paddingLeft = undefined;
    this.margin = undefined;
    this.marginTop = undefined;
    this.marginRight = undefined;
    this.marginBottom = undefined;
    this.marginLeft = undefined;
    this.flexGrow = undefined;
    this.flexShrink = undefined;
    this.flexBasis = undefined;
    this.flexOrder = undefined;
    this.flexItem = undefined;
    this.minWidth = undefined;
    this.minHeight = undefined;
    this.right = undefined;
    this.bottom = undefined;
    this.center = undefined;
    this.centerX = undefined;
    this.centerY = undefined;
    this.dir = 0;
    this.wrap = 0;
    this.justify = 0;
    this.items = A_STRETCH;
    this.self = A_AUTO;
    this.rtl = false;
    this.boundary = 0;
    this.crossFixed = false;
    this.padT = 0;
    this.padR = 0;
    this.padB = 0;
    this.padL = 0;
    this.marT = 0;
    this.marR = 0;
    this.marB = 0;
    this.marL = 0;
    this.gapV = NaN;
    this.rowGapV = NaN;
    this.columnGapV = NaN;
    this.grow = 0;
    this.shrink = 1;
    this.basis = NaN;
    this.order = 0;
    this.isItem = true;
    this.minW = NaN;
    this.minH = NaN;
    this.maxW = NaN;
    this.maxH = NaN;
    this.rightV = NaN;
    this.bottomV = NaN;
    this.centerBits = 0;
    this.aspect = NaN;
  }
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

export const DIRS: Record<string, number> = {
  row: 0,
  column: 1,
  'row-reverse': 2,
  'column-reverse': 3,
};
export const WRAPS: Record<string, number> = {
  nowrap: 0,
  wrap: 1,
  'wrap-reverse': 2,
};
export const JUSTIFY: Record<string, number> = {
  flexStart: 0,
  flexEnd: 1,
  center: 2,
  spaceBetween: 3,
  spaceAround: 4,
  spaceEvenly: 5,
};
export const ALIGN: Record<string, number> = {
  flexStart: A_START,
  flexEnd: A_END,
  center: A_CENTER,
  stretch: A_STRETCH,
};

/** The code of an enum-like string prop, or `d` when it is not in `table`. */
export function lookup(
  table: Record<string, number>,
  v: unknown,
  d: number,
): number {
  if (typeof v !== 'string') return d;
  const r = table[v];
  return r === undefined ? d : r;
}
