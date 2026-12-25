/**
 * The overflow audit: what a person cannot read or reach because the layout
 * put it outside its clip, its panel, the safe area or its own text box.
 *
 * It reports content, not boxes. Content is a text, a pointer target (the
 * nodes the scene pointer hits, `isPointerTarget`) or an image (`src` set);
 * everything else is decoration, which a clip may crop on purpose and which
 * is never reported. The rules:
 *
 * - `cut-off`: a text or a pointer target leaves its clip bounds (the
 *   viewport and every clipping ancestor; a scroll axis is unbounded);
 * - `spill`: content that is not cut off is drawn outside the nearest
 *   non-clipping ancestor that paints a surface (a colour, a gradient or a
 *   border). An authored `overflow: 'visible'` ends that ancestor's scope;
 * - `unsafe`: a visible text or pointer target is drawn outside the safe area
 *   (a target that crosses the safe area edge to edge, a barrier or a sheet,
 *   is judged by what it holds);
 * - `text-overflow`: a bounded text's measured lines are wider (or, with
 *   `contain: 'both'`, taller) than its box;
 * - `small-target`: a drawn pointer target is narrower or shorter than
 *   `minTarget` (44 pt on iOS, 48 dp on Android). Only when `minTarget` is
 *   given: the platform's minimum is the caller's to name.
 *
 * One depth-first walk over `ElementNode` children carries each node's world
 * transform (translate by the mount, then rotate and scale about the pivot,
 * as the renderers compose it), the clip, the visible window and the panel.
 * It reads the scene contract's props only, writes nothing, schedules nothing
 * and allocates nothing but its findings: one reused frame per depth level.
 *
 * Three entry points use it: `auditOverflow` (exported for automation hooks
 * and built-page smokes), the test helper `tests/verify/overflow.ts`, and the
 * development hook at the end of the layout flush (`runDevOverflowAudit`),
 * which production builds fold away. See scripts/lab/README-verify.md.
 */
import type {
  SceneNode,
  SceneTextNode,
} from '@solid-multiplatform/renderer/contracts';
import type { ElementNode } from './elementNode.js';
import { Config } from './config.js';
import { isElementNode, type Rect } from './utils.js';
import { getRenderer } from './lightningInit.js';
import { isPointerTarget } from '../sdk/input.js';
import { viewport as currentViewport } from '../sdk/viewport.js';

export type OverflowRule =
  | 'cut-off'
  | 'spill'
  | 'unsafe'
  | 'text-overflow'
  | 'small-target';

export interface Edges {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface OverflowFinding {
  rule: OverflowRule;
  node: ElementNode;
  /**
   * The named ancestors (`id`, else `data.testId`, else `componentName`)
   * from the nearest one with an `id`, ending with the node's own name or its
   * kind (`text`, `target`, `image`). No numbers and no unnamed views, so a
   * finding keeps its path when a wrapper or a sibling is added.
   */
  path: string;
  /** componentName, id, ariaLabel, role and the text, as far as set. */
  label: string;
  /** The node's axis-aligned box in root coordinates (its ink for `text-overflow`). */
  rect: Rect;
  /**
   * What it had to stay inside. An unbounded (scroll) axis is infinite. For
   * `small-target`, the least box it had to fill, centred on it.
   */
  bounds: Rect;
  /**
   * How far it escapes on each edge, rounded, never negative. For
   * `small-target`, how far the least box reaches past it on each edge.
   */
  by: Edges;
  /** The largest of `by`. */
  max: number;
}

export interface OverflowAuditOptions {
  /** The root-space rectangle the scene is shown in. */
  viewport: Rect;
  /** Where text and pointer targets must stay. Default: the viewport's safe area. */
  safe?: Edges;
  /** Escapes smaller than this are ignored, in scene units. Default 1. */
  tolerance?: number;
  /**
   * The least width and height of a pointer target, in scene units (44 on
   * iOS, 48 on Android). Default none: `small-target` runs only when given.
   */
  minTarget?: number;
  /** Turn rules on or off. Default: all on (`small-target` needs `minTarget`). */
  rules?: Partial<Record<OverflowRule, boolean>>;
}

export interface OverflowReport {
  findings: OverflowFinding[];
  /** Nodes walked. */
  visited: number;
  /** Subtrees skipped: alpha 0, hidden, not rendered, `data.overflowAuditIgnore`. */
  skipped: number;
  /** Bounded texts whose backend gave no line geometry (jsdom). */
  textUnmeasured: number;
}

// ---------------------------------------------------------------------------
// Walk state. One audit runs at a time (it calls no app code), so the walk
// keeps its state here instead of in a closure per call.
// ---------------------------------------------------------------------------

/** Per depth level: what the node passes to its children. */
// 0-5: world matrix a, b, c, d, tx, ty: x' = a x + c y + tx
const CLIP = 6; // clip L, T, R, B (a scroll axis is -Infinity..Infinity)
const VIS = 10; // visible window L, T, R, B (no scroll exemption)
const PANEL = 14; // panel L, T, R, B; NaN when there is none
const STRIDE = 18;
let frames = new Float64Array(STRIDE * 32);

let tolerance = 1;
let ruleCutOff = true;
let ruleSpill = true;
let ruleUnsafe = true;
let ruleText = true;
/** `small-target`'s minimum; 0 turns the rule off. */
let minTarget = 0;
let safeL = 0;
let safeT = 0;
let safeR = 0;
let safeB = 0;
/** The development hook skips nodes whose backend value is still animating. */
let skipInFlight = false;
let findings: OverflowFinding[] = [];
let visited = 0;
let skipped = 0;
let textUnmeasured = 0;

// The node being judged: its box, and the clip, window and panel it is
// judged against.
let rx0 = 0;
let ry0 = 0;
let rx1 = 0;
let ry1 = 0;
let jL = 0;
let jT = 0;
let jR = 0;
let jB = 0;
let vL = 0;
let vT = 0;
let vR = 0;
let vB = 0;
let pL = NaN;
let pT = NaN;
let pR = NaN;
let pB = NaN;

const num = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

function ensureLevel(level: number): void {
  if ((level + 1) * STRIDE <= frames.length) return;
  const grown = new Float64Array(frames.length * 2);
  grown.set(frames);
  frames = grown;
}

/** Level 0: identity, with the viewport as clip and window. */
function writeBase(view: Rect): void {
  const f = frames;
  f[0] = 1;
  f[1] = 0;
  f[2] = 0;
  f[3] = 1;
  f[4] = 0;
  f[5] = 0;
  f[CLIP] = f[VIS] = view.x;
  f[CLIP + 1] = f[VIS + 1] = view.y;
  f[CLIP + 2] = f[VIS + 2] = view.x + view.width;
  f[CLIP + 3] = f[VIS + 3] = view.y + view.height;
  f[PANEL] = f[PANEL + 1] = f[PANEL + 2] = f[PANEL + 3] = NaN;
}

/** Not on screen: its subtree is not looked at. */
function hiddenSubtree(node: ElementNode): boolean {
  if (!node.rendered || node.destroyed === true) return true;
  if (node.alpha === 0 || node._hidden === true) return true;
  const data = node.data as { overflowAuditIgnore?: unknown } | undefined;
  return data != null && data.overflowAuditIgnore === true;
}

/**
 * The backend's value differs from the node's target: an enter, exit or
 * layout transition is under way. The node's getters return layout targets
 * (layout-u01) and the backend node holds the drawn value; this compares the
 * two.
 */
function inFlight(node: ElementNode): boolean {
  const drawn = node.lng as Partial<SceneNode>;
  return (
    Math.abs(num(node.x, 0) - num(drawn.x, 0)) >= tolerance ||
    Math.abs(num(node.y, 0) - num(drawn.y, 0)) >= tolerance ||
    Math.abs(num(node.alpha, 1) - num(drawn.alpha, 1)) >= 0.01 ||
    Math.abs(num(node.scaleX, 1) - num(drawn.scaleX, 1)) >= 0.01 ||
    Math.abs(num(node.scaleY, 1) - num(drawn.scaleY, 1)) >= 0.01
  );
}

/**
 * The axis a node scrolls its children on: 1 x, 2 y, 0 none. `scrollAxis`
 * when the layout has set it. FALLBACK, deleted by layout-u02 when it adds
 * `scrollAxis`: a self-moving scroller (`scroll` other than 'none', or a
 * Row, Column, Grid, Virtual or VirtualGrid, which carry `scrollToIndex`)
 * scrolls along its flex direction, or vertically when it wraps or is not a
 * flex container.
 */
function scrollAxisOf(node: ElementNode): number {
  const axis = node.scrollAxis;
  if (axis === 'x') return 1;
  if (axis === 'y') return 2;
  const scroll = node.scroll;
  if (scroll === 'none') return 0;
  if (scroll === undefined && typeof node.scrollToIndex !== 'function')
    return 0;
  const direction = node.flexDirection;
  if (
    node.display !== 'flex' ||
    node.flexWrap === 'wrap' ||
    direction === 'column' ||
    direction === 'column-reverse'
  )
    return 2;
  return 1;
}

const visibleColor = (color: unknown): boolean =>
  typeof color === 'number' && (color & 0xff) !== 0;

/** A view a person reads as a boundary: a colour, a gradient or a border. */
function paintsSurface(node: ElementNode): boolean {
  // An image's colour tints the image; it is not a surface.
  if (node.src) return false;
  if (
    visibleColor(node.color) ||
    visibleColor(node.colorTop) ||
    visibleColor(node.colorBottom) ||
    visibleColor(node.colorLeft) ||
    visibleColor(node.colorRight)
  )
    return true;
  const props = (node.lng as Partial<SceneNode>).shader?.props;
  if (props == null) return false;
  if (props.colors !== undefined) return true;
  for (const key of BORDER_WIDTHS) {
    const width = props[key] as unknown;
    if (typeof width === 'number' && width > 0) return true;
    if (Array.isArray(width) && width.some((w) => w > 0)) return true;
  }
  return false;
}
const BORDER_WIDTHS = [
  'border-w',
  'border-top',
  'border-right',
  'border-bottom',
  'border-left',
];

/**
 * Composes `node`'s frame at `level` from its parent's at `level - 1`, and
 * leaves the node's own box and the bounds it is judged against in the
 * walk's registers.
 */
function enter(node: ElementNode, level: number): void {
  ensureLevel(level);
  const f = frames;
  const p = (level - 1) * STRIDE;
  const o = level * STRIDE;
  const w = num(node.width, 0);
  const h = num(node.height, 0);

  // T = translate(x - mountX w, y - mountY h) . translate(pivot)
  //     . rotate . scale . translate(-pivot)
  let la = 1;
  let lb = 0;
  let lc = 0;
  let ld = 1;
  let tx = num(node.x, 0) - num(node.mountX, 0) * w;
  let ty = num(node.y, 0) - num(node.mountY, 0) * h;
  const sx = num(node.scaleX, 1);
  const sy = num(node.scaleY, 1);
  const rotation = num(node.rotation, 0);
  if (rotation !== 0 || sx !== 1 || sy !== 1) {
    const px = num(node.pivotX, 0.5) * w;
    const py = num(node.pivotY, 0.5) * h;
    const cos = rotation === 0 ? 1 : Math.cos(rotation);
    const sin = rotation === 0 ? 0 : Math.sin(rotation);
    la = cos * sx;
    lb = sin * sx;
    lc = -sin * sy;
    ld = cos * sy;
    tx += px - (la * px + lc * py);
    ty += py - (lb * px + ld * py);
  }
  // M = parent . T
  const pa = f[p]!;
  const pb = f[p + 1]!;
  const pc = f[p + 2]!;
  const pd = f[p + 3]!;
  const a = pa * la + pc * lb;
  const b = pb * la + pd * lb;
  const c = pa * lc + pc * ld;
  const d = pb * lc + pd * ld;
  const wx = pa * tx + pc * ty + f[p + 4]!;
  const wy = pb * tx + pd * ty + f[p + 5]!;
  f[o] = a;
  f[o + 1] = b;
  f[o + 2] = c;
  f[o + 3] = d;
  f[o + 4] = wx;
  f[o + 5] = wy;

  // The box: the AABB of M . [0, 0, w, h].
  const ax = a * w;
  const cx = c * h;
  const by = b * w;
  const dy = d * h;
  rx0 = wx + Math.min(0, ax, cx, ax + cx);
  rx1 = wx + Math.max(0, ax, cx, ax + cx);
  ry0 = wy + Math.min(0, by, dy, by + dy);
  ry1 = wy + Math.max(0, by, dy, by + dy);

  // Judged against the parent's clip, unbounded on its own scroll axis.
  jL = f[p + CLIP]!;
  jT = f[p + CLIP + 1]!;
  jR = f[p + CLIP + 2]!;
  jB = f[p + CLIP + 3]!;
  const axis = scrollAxisOf(node);
  if (axis === 1) {
    jL = -Infinity;
    jR = Infinity;
  } else if (axis === 2) {
    jT = -Infinity;
    jB = Infinity;
  }
  vL = f[p + VIS]!;
  vT = f[p + VIS + 1]!;
  vR = f[p + VIS + 2]!;
  vB = f[p + VIS + 3]!;
  pL = f[p + PANEL]!;
  pT = f[p + PANEL + 1]!;
  pR = f[p + PANEL + 2]!;
  pB = f[p + PANEL + 3]!;

  // What the children get. A clip grows by its margins [top, right, bottom,
  // left], in root units, as the renderers apply them. A clipping node with
  // a rotation in its chain does not clip: the renderers fall back to the
  // parent's clip. A scroller's own clip bounds its scroll axis again: a
  // scroller that moves itself (a Row today) moves its clip with its
  // content, so what lies past its box is never shown. Once the content
  // node carries the scroll axis inside a clipping viewport, the exemption
  // above covers the viewport's clip.
  let cL = jL;
  let cT = jT;
  let cR = jR;
  let cB = jB;
  let wL = vL;
  let wT = vT;
  let wR = vR;
  let wB = vB;
  const clipping = node.clipping as unknown;
  const clips = !!clipping && b === 0 && c === 0;
  if (clips) {
    let mT = 0;
    let mR = 0;
    let mB = 0;
    let mL = 0;
    if (Array.isArray(clipping)) {
      mT = num(clipping[0], 0);
      mR = num(clipping[1], 0);
      mB = num(clipping[2], 0);
      mL = num(clipping[3], 0);
    }
    const bL = rx0 - mL;
    const bT = ry0 - mT;
    const bR = rx1 + mR;
    const bB = ry1 + mB;
    if (bL > cL) cL = bL;
    if (bT > cT) cT = bT;
    if (bR < cR) cR = bR;
    if (bB < cB) cB = bB;
    if (bL > wL) wL = bL;
    if (bT > wT) wT = bT;
    if (bR < wR) wR = bR;
    if (bB < wB) wB = bB;
  }
  f[o + CLIP] = cL;
  f[o + CLIP + 1] = cT;
  f[o + CLIP + 2] = cR;
  f[o + CLIP + 3] = cB;
  f[o + VIS] = wL;
  f[o + VIS + 1] = wT;
  f[o + VIS + 2] = wR;
  f[o + VIS + 3] = wB;
  if (node.overflow === 'visible') {
    f[o + PANEL] = f[o + PANEL + 1] = f[o + PANEL + 2] = f[o + PANEL + 3] = NaN;
  } else if (!clipping && paintsSurface(node)) {
    f[o + PANEL] = rx0;
    f[o + PANEL + 1] = ry0;
    f[o + PANEL + 2] = rx1;
    f[o + PANEL + 3] = ry1;
  } else {
    f[o + PANEL] = pL;
    f[o + PANEL + 1] = pT;
    f[o + PANEL + 2] = pR;
    f[o + PANEL + 3] = pB;
  }
}

/** The largest escape of [x0, y0, x1, y1] from [l, t, r, b]. */
const escape = (
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  l: number,
  t: number,
  r: number,
  b: number,
) => Math.max(l - x0, t - y0, x1 - r, y1 - b);

const counts = (e: number) => e > 1e-6 && e >= tolerance;

const rectOf = (x0: number, y0: number, x1: number, y1: number): Rect => ({
  x: x0,
  y: y0,
  width: x1 - x0,
  height: y1 - y0,
});

const nameOf = (node: ElementNode): string | undefined => {
  if (typeof node.id === 'string' && node.id !== '') return node.id;
  const testId = (node.data as { testId?: unknown } | undefined)?.testId;
  if (typeof testId === 'string' && testId !== '') return testId;
  const name = node.componentName;
  return typeof name === 'string' && name !== '' ? name : undefined;
};

function pathOf(node: ElementNode, kind: string): string {
  let path = nameOf(node) ?? kind;
  if (typeof node.id === 'string' && node.id !== '') return path;
  for (let n = node.parent; n !== undefined; n = n.parent) {
    const name = nameOf(n);
    if (name !== undefined) path = name + '/' + path;
    if (typeof n.id === 'string' && n.id !== '') break;
  }
  return path;
}

function labelOf(node: ElementNode, kind: string): string {
  const parts: string[] = [];
  const add = (value: unknown) => {
    if (typeof value === 'string' && value !== '') parts.push(value);
  };
  add(node.componentName);
  add(node.id);
  add(node.ariaLabel);
  if (node.role !== 'none') add(node.role);
  if (kind === 'text') {
    const text = String(node.text ?? '').trim();
    parts.push(`text "${text.length > 40 ? text.slice(0, 39) + '…' : text}"`);
  } else if (parts.length === 0) {
    parts.push(kind);
  }
  return parts.join(' ');
}

/**
 * Records a finding: `[x0, y0, x1, y1]` is what escaped (the box, or its
 * drawn part) and `[l, t, r, b]` what it had to stay inside. Returns it.
 */
function report(
  rule: OverflowRule,
  node: ElementNode,
  kind: string,
  rect: Rect,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  l: number,
  t: number,
  r: number,
  b: number,
): OverflowFinding {
  const by: Edges = {
    top: Math.max(0, Math.round(t - y0)),
    right: Math.max(0, Math.round(x1 - r)),
    bottom: Math.max(0, Math.round(y1 - b)),
    left: Math.max(0, Math.round(l - x0)),
  };
  const finding: OverflowFinding = {
    rule,
    node,
    path: pathOf(node, kind),
    label: labelOf(node, kind),
    rect,
    bounds: rectOf(l, t, r, b),
    by,
    max: Math.max(by.top, by.right, by.bottom, by.left),
  };
  findings.push(finding);
  return finding;
}

/**
 * A drawn box that crosses the safe area from edge to edge, left to right or
 * top to bottom. A pointer target laid out so is a barrier, a drawer or sheet
 * panel, a bar or a list row: platforms draw these to the screen's edges on
 * purpose, it is reachable along its whole span, and what must stay clear of
 * the bars is the text and the controls inside it, judged on their own.
 */
const edgeToEdge = (x0: number, y0: number, x1: number, y1: number) =>
  (x0 <= safeL + tolerance && x1 >= safeR - tolerance) ||
  (y0 <= safeT + tolerance && y1 >= safeB - tolerance);

/** Applies the rules to the node `enter` just placed. */
function judge(node: ElementNode, level: number): void {
  const isText = node._type === 'textNode';
  if (isText && !node.text) return;
  const isTarget = !isText && isPointerTarget(node);
  if (!isText && !isTarget && !node.src) return;
  if (!(rx1 - rx0 > 0 && ry1 - ry0 > 0)) return;
  const kind = isText ? 'text' : isTarget ? 'target' : 'image';
  const legible = isText || isTarget;

  // The part that is drawn: the box inside the visible window.
  const dx0 = Math.max(rx0, vL);
  const dy0 = Math.max(ry0, vT);
  const dx1 = Math.min(rx1, vR);
  const dy1 = Math.min(ry1, vB);
  const drawn = dx1 > dx0 && dy1 > dy0;

  const cutOff = legible && counts(escape(rx0, ry0, rx1, ry1, jL, jT, jR, jB));
  if (cutOff && ruleCutOff) {
    const box = rectOf(rx0, ry0, rx1, ry1);
    report('cut-off', node, kind, box, rx0, ry0, rx1, ry1, jL, jT, jR, jB);
  }
  if (
    ruleSpill &&
    !cutOff &&
    drawn &&
    pL === pL &&
    counts(escape(dx0, dy0, dx1, dy1, pL, pT, pR, pB))
  ) {
    const box = rectOf(rx0, ry0, rx1, ry1);
    report('spill', node, kind, box, dx0, dy0, dx1, dy1, pL, pT, pR, pB);
  }
  if (
    ruleUnsafe &&
    legible &&
    drawn &&
    !(isTarget && edgeToEdge(dx0, dy0, dx1, dy1)) &&
    counts(escape(dx0, dy0, dx1, dy1, safeL, safeT, safeR, safeB))
  ) {
    const box = rectOf(rx0, ry0, rx1, ry1);
    report(
      'unsafe',
      node,
      kind,
      box,
      dx0,
      dy0,
      dx1,
      dy1,
      safeL,
      safeT,
      safeR,
      safeB,
    );
  }
  if (
    minTarget > 0 &&
    isTarget &&
    drawn &&
    counts(minTarget - Math.min(rx1 - rx0, ry1 - ry0))
  ) {
    // The least box, centred on the target: by how much it reaches past it.
    const padX = Math.max(0, (minTarget - (rx1 - rx0)) / 2);
    const padY = Math.max(0, (minTarget - (ry1 - ry0)) / 2);
    const box = rectOf(rx0, ry0, rx1, ry1);
    const finding = report(
      'small-target',
      node,
      kind,
      box,
      rx0 - padX,
      ry0 - padY,
      rx1 + padX,
      ry1 + padY,
      rx0,
      ry0,
      rx1,
      ry1,
    );
    finding.bounds = rectOf(rx0 - padX, ry0 - padY, rx1 + padX, ry1 + padY);
  }
  if (ruleText && isText) judgeText(node, level);
}

/** `text-overflow`: the measured lines against the text's bound. */
function judgeText(node: ElementNode, level: number): void {
  const text = node.lng as Partial<SceneTextNode>;
  const contain = text.contain;
  const maxWidth = num(text.maxWidth, 0);
  const bounded = (contain !== undefined && contain !== 'none') || maxWidth > 0;
  if (!bounded) return;
  const geometry =
    typeof text.getTextGeometry === 'function' ? text.getTextGeometry() : null;
  if (geometry == null || geometry.lines.length === 0) {
    textUnmeasured++;
    return;
  }
  const boxW = maxWidth > 0 ? maxWidth : num(node.width, 0);
  if (!(boxW > 0)) return;
  let left = 0;
  let right = 0;
  let bottom = 0;
  for (const line of geometry.lines) {
    if (line.x < left) left = line.x;
    if (line.x + line.width > right) right = line.x + line.width;
    if (line.y + line.height > bottom) bottom = line.y + line.height;
  }
  const maxHeight = num(text.maxHeight, 0);
  const boxH =
    contain === 'both' && maxHeight > 0
      ? maxHeight
      : Math.max(bottom, num(node.height, 0));
  if (!counts(Math.max(-left, right - boxW, bottom - boxH))) return;
  const o = level * STRIDE;
  const f = frames;
  const ink = worldRect(f, o, left, 0, right, bottom);
  const box = worldRect(f, o, 0, 0, boxW, boxH);
  report(
    'text-overflow',
    node,
    'text',
    ink,
    ink.x,
    ink.y,
    ink.x + ink.width,
    ink.y + ink.height,
    box.x,
    box.y,
    box.x + box.width,
    box.y + box.height,
  );
}

/** The AABB of a local rectangle under the matrix at offset `o`. */
function worldRect(
  f: Float64Array,
  o: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): Rect {
  const a = f[o]!;
  const b = f[o + 1]!;
  const c = f[o + 2]!;
  const d = f[o + 3]!;
  const tx = f[o + 4]!;
  const ty = f[o + 5]!;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < 4; i++) {
    const x = i & 1 ? x1 : x0;
    const y = i & 2 ? y1 : y0;
    const X = a * x + c * y + tx;
    const Y = b * x + d * y + ty;
    if (X < minX) minX = X;
    if (X > maxX) maxX = X;
    if (Y < minY) minY = Y;
    if (Y > maxY) maxY = Y;
  }
  return rectOf(minX, minY, maxX, maxY);
}

function walk(node: ElementNode, level: number): void {
  if (hiddenSubtree(node) || (skipInFlight && inFlight(node))) {
    skipped++;
    return;
  }
  visited++;
  enter(node, level);
  judge(node, level);
  if (node._type === 'textNode') return;
  const children = node.children;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (isElementNode(child)) walk(child, level + 1);
  }
}

/**
 * Builds the frames of `node` and its ancestors, top down, and returns the
 * level of `node`'s frame: 0 for no node (the base frame), -1 when an
 * ancestor hides it.
 */
function enterAncestors(node: ElementNode | undefined): number {
  if (node === undefined) return 0;
  const level = enterAncestors(node.parent);
  if (level < 0) return -1;
  if (hiddenSubtree(node) || (skipInFlight && inFlight(node))) return -1;
  ancestors++;
  enter(node, level + 1);
  return level + 1;
}
let ancestors = 0;

function configure(options: OverflowAuditOptions, dev: boolean): void {
  tolerance = Math.max(0, num(options.tolerance, 1));
  const rules = options.rules;
  ruleCutOff = rules?.['cut-off'] !== false;
  ruleSpill = rules?.spill !== false;
  ruleUnsafe = rules?.unsafe !== false;
  ruleText = rules?.['text-overflow'] !== false;
  minTarget =
    rules?.['small-target'] !== false
      ? Math.max(0, num(options.minTarget, 0))
      : 0;
  const view = options.viewport;
  const safe = options.safe ?? currentViewport().insets.safeArea;
  safeL = view.x + safe.left;
  safeT = view.y + safe.top;
  safeR = view.x + view.width - safe.right;
  safeB = view.y + view.height - safe.bottom;
  skipInFlight = dev;
  writeBase(view);
}

/** Audits `root` (with its ancestors' transforms, clips and panels) and its subtree. */
function auditInto(root: ElementNode, out: OverflowFinding[]): void {
  findings = out;
  const level = enterAncestors(root.parent);
  if (level < 0) {
    skipped++;
    return;
  }
  walk(root, level + 1);
}

/**
 * Audits a mounted scene, or any subtree of it, at rest. `viewport` is the
 * root-space rectangle the scene is shown in (the scene root's size).
 * Pure: it reads the laid-out props, writes nothing and schedules nothing.
 */
export function auditOverflow(
  root: ElementNode,
  options: OverflowAuditOptions,
): OverflowReport {
  configure(options, false);
  visited = skipped = textUnmeasured = ancestors = 0;
  const out: OverflowFinding[] = [];
  auditInto(root, out);
  findings = [];
  return { findings: out, visited, skipped, textUnmeasured };
}

const VERBS: Record<OverflowRule, string> = {
  'cut-off': 'cut off',
  spill: 'spills out of its panel',
  unsafe: 'outside the safe area',
  'text-overflow': 'overflows its text box',
  'small-target': 'is smaller than the minimum target',
};

/** One line for a finding: what, which rule, by how much, where. */
export function formatOverflowFinding(f: OverflowFinding): string {
  const edges = (['top', 'right', 'bottom', 'left'] as const)
    .filter((edge) => f.by[edge] > 0)
    .map((edge) => `${f.by[edge]} ${edge}`)
    .join(', ');
  const r = f.rect;
  return (
    `[overflow] ${f.label} ${VERBS[f.rule]} by ${edges || '<1'}: box ` +
    `${Math.round(r.x)},${Math.round(r.y)} ` +
    `${Math.round(r.width)}x${Math.round(r.height)} at ${f.path}`
  );
}

// ---------------------------------------------------------------------------
// Development hook. elementNode.ts calls it at the end of the layout phase
// behind `import.meta.env.DEV`, so production builds drop it.
// ---------------------------------------------------------------------------

/**
 * Findings already reported, as `rule:path:label`; bounded. The label (the
 * text, the ariaLabel) tells apart findings whose path is the same: in an
 * app without ids or testIds most paths are just `text` or `target`.
 */
const warned = new Set<string>();
const roots = new Set<ElementNode>();
let hinted = false;

/** What the last development audits cost, for tests and measurements. */
export const devOverflowAuditStats = {
  /** Audits run (flushes that laid something out). */
  runs: 0,
  /** Subtree roots audited. */
  roots: 0,
  /** Nodes walked, ancestors included. */
  visited: 0,
};

/** Forgets what was reported and the stats (tests, a new screen). */
export function resetOverflowAudit(): void {
  warned.clear();
  roots.clear();
  hinted = false;
  devOverflowAuditStats.runs = 0;
  devOverflowAuditStats.roots = 0;
  devOverflowAuditStats.visited = 0;
}

/**
 * Audits the subtrees laid out in one flush with `cut-off`, `spill` and
 * `text-overflow`, and warns once per new finding. Only the top-most laid-out
 * nodes are walked, each with its ancestors' context, so the cost follows
 * what changed. `unsafe` is left to tests: content passes under translucent
 * bars mid-scroll. Runs inside the flush: no microtask, timer or listener.
 */
export function runDevOverflowAudit(laidOut: readonly ElementNode[]): void {
  try {
    for (let i = 0; i < laidOut.length; i++) roots.add(laidOut[i]!);
    const out: OverflowFinding[] = [];
    let scene: ElementNode | undefined;
    for (const root of roots) {
      let top = root;
      let covered = false;
      for (let n = root.parent; n !== undefined; n = n.parent) {
        if (roots.has(n)) {
          covered = true;
          break;
        }
        top = n;
      }
      if (covered) continue;
      // Only what is attached to the scene: not a removed or kept-alive tree.
      const renderer = getRenderer() as { root?: unknown } | undefined;
      if (top.lng !== renderer?.root) continue;
      if (scene !== top) {
        scene = top;
        const signal = currentViewport();
        configure(
          {
            viewport: {
              x: 0,
              y: 0,
              width: num(top.width, 0) || signal.width,
              height: num(top.height, 0) || signal.height,
            },
            rules: { unsafe: false },
          },
          true,
        );
      }
      visited = skipped = textUnmeasured = ancestors = 0;
      auditInto(root, out);
      devOverflowAuditStats.roots++;
      devOverflowAuditStats.visited += visited + ancestors;
    }
    roots.clear();
    findings = [];
    devOverflowAuditStats.runs++;
    if (out.length > 0) warnNew(out);
  } catch (error) {
    roots.clear();
    findings = [];
    console.error('[overflow] the development overflow audit failed', error);
  }
}

function warnNew(out: OverflowFinding[]): void {
  const log = Config.overflowAudit === 'error' ? console.error : console.warn;
  let fresh = 0;
  for (const finding of out) {
    const key = finding.rule + ':' + finding.path + ':' + finding.label;
    if (warned.has(key)) continue;
    if (warned.size >= 1000) warned.clear();
    warned.add(key);
    if (++fresh <= 6) log(formatOverflowFinding(finding));
  }
  if (fresh > 6) log(`[overflow] ...and ${fresh - 6} more new findings`);
  if (fresh > 0 && !hinted) {
    hinted = true;
    log(
      '[overflow] Development builds only. Fix the boxes above, set ' +
        'data.overflowAuditIgnore on a node that overflows on purpose, or ' +
        'set Config.overflowAudit = false to silence the audit.',
    );
  }
}
