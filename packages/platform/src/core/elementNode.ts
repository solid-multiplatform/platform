import { hexColor } from './hexColor.js';
import { renderer } from './lightningInit.js';
import {
  type BorderRadius,
  type BorderStyle,
  type StyleEffects,
  type AnimationSettings,
  type ElementText,
  type Styles,
  type AnimationEvents,
  type AnimationEventHandler,
  AddColorString,
  TextProps,
  type OnEvent,
  NewOmit,
  SingleBorderStyle,
  type DollarString,
} from './intrinsicTypes.js';
import type { ShaderEffectProps as IRendererShaderProps } from './shaders.js';
import States, { type NodeStates } from './states.js';
import calculateFlex, { paddingOf } from './flexLayout.js';
import {
  log,
  isArray,
  keyExists,
  isINode,
  isElementNode,
  isElementText,
  logRenderTree,
  isFunction,
} from './utils.js';
import { isDev, SHADERS_ENABLED } from './env.js';
import { Config } from './config.js';
import { planProp, planRun } from './motion/policy.js';
import { motion } from './motion/tokens.js';
import type {
  RendererMain,
  INode,
  AnimateProps,
  IAnimationController,
  LinearGradientProps,
  RadialGradientProps,
  ShadowProps,
  ITextNodeProps,
  INodeProps,
} from '@solid-multiplatform/renderer';
import { assertTruthy } from '@solid-multiplatform/renderer/utils';
import type {
  SceneAnimationController,
  SceneNode,
  SceneRenderer,
  SceneShader,
  SceneTextNode,
  SceneTextGeometry,
  SceneTextProps,
  SceneNodeProps,
} from '@solid-multiplatform/renderer/contracts';
import { NodeType, TextNode } from './nodeTypes.js';
import { ForwardFocusHandler, FocusNode } from './focusManager.js';
import { initClickInspector } from './clickInspector.js';
import {
  ACCESSIBILITY_PROPS,
  semanticsHook,
  type AccessibilityProps,
} from './accessibility.js';
import {
  layoutQueue,
  laidOut,
  requestFocus,
  requestFocusOnRender,
  schedulePostMutation,
} from './postMutation.js';
import {
  beginLayout,
  endLayout,
  inLayout,
  markNeedsLayout,
  requestLayout,
} from './layout.js';
import {
  DEFAULT_STYLE,
  LayoutBox,
  LF_LOADED,
  LF_TEXT,
  num,
  type LayoutStyle,
} from './layoutBox.js';
import {
  GEOMETRY_ACCESSORS,
  markBoth,
  ownStyle,
  STYLE_ACCESSORS,
} from './layoutProps.js';

export { enqueueDelete, onAfterLayout } from './postMutation.js';
export { withoutTransitions } from './transitionScope.js';

/**
 * The numeric props whose targets live in `ElementNode._targets`, by slot.
 * x, y, w and h keep theirs in `_lbox`.
 */
const TARGET_SLOT = Object.create(null) as Record<string, number>;

/** NaN-filled: a slot is set once the prop has a target. */
function newTargets(): Float64Array {
  return new Float64Array(TARGET_PROP_COUNT).fill(NaN);
}

/**
 * Records `value` as the target of `node`'s numeric prop `name`: what its
 * getter returns from now on, wherever a running animation has the backend.
 */
function setTarget(node: ElementNode, name: string, value: unknown): void {
  const b = node._lbox;
  switch (name) {
    case 'x':
      b.x = num(value);
      return;
    case 'y':
      b.y = num(value);
      return;
    case 'w':
    case 'width':
      b.w = num(value);
      return;
    case 'h':
    case 'height':
      b.h = num(value);
      return;
  }
  const slot = TARGET_SLOT[name];
  if (slot !== undefined) (node._targets ??= newTargets())[slot] = num(value);
}

/**
 * Gives `name` a target before an animation moves the backend: the value it
 * has now, unless one is already recorded. A run that does not land (a
 * loop, `stopMethod: 'reverse'`) leaves it there.
 */
function pinTarget(node: ElementNode, name: string): void {
  const b = node._lbox;
  const lng = node.lng as Record<string, unknown>;
  switch (name) {
    case 'x':
      if (b.x !== b.x) b.x = num(lng.x);
      return;
    case 'y':
      if (b.y !== b.y) b.y = num(lng.y);
      return;
    case 'w':
      if (b.w !== b.w) b.w = num(lng.w);
      return;
    case 'h':
      if (b.h !== b.h) b.h = num(lng.h);
      return;
  }
  const slot = TARGET_SLOT[name];
  if (slot === undefined) return;
  const t = (node._targets ??= newTargets());
  if (t[slot] !== t[slot]) t[slot] = num(lng[name]);
}

/**
 * render()'s positions and implicit sizes (anchors, filling the parent)
 * become the node's targets, never authored values.
 */
function snapshotTargets(
  node: ElementNode,
  props: { x?: unknown; y?: unknown; w?: unknown; h?: unknown },
) {
  const box = node._lbox;
  box.x = num(props.x);
  box.y = num(props.y);
  box.w = num(props.w);
  box.h = num(props.h);
}

/** Whether a run with these settings ends on its props' new values. */
const landsOnTarget = (settings: AnimationSettings) =>
  !settings.loop && settings.stopMethod !== 'reverse';

/**
 * `animate()`'s controller: the backend's run, which also keeps the node's
 * targets. Starting a run that lands makes its end values the targets;
 * stopping or restoring a run makes the values it left the backend at the
 * targets, since the props stay there.
 */
class NodeAnimation implements SceneAnimationController {
  constructor(
    private readonly node: ElementNode,
    private readonly run: SceneAnimationController,
    private readonly props: Partial<AnimateProps>,
    private readonly lands: boolean,
  ) {}
  get state() {
    return this.run.state;
  }
  get progress() {
    return this.run.progress;
  }
  get velocity() {
    return this.run.velocity;
  }
  start() {
    if (this.lands) {
      const props = this.props as Record<string, unknown>;
      for (const name in props) setTarget(this.node, name, props[name]);
    }
    this.run.start();
    return this;
  }
  stop() {
    const moving = this.run.state !== 'stopped';
    this.run.stop();
    if (moving) this.settle();
    return this;
  }
  pause() {
    this.run.pause();
    return this;
  }
  restore() {
    this.run.restore();
    this.settle();
    return this;
  }
  waitUntilStopped() {
    return this.run.waitUntilStopped();
  }
  private settle() {
    const lng = this.node.lng as Record<string, unknown>;
    for (const name in this.props) setTarget(this.node, name, lng[name]);
  }
}

/**
 * What `animate()` returns for a node that is not rendered: nothing animates,
 * and the run counts as already stopped, so `chain().start()` and any
 * `waitUntilStopped()` caller go on at once.
 */
const stoppedAnimation: SceneAnimationController = {
  state: 'stopped',
  progress: 0,
  velocity: 0,
  start: () => stoppedAnimation,
  stop: () => stoppedAnimation,
  pause: () => stoppedAnimation,
  restore: () => stoppedAnimation,
  waitUntilStopped: () => Promise.resolve(),
};
/**
 * What `animate()` returns when the motion policy lands its props (the app
 * turned animations off, Reduced Motion for props that move, inside
 * withoutTransitions): `start()` puts the props on their targets at once and
 * the run counts as stopped, so `chain().start()` and any
 * `waitUntilStopped()` caller go on. An animation that ends where it began
 * (a loop, `stopMethod: 'reverse'`) moves nothing.
 */
function landedAnimation(
  element: ElementNode,
  props: Partial<AnimateProps>,
  settings: AnimationSettings,
): SceneAnimationController {
  const node = element.lng as SceneNode;
  const lands = landsOnTarget(settings);
  const target = node as unknown as Record<string, unknown>;
  let before: Record<string, unknown> | undefined;
  const write = (values: Record<string, unknown>) => {
    for (const name in values) {
      const value = values[name];
      if (name !== 'shaderProps') {
        target[name] = value;
        setTarget(element, name, value);
      } else if (node.shader?.props) Object.assign(node.shader.props, value);
    }
  };
  const controller: SceneAnimationController = {
    state: 'stopped',
    progress: 0,
    velocity: 0,
    start() {
      if (lands) {
        if (before === undefined) {
          before = {};
          for (const name in props) {
            if (name === 'shaderProps') {
              const original: Record<string, unknown> = {};
              if (typeof props.shaderProps === 'object') {
                for (const key in props.shaderProps)
                  original[key] = node.shader?.props?.[key];
              }
              before[name] = original;
            } else before[name] = target[name];
          }
        }
        write(props);
      }
      return controller;
    },
    stop: () => controller,
    pause: () => controller,
    restore() {
      if (before !== undefined) write(before);
      return controller;
    },
    waitUntilStopped: () => Promise.resolve(),
  };
  return controller;
}
/**
 * What `animate()` returns when Reduced Motion splits a run: the props that
 * move land at `start()` and the fading ones run. The controller is the
 * run's, with the landed props written and restored alongside it.
 */
function splitAnimation(
  landed: SceneAnimationController,
  run: SceneAnimationController,
): SceneAnimationController {
  const controller: SceneAnimationController = {
    get state() {
      return run.state;
    },
    get progress() {
      return run.progress;
    },
    get velocity() {
      return run.velocity;
    },
    start() {
      landed.start();
      run.start();
      return controller;
    },
    stop() {
      run.stop();
      return controller;
    },
    pause() {
      run.pause();
      return controller;
    },
    restore() {
      run.restore();
      landed.restore();
      return controller;
    },
    waitUntilStopped: () => run.waitUntilStopped(),
  };
  return controller;
}

/** A text may exceed the box its parent reserved by this much, in design pixels. */
const TEXT_FIT_TOLERANCE = 1;

/**
 * Keep every text child inside the box its parent reserved for it. Text is
 * laid out at its natural width until it has been measured; a text that turns
 * out wider (or taller) than the room left in its parent is given that room
 * as `maxWidth`/`maxHeight`, so the line breaker wraps and cuts it instead of
 * the backend painting the glyphs past the parent's edge. Text already inside
 * a bound (`contain` or an explicit `maxWidth`) is the app's box and is left
 * alone; text that fits keeps no bound, as before.
 *
 * Returns true when a bound was written, so the caller relays the parent out:
 * a clamped text in a flex row takes less room and its siblings move.
 */
function constrainTextChildren(node: ElementNode): boolean {
  const children = node.children;
  if (children.length === 0) return false;
  const parentWidth = node.width || 0;
  const parentHeight = node.height || 0;
  if (!(parentWidth > 0)) return false;
  const [, paddingRight, paddingBottom] = paddingOf(node);
  let changed = false;
  for (let i = 0; i < children.length; i++) {
    const child = children[i]!;
    if (
      isElementText(child) &&
      constrainText(
        child,
        parentWidth,
        parentHeight,
        paddingRight,
        paddingBottom,
      )
    )
      changed = true;
  }
  return changed;
}

/** One text of constrainTextChildren, in a parent of this box and padding. */
function constrainText(
  child: ElementText,
  parentWidth: number,
  parentHeight: number,
  paddingRight: number,
  paddingBottom: number,
): boolean {
  const measured = child.lng as { w?: number; h?: number };
  const width = measured.w;
  const height = measured.h;
  if (!(typeof width === 'number' && width > 0)) return false;
  // A backend reports `contain: 'none'` when the app gave none. A bound the
  // app set is its own box; a bound this helper wrote is its to revise.
  const contain = child.contain;
  const containWidth = contain === 'width' || contain === 'both';
  const containHeight = contain === 'height' || contain === 'both';
  const appWidth =
    containWidth || (!!child.maxWidth && child.maxWidth !== child._fitWidth);
  const appHeight =
    containHeight ||
    (!!child.maxHeight && child.maxHeight !== child._fitHeight);
  // Alignment can place an oversized child at a negative offset (a centred
  // item wider than its line): the whole box is then the most it may take.
  const availableWidth =
    parentWidth -
    Math.max(0, child.x || 0) -
    paddingRight -
    (child.marginRight || 0);
  const availableHeight =
    parentHeight -
    Math.max(0, child.y || 0) -
    paddingBottom -
    (child.marginBottom || 0);
  let changed = false;
  if (
    appWidth === false &&
    availableWidth > 0 &&
    width > availableWidth + TEXT_FIT_TOLERANCE &&
    child.maxWidth !== availableWidth
  ) {
    child.maxWidth = availableWidth;
    child._fitWidth = availableWidth;
    changed = true;
  }
  if (
    appHeight === false &&
    availableHeight > 0 &&
    typeof height === 'number' &&
    height > availableHeight + TEXT_FIT_TOLERANCE &&
    child.maxHeight !== availableHeight
  ) {
    child.maxHeight = availableHeight;
    child._fitHeight = availableHeight;
    changed = true;
  }
  return changed;
}

/**
 * Removes the first `item` from `arr` in place, as `splice(index, 1)` did,
 * without the array of removed items splice returns. Returns its index, or
 * -1 when it is not there.
 */
function removeItem<T>(arr: T[], item: T): number {
  const index = arr.indexOf(item);
  if (index > -1) {
    const last = arr.length - 1;
    for (let i = index; i < last; i++) {
      arr[i] = arr[i + 1]!;
    }
    arr.pop();
  }
  return index;
}

// Text-default template, built once on first use.  Config.fontSettings is
// expected to be set at app startup and not change afterwards.
let _fontTemplate: Array<[string, any]> | undefined;
let _fontFamilyIdx = -1;
let _fontFamilyWithWeight: string | undefined;

function buildFontTemplate() {
  const tpl: Array<[string, any]> = [];
  const fs = Config.fontSettings;
  if (fs) {
    for (const key in fs) {
      if (key === 'fontFamily') {
        _fontFamilyIdx = tpl.length;
        _fontFamilyWithWeight = `${fs.fontFamily}${fs.fontWeight || ''}`;
      }
      tpl.push([key, fs[key]]);
    }
  }
  _fontTemplate = tpl;
}

const EFFECT_SHADER_KEYS = [
  'border',
  'borderTop',
  'borderRight',
  'borderBottom',
  'borderLeft',
  'shadow',
] as const satisfies ReadonlyArray<keyof StyleEffects>;

const hasOwnProperty = Object.prototype.hasOwnProperty;

// Handle individual border sides: transform width/w to bottom/left/right/top
const borderSideMap: Record<string, string> = {
  borderBottom: 'bottom',
  borderLeft: 'left',
  borderRight: 'right',
  borderTop: 'top',
};

// The shader prop each key of a style object writes, per style prefix
// (`border` + `width` → `border-w`, `borderTop` + `w` → `border-top`): built
// at a key's first write, so that a write builds no string.
const shaderPropNames: Record<string, Record<string, string> | undefined> =
  Object.create(null);

const parseAndAssignShaderProps = (
  prefix: string,
  obj: Record<string, unknown>,
  props: Record<string, unknown> = {},
) => {
  if (!obj) return;

  const side = borderSideMap[prefix];
  const actualPrefix = side ? 'border' : prefix;
  let names = shaderPropNames[prefix];
  if (names === undefined) {
    names = Object.create(null) as Record<string, string>;
    shaderPropNames[prefix] = names;
  }

  props[actualPrefix] = obj;
  // The object's own enumerable keys in order, as Object.entries gave them,
  // without its arrays and closure.
  for (const key in obj) {
    if (!hasOwnProperty.call(obj, key)) continue;
    let name = names[key];
    if (name === undefined) {
      let transformedKey = key === 'width' ? 'w' : key;

      // If border side and key is width/w, transform to side (bottom/left/right/top)
      if (side && transformedKey === 'w') {
        transformedKey = side;
      }

      name = actualPrefix + '-' + transformedKey;
      names[key] = name;
    }
    const value = obj[key];
    props[name] =
      typeof value === 'string' &&
      (key === 'color' || key === 'fill') &&
      value.startsWith('#')
        ? hexColor(value)
        : value;
  }
};

const assignEffects = (v: StyleEffects, props: Record<string, unknown>) => {
  if (v.rounded != null) {
    props.radius = typeof v.rounded === 'object' ? v.rounded.radius : v.rounded;
  }
  if (v.borderRadius) props.radius = v.borderRadius;
  for (const k of EFFECT_SHADER_KEYS) {
    if (v[k]) {
      parseAndAssignShaderProps(k, v[k] as Record<string, unknown>, props);
    }
  }
};

const assignShaderProp = (
  key: string,
  value: unknown,
  props: Record<string, unknown>,
) => {
  if (key === 'rounded' || typeof value === 'number') {
    props.radius = value;
  } else {
    parseAndAssignShaderProps(key, value as Record<string, unknown>, props);
  }
};

/**
 * A gradient's props with the node's corner radius. A gradient is the node's
 * shader, so it rounds the node's corners itself: the backend's gradient
 * takes `radius` as the rounded shaders do. A `radius` the gradient's own
 * props carry is kept.
 */
const gradientProps = (props: unknown, radius: unknown): IRendererShaderProps =>
  (radius == null ||
  props == null ||
  (props as { radius?: unknown }).radius !== undefined
    ? props
    : { ...(props as object), radius }) as IRendererShaderProps;

// The shader types convertToShader makes, by feature bits.
const BORDER_FEATURE = 1;
const SHADOW_FEATURE = 2;
const ROUNDED_SHADER_TYPES = [
  'rounded',
  'roundedWithBorder',
  'roundedWithShadow',
  'roundedWithBorderWithShadow',
];

const BORDER_WIDTH_KEYS = [
  'border-w',
  'border-top',
  'border-right',
  'border-bottom',
  'border-left',
];

// Whether a border width is above 0: read from `change` where it has the
// key, else from `props`. A border of width 0 needs no border shader.
const hasBorderWidth = (
  props: Record<string, unknown>,
  change?: Record<string, unknown>,
) => {
  for (const key of BORDER_WIDTH_KEYS) {
    const w = change !== undefined && key in change ? change[key] : props[key];
    if (isArray(w)) {
      for (let i = 0; i < w.length; i++) if (w[i] > 0) return true;
    } else if ((w as number) > 0) {
      return true;
    }
  }
  return false;
};

export function convertToShader(
  node: ElementNode,
  v: StyleEffects,
): SceneShader {
  const props = v as Record<string, unknown>;
  const features =
    (hasBorderWidth(props) ? BORDER_FEATURE : 0) |
    (props.shadow ? SHADOW_FEATURE : 0);
  node._shaderProps = props;
  node._shaderFeatures = features;
  return renderer.createShader(
    ROUNDED_SHADER_TYPES[features]!,
    props,
  ) as SceneShader;
}

function getPropertyAlias(name: string) {
  if (name === 'w') return 'width';
  if (name === 'h') return 'height';
  return name;
}

const LightningRendererNumberProps = [
  'alpha',
  'color',
  'colorTop',
  'colorRight',
  'colorLeft',
  'colorBottom',
  'colorTl',
  'colorTr',
  'colorBl',
  'colorBr',
  'fontSize',
  'lineHeight',
  'mount',
  'mountX',
  'mountY',
  'pivot',
  'pivotX',
  'pivotY',
  'rotation',
  'scale',
  'scaleX',
  'scaleY',
  'translateX',
  'translateY',
  'zIndex',
] as const;
const TARGET_PROP_COUNT = LightningRendererNumberProps.length;

type ImmediateProp =
  | (typeof LightningRendererNumberProps)[number]
  | 'x'
  | 'y'
  | 'w'
  | 'h'
  | 'width'
  | 'height';
// Setters run synchronously. Keep the scope local to the element, including
// any related props written by the same setter, such as an aspect ratio.
let immediateNode: ElementNode | undefined;

const LightningRendererNonAnimatingProps = [
  'absX',
  'absY',
  'atlasGroup',
  'clipping',
  'contain',
  'componentName',
  'componentLocation',
  'data',
  'destroyed',
  'fallbackSrc',
  'forceLoad',
  'fontStretch',
  'fontStyle',
  'group',
  'ignoreParentAlpha',
  'imageType',
  'letterSpacing',
  'maxLines',
  'offsetY',
  'overflowSuffix',
  'placeholderColor',
  'placeholderSrc',
  'preventCleanup',
  'srcHeight',
  'srcWidth',
  'srcX',
  'srcY',
  'textAlign',
  'textBaseline',
  'texture',
  'textureOptions',
  'textRendererOverride',
  'verticalAlign',
  'wordBreak',
];

declare global {
  interface HTMLElement {
    /** Assigned for development, to quickly get ElementNode from selected HTMLElement */
    element?: ElementNode;
  }
}

initClickInspector();

export type {
  SceneTextGeometry as TextGeometry,
  SceneTextGeometryLine as TextGeometryLine,
} from '@solid-multiplatform/renderer/contracts';

/** `ElementNode.lng` before the node is rendered: the props to create it with. */
type PendingNodeProps = Partial<ElementNode> & { shader?: any };

export type RendererNode = AddColorString<
  Partial<
    NewOmit<
      INode,
      'parent' | 'shader' | 'src' | 'children' | 'id' | 'removeChild'
    >
  >
>;
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export interface ElementNode
  extends RendererNode, FocusNode, AccessibilityProps {
  [key: string]: unknown;

  /** @internal authored geometry and the targets of x/y/w/h (layoutBox.ts) */
  _lbox: LayoutBox;
  /** @internal flex and box-model inputs; the shared default until the first write */
  _lstyle: LayoutStyle;
  /** @internal targets of the other numeric props, from the first animated write */
  _targets: Float64Array | null;
  // Properties
  /** @internal for managing series of insertions and deletions */
  _queueDelete?: number;
  _animationQueue?:
    | Array<{
        props: Partial<AnimateProps>;
        animationSettings?: AnimationSettings;
      }>
    | undefined;
  _animationQueueSettings?: AnimationSettings;
  _animationRunning?: boolean;
  /** Per prop, the latest transition run that may report `onAnimation.stopped`. */
  _animationRuns?: Record<string, number>;
  _animationSettings?: AnimationSettings;
  _aspectRatio?: number;
  /** The accessibility props set on this node. */
  _a11y?: AccessibilityProps;
  /** What `hidden` was last set to; alpha alone does not say (a fade). */
  _hidden?: boolean;
  /**
   * True while the colour is the one this node chose itself (transparent
   * without a `src`, white with one), not one the app wrote: only then does
   * a `src` change switch it.
   */
  _autoColor?: boolean;
  _autofocus?: any;
  _containsFlexGrow?: boolean | null;
  /** Main-axis size flex grow/shrink last wrote to this child, and its own size before that. */
  _flexSized?: number;
  _flexBase?: number;
  /** A bound constrainTextChildren wrote (not the app's), so it may be revised. */
  _fitWidth?: number;
  _fitHeight?: number;
  _hasRenderedChildren?: boolean;
  _effects?: Record<string, any>;
  /** The props of a shader convertToShader made, kept to swap its type. */
  _shaderProps?: Record<string, unknown>;
  /** That shader's ROUNDED_SHADER_TYPES index: border 1, shadow 2. */
  _shaderFeatures?: number;
  _fontFamily?: string;
  _id: string | undefined;
  _parent: ElementNode | undefined;
  _rendererProps?: any;
  _states?: States;
  _style?: Styles;
  _theme?: Styles;
  _lastAnyKeyPressTime?: number;
  _type: 'element' | 'textNode';
  _undoStyles?: string[];
  _onLayout?: (this: ElementNode, target: ElementNode) => void;
  _requiresLayout: boolean;
  /**
   * @internal Whether the node is on the focus path, whether or not its focus
   * is drawn: what `hasFocus()` reads. The focus manager keeps it.
   */
  _inFocusPath: boolean;
  /**
   * @internal The node's exit is running (a `Presence`): it is still drawn, but
   * focus, arrows, Tab and the pointer treat it as gone.
   */
  _leaving: boolean;
  autosize?: boolean;
  /**
   * Optional component name for inspector / dev tooling — emitted by the
   * Babel devtools plugin (see `devtools/jsx-locator.js`).
   */
  componentName?: string;
  /**
   * Optional source-location string for inspector / dev tooling — emitted by
   * the Babel devtools plugin.
   */
  componentLocation?: string;
  /**
   * The distance from the bottom edge of the parent element.
   * When `bottom` is set, `mountY` is automatically set to 1.
   *
   * @see docs/flow/layout.md
   */
  bottom?: number;
  /**
   * An array of child `ElementNode` or `ElementText` nodes.
   */
  children: Array<ElementNode | ElementText>;
  /**
   * Enable debug logging for this specific node.
   */
  debug?: boolean;
  /**
   * Specifies how much a flex item should grow relative to the rest of the flex items.
   *
   * @see docs/flow/layout.md
   */
  flexGrow?: number;
  /**
   * Specifies whether flex items are forced onto one line or can wrap onto multiple lines.
   *
   * @see docs/flow/layout.md
   */
  flexWrap?: 'nowrap' | 'wrap' | 'wrap-reverse';
  /**
   * Determines if an element is a flex item. If set to `false`, the element will be ignored by the flexbox layout.
   * @default false
   */
  flexItem?: boolean;
  /**
   * Specifies the order of a flex item relative to the rest of the flex items.
   *
   * @see docs/flow/layout.md
   */
  flexOrder?: number;
  /**
   * Defines the ability for a flex item to shrink if necessary.
   * Defaults to 0 since existing legacy implementations did not shrink layout boxes.
   * Only available in NEW flex layout.
   */
  flexShrink?: number;
  /**
   * Defines the default size of an element before the remaining space is distributed.
   * Only available in NEW flex layout.
   */
  flexBasis?: number | string;
  /**
   * Forwards focus to a child element. It can be a numeric index of the child or a handler function.
   *
   * @see docs/essentials/focus.md
   */
  forwardFocus?: number | ForwardFocusHandler;
  /**
   * If `true`, the states of this node will be propagated to its children.
   *
   * @see docs/essentials/states.md
   */
  forwardStates?: boolean;
  /**
   * The backend's node once rendered (see the scene contract); before that, a
   * plain bag of the props to create it with.
   */
  lng: SceneNode | SceneTextNode | PendingNodeProps;
  /**
   * A reference to the `ElementNode` instance. Can be an object or a callback function.
   */
  ref?: ElementNode | ((node: ElementNode) => void) | undefined;
  /**
   * A boolean indicating whether the node has been rendered.
   */
  rendered: boolean;
  /**
   * The main renderer instance.
   */
  renderer?: RendererMain;
  /**
   * The distance from the right edge of the parent element.
   * When `right` is set, `mountX` is automatically set to 1.
   *
   * @see docs/flow/layout.md
   */
  right?: number;
  /**
   * The index of the currently selected child element, used for focus management for Column and Row components.
   */
  selected?: number;
  /**
   * The width of the element before flexbox layout is applied. Used internally for layout calculations.
   */
  preFlexwidth?: number;
  /**
   * The height of the element before flexbox layout is applied. Used internally for layout calculations.
   */
  preFlexheight?: number;
  /**
   * The text content of a text node.
   */
  text?: string;
  /**
   * Aligns flex items along the cross axis of the current line of the flex container.
   *
   * @see docs/flow/layout.md
   */
  alignItems?: 'flexStart' | 'flexEnd' | 'center';
  /**
   * Aligns a flex item along the cross axis, overriding the `alignItems` value of the flex container.
   *
   * @see docs/flow/layout.md
   */
  alignSelf?: 'flexStart' | 'flexEnd' | 'center';
  /**
   * The border style for all sides of the element. Takes an object with width and color properties.
   *
   * @see docs/essentials/effects.md
   */
  border?: BorderStyle;
  /**
   * The border style for the bottom side of the element.
   *
   * @see docs/essentials/effects.md
   */
  borderBottom?: SingleBorderStyle;
  /**
   * The border style for the left side of the element.
   *
   * @see docs/essentials/effects.md
   */
  borderLeft?: SingleBorderStyle;
  /**
   * The radius of the element's corners.
   *
   * @see docs/essentials/effects.md
   */
  borderRadius?: BorderRadius;
  /**
   * The border style for the right side of the element.
   *
   * @see docs/essentials/effects.md
   */
  borderRight?: SingleBorderStyle;
  /**
   * The border style for the top side of the element.
   *
   * @see docs/essentials/effects.md
   */
  borderTop?: SingleBorderStyle;
  /**
   * A shorthand to set both `centerX` and `centerY` to true.
   *
   * @see docs/flow/layout.md
   */
  center?: boolean;
  /**
   * If `true`, centers the element horizontally within its parent.
   *
   * @see docs/flow/layout.md
   */
  centerX?: boolean;
  /**
   * If `true`, centers the element vertically within its parent.
   *
   * @see docs/flow/layout.md
   */
  centerY?: boolean;
  /**
   * Specifies the direction of the flex items.
   *
   * @see docs/flow/layout.md
   */
  direction?: 'ltr' | 'rtl';
  /**
   * Defines how the flex container's size is determined. 'contain' allows it to grow with its content, 'fixed' keeps it at its specified size.
   *
   * @see docs/flow/layout.md
   */
  flexBoundary?: 'contain' | 'fixed';
  /**
   * Defines how the flex container's cross-axis size is determined. 'fixed' keeps it at its specified size. Default is 'contain'.
   *
   * @see docs/flow/layout.md
   */
  flexCrossBoundary?: 'fixed'; // default is contain
  /**
   * Specifies the direction of the main axis for flex items.
   *
   * @see docs/flow/layout.md
   */
  flexDirection?: 'row' | 'column' | 'row-reverse' | 'column-reverse';
  /**
   * The gap between flex items.
   *
   * @see docs/flow/layout.md
   */
  gap?: number;
  /**
   * The gap between flex rows.
   *
   * @see docs/flow/layout.md
   */
  rowGap?: number;
  /**
   * The gap between flex columns.
   *
   * @see docs/flow/layout.md
   */
  columnGap?: number;
  /**
   * Defines the alignment of flex items along the main axis.
   *
   * @see docs/flow/layout.md
   */
  justifyContent?:
    | 'flexStart'
    | 'flexEnd'
    | 'center'
    | 'spaceBetween'
    | 'spaceAround'
    | 'spaceEvenly';
  /**
   * Applies a linear gradient effect to the element.
   *
   * @see docs/essentials/effects.md
   */
  linearGradient?: LinearGradientProps;
  /**
   * Applies a radial gradient effect to the element.
   *
   * @see docs/essentials/effects.md
   */
  radialGradient?: RadialGradientProps;
  /**
   * The margin on the bottom side of the element for a flexItem.
   *
   * @see docs/flow/layout.md
   */
  marginBottom?: number;
  /**
   * The margin on the left side of the element for a flexItem.
   *
   * @see docs/flow/layout.md
   */
  marginLeft?: number;
  /**
   * The margin on the right side of the element for a flexItem.
   *
   * @see docs/flow/layout.md
   */
  marginRight?: number;
  /**
   * The margin on the top side of the element for a flexItem.
   *
   * @see docs/flow/layout.md
   */
  marginTop?: number;
  /**
   * The padding on all sides of the flex element, or an array defining [Top, Right, Bottom, Left] padding.
   *
   * @see docs/flow/layout.md
   */
  padding?:
    | number
    | [number, number]
    | [number, number, number]
    | [number, number, number, number];
  /**
   * The margin on all sides of the flex element, or an array defining [Top, Right, Bottom, Left] margins.
   *
   * @see docs/flow/layout.md
   */
  margin?:
    | number
    | [number, number]
    | [number, number, number]
    | [number, number, number, number];
  /**
   * The x-coordinate of the element's position.
   *
   * @see docs/flow/layout.md
   */
  x: number;
  /**
   * The y-coordinate of the element's position.
   *
   * @see docs/flow/layout.md
   */
  y: number;
  /**
   * Throttles key press events by the specified number of milliseconds.
   *
   * @see docs/primitives/useFocusManager.md
   */
  throttleInput?: number;
  /**
   * The width of the element.
   *
   * @see docs/flow/layout.md
   */
  w: number;
  /**
   * The height of the element.
   *
   * @see docs/flow/layout.md
   */
  h: number;
  /**
   * The maximum width of the element.
   */
  maxWidth?: number;
  /**
   * The maximum height of the element.
   */
  maxHeight?: number;
  /**
   * The minimum width of the element.
   */
  minWidth?: number;
  /**
   * The minimum height of the element.
   */
  minHeight?: number;
  /**
   * The z-index of the element, which affects its stacking order.
   *
   * @see docs/flow/layout.md
   */
  zIndex?: number;
  /**
   * Defines transitions for animatable properties.
   *
   * @see docs/essentials/transitions.md
   */
  transition?:
    | Record<string, AnimationSettings | undefined | true | false>
    | true
    | false;
  /**
   * Optional handlers for animation events.
   *
   * Available animation events:
   * - 'animating': Fired when the animation starts.
   * - 'stopped': Fired (via setTimeout for the animation duration) when the animation completes.
   *
   * Each event handler is optional and maps to a corresponding event.
   *
   * @see docs/essentials/transitions.md
   */
  onAnimation?: Partial<Record<AnimationEvents, AnimationEventHandler>>;
  /** Optional handler for when the element is created and rendered.
   *
   * @see docs/flow/ondestroy.md
   */
  onCreate?: (this: ElementNode, el: ElementNode) => void;
  /**
   * Optional handler for when the element is destroyed.
   * It can return a promise to wait for the cleanup to finish before the element is destroyed.
   *
   * @see docs/flow/ondestroy.md
   */
  onDestroy?: (this: ElementNode, el: ElementNode) => Promise<void> | void;
  /**
   * Optional handlers for when the element is rendered—after creation and when switching parents.
   *
   * @see docs/primitives/KeepAlive.md
   */
  onRender?: (this: ElementNode, el: ElementNode) => void;
  /**
   * Optional handlers for when the element is removed from a parent element.
   *
   * @see docs/primitives/KeepAlive.md
   */
  onRemove?: (this: ElementNode, el: ElementNode) => void;
  /**
   * Listen to Events coming from the renderer
   * @param NodeEvents
   *
   * Available events:
   * - 'loaded'
   * - 'failed'
   * - 'freed'
   * - 'inViewport'
   * - 'outOfViewport'
   *
   * @typedef {'loaded' | 'failed' | 'freed' | 'inViewport' | 'outOfViewport'} NodeEvents
   *
   * @param {Partial<Record<NodeEvents, EventHandler>>} events - An object where the keys are event names from NodeEvents and the values are the respective event handlers.
   * @returns {void}
   *
   * @see docs/essentials/events.md
   */
  onEvent?: OnEvent;

  /**
   * Called when a pointer clicks or taps the element, with where in scene
   * coordinates. It replaces the default for a click, which is to focus the
   * element and press Enter on it (`onEnter`).
   */
  onMouseClick?: (
    this: ElementNode,
    event: ScenePoint,
    node: ElementNode,
  ) => void;
  /** Called once a press has stayed on the element for the hold time. */
  onPointerHold?: (this: ElementNode, node: ElementNode) => void;
  /**
   * Called while a press that started on the element moves: `start` once it
   * has left the tap slop, then `move`, then `end` or `cancel`. A drag is not
   * a click. `createScrollEngine`'s `drag` follows it. Returning `false`
   * from `start` declines the drag: it is offered to the next element out
   * on the same axis, and with none the press stays a press.
   */
  onPointerDrag?: (
    this: ElementNode,
    phase: 'start' | 'move' | 'end' | 'cancel',
    point: ScenePoint,
    origin: ScenePoint,
    node: ElementNode,
  ) => boolean | void;
  /**
   * The axis of the drags `onPointerDrag` takes: a press goes to the nearest
   * element whose axis is the one it moved along when it left the slop (the
   * larger of its two displacements; a tie is horizontal), or `'both'`.
   * Defaults to `'both'`.
   */
  dragAxis?: 'x' | 'y' | 'both';
  /**
   * Milliseconds a touch or pen press on anything inside this element waits
   * before it shows the pressed state, as content inside a scroll view does:
   * the press may start a scroll. The largest delay on the way out applies.
   */
  pointerPressDelay?: number;
  /**
   * Called for a wheel or trackpad scroll over the element or anything inside
   * it, innermost handler first. Returning `false` passes the scroll on to
   * the next handler out. The element that takes the first event of a wheel
   * gesture keeps the rest of it, until 1500 ms pass without a wheel event
   * it did not return `false` from, or the pointer leaves it.
   */
  onPointerScroll?: (
    this: ElementNode,
    event: { deltaX: number; deltaY: number },
    node: ElementNode,
  ) => boolean | void;
  /**
   * Called for every press on the element or anything inside it, before
   * anything else sees the press, outermost element first; `node` is the
   * element pressed. Return `true` to catch the press: it shows no pressed
   * state, holds nothing and activates nothing, and a drag from it still
   * goes to whatever takes drags there. A scroller catches a press that
   * lands on its moving content.
   */
  onPointerDownCapture?: (
    this: ElementNode,
    point: ScenePoint,
    node: ElementNode,
  ) => boolean | void;
  /**
   * A caught press ended (lifted, cancelled, or its drag ended): called on
   * the same elements as `onPointerDownCapture`, outermost first. A scroller
   * lets go of content it stopped and did not drag.
   */
  onPointerUpCapture?: (
    this: ElementNode,
    point: ScenePoint,
    node: ElementNode,
  ) => void;

  /**
   * The individual padding on each side of an element, acting as an override to the `padding` array property.
   * `paddingTop`, `paddingRight`, `paddingBottom`, `paddingLeft`.
   * Only in the new flex engine.
   *
   * @see docs/flow/layout.md
   */
  paddingTop?: number;
  paddingRight?: number;
  paddingBottom?: number;
  paddingLeft?: number;
  /**
   * Defines the order in which state styles are applied for this element.
   * Overrides the global `Config.stateOrder`.
   */
  stateOrder?: DollarString[];
}

/** A position in scene coordinates, and when a pointer was there. */
export interface ScenePoint {
  x: number;
  y: number;
  /**
   * When the pointer was here, in ms: the host's event time if the press's
   * down carried one, else when the scene received the event (`synthetic`).
   * One press never mixes the two.
   */
  time?: number;
  /** `time` is when the scene received the event, not the host's event time. */
  synthetic?: boolean;
  /** What the pointer is; `undefined` when the host does not say. */
  pointerType?: 'mouse' | 'touch' | 'pen';
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class ElementNode {
  constructor(name: string) {
    const isText = name === 'text';
    this._type = isText ? NodeType.TextNode : NodeType.Element;
    this.rendered = false;
    this._lbox = new LayoutBox(isText ? LF_TEXT : 0);
    this._lstyle = DEFAULT_STYLE;
    this._targets = null;
    // initialize lng with standard properties for v8 optimization
    this.lng = {
      w: undefined,
      h: undefined,
      x: undefined,
      y: undefined,
      alpha: undefined,
      color: undefined,
      shader: undefined,
      clipping: undefined,
      text: undefined,
      ignoreParentAlpha: undefined,
      placeholderColor: undefined,
    };
    this.children = [];

    // Initialize lazy underscore fields explicitly in a fixed order.  This
    // gives every ElementNode the same hidden class on construction; later
    // assignments transition predictably instead of forking shapes by
    // first-touch order.
    this._queueDelete = undefined;
    this._animationQueue = undefined;
    this._animationQueueSettings = undefined;
    this._animationRunning = undefined;
    this._animationRuns = undefined;
    this._animationSettings = undefined;
    this._aspectRatio = undefined;
    this._a11y = undefined;
    this._hidden = undefined;
    this._autoColor = undefined;
    this._autofocus = undefined;
    this._calcWidth = undefined;
    this._calcHeight = undefined;
    this._containsFlexGrow = undefined;
    this._flexSized = undefined;
    this._flexBase = undefined;
    this.preFlexwidth = undefined;
    this.preFlexheight = undefined;
    this._hasRenderedChildren = undefined;
    this._effects = undefined;
    this._shaderProps = undefined;
    this._shaderFeatures = undefined;
    this._fontFamily = undefined;
    this._fontWeight = undefined;
    this._id = undefined;
    this._parent = undefined;
    this._states = undefined;
    this._style = undefined;
    this._theme = undefined;
    this._fitWidth = undefined;
    this._fitHeight = undefined;
    this._lastAnyKeyPressTime = undefined;
    this._undoStyles = undefined;
    this._onLayout = undefined;
    this._requiresLayout = false;
    this._inFocusPath = false;
    this._leaving = false;
  }

  get effects(): StyleEffects | undefined {
    return this.lng.shader;
  }

  /**
   * Commit a built shader-props target back to `this.lng.shader`. When the
   * node is already rendered we either convert the props into a real shader
   * (first time) or self-assign so the DOM renderer's setter reapplies style;
   * pre-render we just attach the bag for the upcoming `render()`.
   */
  _writeShaderTarget(target: unknown) {
    if (this.rendered) {
      if (!this.lng.shader) {
        this.lng.shader = Config.convertToShader(this, target as StyleEffects);
      } else {
        // Re-assign so backends that compute styles from shader props (such as
        // DOM) reapply on mutation; WebGL, Canvas and Roku no-op on identity.
        // eslint-disable-next-line no-self-assign
        this.lng.shader = this.lng.shader;
      }
    } else if (this.lng.shader?.props !== target) {
      // A shader built before render (a gradient) took the write on its own
      // props: putting that bag in its place would drop the shader.
      this.lng.shader = target;
    }
  }

  /**
   * Swap a shader convertToShader made when its border width moves to or
   * from 0. For an animated write, `change` holds what animates: a border
   * it adds is swapped in before the animation reads its start values, one
   * it removes stays until the animation stops.
   */
  _syncShaderType(change?: Record<string, unknown>) {
    const props = this._shaderProps;
    if (props === undefined || !this.lng.shader) return;
    const features = this._shaderFeatures!;
    let next = features & SHADOW_FEATURE;
    if (hasBorderWidth(props, change)) next |= BORDER_FEATURE;
    else if (change !== undefined) next |= features & BORDER_FEATURE;
    if (next === features) return;
    this._shaderFeatures = next;
    this.lng.shader = renderer.createShader(
      ROUNDED_SHADER_TYPES[next]!,
      props,
    ) as SceneShader;
  }

  set effects(v: StyleEffects) {
    if (!SHADERS_ENABLED) return;
    // A gradient is its own shader kind, as the gradient node props set it.
    const gradient = v.linearGradient
      ? 'linearGradient'
      : v.radialGradient
        ? 'radialGradient'
        : undefined;
    if (gradient !== undefined) {
      const rounded =
        typeof v.rounded === 'object' ? v.rounded.radius : v.rounded;
      this.shader = [
        gradient,
        gradientProps(v[gradient], v.borderRadius || rounded),
      ];
      return;
    }
    let target = this.lng.shader || {};
    if (this.lng.shader?.props) {
      target = this.lng.shader.props;
    }
    assignEffects(v, target);

    const props = this._shaderProps;
    if (props !== undefined) {
      if (props !== target) assignEffects(v, props);
      this._syncShaderType();
    }

    this._writeShaderTarget(target);
  }

  set id(id: string) {
    this._id = id;
    if (Config.rendererOptions?.inspector) {
      this.data = { ...this.data, testId: id };
    }
  }

  get id(): string | undefined {
    return this._id;
  }

  get parent() {
    return this._parent;
  }

  set parent(p) {
    this._parent = p;
    if (this.rendered && p?.rendered) {
      this.lng.parent = (p.lng as SceneNode) ?? null;
    }
  }

  /**
   * `h`. A text reads its `maxHeight` when it has one, its bound before it
   * is measured.
   */
  get height(): number {
    return (this._lbox.flags & LF_TEXT) !== 0
      ? (this.maxHeight as number) || this.h
      : this.h;
  }

  set height(h: number) {
    this.h = h;
    if (this._aspectRatio && !this.w) this.w = h * this._aspectRatio;
  }

  /**
   * `w`. A text reads its `maxWidth` when it has one, its bound before it
   * is measured.
   */
  get width(): number {
    return (this._lbox.flags & LF_TEXT) !== 0
      ? (this.maxWidth as number) || this.w
      : this.w;
  }

  /**
   * Width/height ratio. When only one dimension is provided, the other is
   * derived from it. Providing both overrides the ratio. Mirrors CSS
   * `aspect-ratio` and Flutter's `AspectRatio`.
   */
  set aspectRatio(ratio: number | undefined) {
    if (ratio !== undefined && (!Number.isFinite(ratio) || ratio <= 0)) {
      return;
    }
    if (ratio !== this._aspectRatio) {
      this._aspectRatio = ratio;
      ownStyle(this).aspect = num(ratio);
      markBoth(this);
    }
    if (this._aspectRatio) {
      if (this.w && !this.h) this.h = this.w / this._aspectRatio;
      else if (this.h && !this.w) this.w = this.h * this._aspectRatio;
    }
  }

  get aspectRatio(): number | undefined {
    return this._aspectRatio;
  }

  set width(w: number) {
    this.w = w;
    if (this._aspectRatio && !this.h) this.h = w / this._aspectRatio;
  }

  set fontWeight(v) {
    if (this._fontWeight === v) {
      return;
    }

    this._fontWeight = v;
    this._writeFontFamily();
  }

  get fontWeight() {
    return this._fontWeight;
  }

  set fontFamily(v) {
    this._fontFamily = v;
    this._writeFontFamily();
  }

  get fontFamily() {
    return this._fontFamily;
  }

  /**
   * The renderer's family name from `fontFamily` and `fontWeight`, resolved
   * in one place so either JSX order gives the same name (B17).
   */
  _writeFontFamily() {
    const weight = this._fontWeight as number | string | undefined;
    if (weight === undefined) {
      // No family of its own: before render, undefined lets render's font
      // template fill it in; after render, write what the template gave
      // (Config.fontSettings' family and weight, read at the first text
      // render), not undefined, which the renderer takes as its default.
      const family = this._fontFamily;
      (this.lng as ElementNode).fontFamily =
        family === undefined && this.rendered ? _fontFamilyWithWeight : family;
      return;
    }
    const alias = Config.fontWeightAlias;
    const aliased =
      alias !== undefined && alias !== null
        ? (alias[weight] as number | string | undefined)
        : undefined;
    (this.lng as ElementNode).fontFamily =
      `${this._fontFamily || Config.fontSettings?.fontFamily}${aliased ?? weight}`;
  }

  /** Keep the backend's equal-z paint order aligned with the universal JSX child list.
   * Text placeholders occupy logical slots but have no native draw node. */
  private placeRenderedChild(node: ElementNode, nextIndex: number) {
    const parent = this.lng as SceneNode;
    let anchor: SceneNode | null = null;
    for (let i = nextIndex; i < this.children.length; i++) {
      const sibling = this.children[i]!;
      if (isElementNode(sibling) && sibling.rendered) {
        const native = sibling.lng as SceneNode;
        if (native.parent === parent) {
          anchor = native;
          break;
        }
      }
    }
    parent.insertBefore(node.lng as SceneNode, anchor);
  }

  insertChild(
    node: ElementNode | ElementText | TextNode,
    beforeNode?: ElementNode | ElementText | TextNode | null,
  ) {
    const movingHere = node.parent === this;
    // always remove nodes if they have a parent - for back swap of node
    // this will then put the node at the end of the array when re-added
    if (node.parent) {
      node.parent.removeChild(node);

      // We're inserting a node thats been rendered into a node that hasn't been
      if (!this.rendered) {
        this._hasRenderedChildren = true;
      }
    }

    node.parent = this;

    if (beforeNode) {
      // SolidJS can move nodes around in the children array.
      // We need to insert following DOM insertBefore which moves elements.
      const children = this.children;
      removeItem(children, node as ElementNode);
      const index = children.indexOf(beforeNode as ElementNode);
      if (index > -1) {
        // In front of beforeNode, the rest moved up one: splice(index, 0,
        // node) without its argument list and result array.
        for (let i = children.length; i > index; i--) {
          children[i] = children[i - 1]!;
        }
        children[index] = node as ElementNode;
        if (this.rendered && isElementNode(node)) {
          node.render(true);
          this.placeRenderedChild(node, index + 1);
          if (semanticsHook !== undefined) semanticsHook(node);
        }
        return;
      }
    }

    this.children.push(node as ElementNode);
    if (this.rendered && isElementNode(node)) {
      node.render(true);
      if (movingHere) this.placeRenderedChild(node, this.children.length);
      if (semanticsHook !== undefined) semanticsHook(node);
    }
  }

  removeChild(node: ElementNode | ElementText | TextNode) {
    if (removeItem(this.children, node as ElementNode) > -1) {
      if (isElementNode(node)) {
        if (node.onRemove) node.onRemove.call(node, node);
        if (semanticsHook !== undefined && this.rendered) semanticsHook(node);
      }

      markNeedsLayout(this);
    }
  }

  get selectedNode(): ElementNode | undefined {
    const selectedIndex = this.selected || 0;

    for (let i = selectedIndex; i < this.children.length; i++) {
      const element = this.children[i];
      if (isElementNode(element)) {
        this.selected = i;
        return element;
      }
    }

    return undefined;
  }

  set shader(
    shaderProps: SceneShader | [kind: string, props: IRendererShaderProps],
  ) {
    this._shaderProps = undefined;
    this.lng.shader = isArray(shaderProps)
      ? renderer.createShader(...shaderProps)
      : shaderProps;
  }

  /** Renderer's current viewport classification for this element. */
  get renderState(): RendererNode['renderState'] {
    return this.lng.renderState as RendererNode['renderState'];
  }

  /** Write a numeric prop through its setter, without starting a transition. */
  setImmediate(name: ImmediateProp, value: number): void {
    const previous = immediateNode;
    immediateNode = this;
    try {
      this[name] = value;
    } finally {
      immediateNode = previous;
    }
  }

  /**
   * Moves x or y by `delta` at once from where the backend has it now, mid-run
   * too, and makes that the target, without starting a transition. The getter
   * reads a run's target, so a Virtual window shift uses this to keep what is
   * drawn in place. Where the backend keeps a run's start value until it stops
   * (the Roku compositor), it moves from that.
   */
  shiftImmediate(name: 'x' | 'y', delta: number): void {
    this.setImmediate(name, ((this.lng as SceneNode)[name] || 0) + delta);
  }

  _sendToLightningAnimatable(name: string, value: number) {
    const transition = this.transition;
    if (this.rendered && transition && immediateNode !== this) {
      const setting =
        transition === true
          ? true
          : transition[name] || transition[getPropertyAlias(name)];
      // `true` animates with the node's settings, else the standard token.
      const settings = setting
        ? planProp(name, setting === true ? this.animationSettings : setting)
        : null;
      if (settings !== null) {
        // The first animated write: from now on the getter reads the target,
        // not the backend's value on its way there.
        if (this._targets === null) {
          const slot = TARGET_SLOT[name];
          if (slot !== undefined) (this._targets = newTargets())[slot] = value;
        }
        const result = (this.lng as SceneNode).animateProp(
          name,
          value,
          settings,
        );
        this._fireAnimationEvents(name, value, result);
        return result;
      }
    }

    (this.lng as Record<string, unknown>)[name] = value;
  }

  _fireAnimationEvents(
    name: string,
    value: number,
    controller: SceneAnimationController,
  ) {
    if (!this.onAnimation) return;
    const { animating, stopped } = this.onAnimation;
    if (animating) {
      animating.call(this, name, value);
    }
    if (stopped) {
      // A later transition of the same prop retargets or replaces this run;
      // only the latest one reports `stopped`.
      const runs = (this._animationRuns ??= {});
      const run = (runs[name] = (runs[name] ?? 0) + 1);
      void controller.waitUntilStopped().then(() => {
        if (runs[name] === run) stopped.call(this, name, value);
      });
    }
  }

  animate(
    props: Partial<AnimateProps>,
    animationSettings?: AnimationSettings,
  ): SceneAnimationController {
    if (!this.rendered) {
      if (isDev) console.log('NOT RENDERED! CANNOT ANIMATE');
      return stoppedAnimation;
    }
    const settings = animationSettings || this.animationSettings;
    // The motion policy decides what runs and what lands.
    const plan = planRun(props, settings);
    const { land, run } = plan;
    const runSettings = plan.settings;
    if (run === null) return landedAnimation(this, props, settings);
    // Reads return targets from here on, never the backend's value mid-run.
    for (const name in run) pinTarget(this, name);
    const controller = new NodeAnimation(
      this,
      (this.lng as SceneNode).animate(run, runSettings),
      run,
      landsOnTarget(runSettings),
    );
    if (land === null) return controller;
    return splitAnimation(landedAnimation(this, land, settings), controller);
  }

  chain(props: Partial<AnimateProps>, animationSettings?: AnimationSettings) {
    if (this._animationRunning) {
      this._animationQueue = [];
      this._animationRunning = false;
    }

    if (animationSettings) {
      this._animationQueueSettings = animationSettings;
    } else if (!this._animationQueueSettings) {
      this._animationQueueSettings =
        animationSettings || this.animationSettings;
    }
    animationSettings = animationSettings || this._animationQueueSettings;
    this._animationQueue = this._animationQueue || [];
    this._animationQueue.push({ props, animationSettings });
    return this;
  }

  async start() {
    let animation = this._animationQueue!.shift();
    while (animation) {
      this._animationRunning = true;
      await this.animate(animation.props, animation.animationSettings)
        .start()
        .waitUntilStopped();
      animation = this._animationQueue!.shift();
    }
    this._animationRunning = false;
    this._animationQueueSettings = undefined;
  }

  emit(event: string, ...args: any[]): boolean {
    let current = this as ElementNode;
    const capitalizedEvent = `on${event.charAt(0).toUpperCase()}${event.slice(1)}`;

    while (current) {
      const handler = current[capitalizedEvent];
      if (isFunction(handler)) {
        if (handler.call(current, this, ...args) === true) {
          return true;
        }
      }
      current = current.parent!;
    }
    return false;
  }

  setFocus(): void {
    if (this.rendered) {
      // can be 0
      if (this.forwardFocus !== undefined) {
        if (isFunction(this.forwardFocus)) {
          if (this.forwardFocus.call(this, this) !== false) {
            return;
          }
        } else {
          const focusedIndex =
            typeof this.forwardFocus === 'number' ? this.forwardFocus : null;
          const nodes = this.children;
          if (focusedIndex !== null && focusedIndex < nodes.length) {
            const child = nodes[focusedIndex];
            isElementNode(child) && child.setFocus();
            return;
          }
        }
      }
      // Delay setting focus so children can render (useful for Row + Column).
      // The post-mutation scheduler applies setActiveElement in its focus phase.
      requestFocus(this, false);
    } else {
      // It asks again when it renders.
      this._autofocus = true;
      requestFocus(this, true);
    }
  }

  /**
   * Lays the parent out again when the backend has measured this text or
   * sized this image. One listener per node; it only marks the parent, so
   * the texts a frame measures cost their container one layout, in that
   * frame (the scheduler arms the renderer's `reprocessUpdates`).
   *
   * A text in a parent that is not flex keeps its place, so its room is
   * known now: it is cut to it here, before the app's own `loaded` handlers
   * read its size (a Marquee would start its run at the uncut width, then
   * again at the cut one). The parent's layout finds nothing more to cut.
   */
  _layoutOnLoad() {
    const box = this._lbox;
    if ((box.flags & LF_LOADED) !== 0) return;
    box.flags |= LF_LOADED;
    (this.lng as SceneNode).on('loaded', () => {
      const parent = this._parent;
      if (parent === undefined) return;
      if (isElementText(this) && parent.display !== 'flex') {
        const parentWidth = parent.width || 0;
        if (parentWidth > 0) {
          const [, paddingRight, paddingBottom] = paddingOf(parent);
          // Every backend emits `loaded` after its own flush, outside layout.
          beginLayout();
          try {
            constrainText(
              this,
              parentWidth,
              parent.height || 0,
              paddingRight,
              paddingBottom,
            );
          } finally {
            endLayout();
          }
        }
      }
      requestLayout(parent);
    });
  }

  getText(this: ElementText) {
    const len = this.children.length;
    if (len === 1) return this.children[0]!.text;
    if (len === 0) return '';
    let result = '';
    for (let i = 0; i < len; i++) {
      result += this.children[i]!.text;
    }
    return result;
  }

  /** The rendered text's line and glyph positions in the node's coordinates. */
  getTextGeometry(): SceneTextGeometry | null {
    if (!this.rendered || !isElementText(this)) return null;
    return (this.lng as SceneTextNode).getTextGeometry?.() ?? null;
  }

  destroy() {
    if (this.onDestroy) {
      const destroyPromise: unknown = this.onDestroy(this);

      // If onDestroy returns a promise, wait for it to resolve before destroying
      // Useful with animations waitUntilStopped method which returns promise
      if (destroyPromise instanceof Promise) {
        void destroyPromise.then(() => this._destroy());
      } else {
        this._destroy();
      }
    } else {
      this._destroy();
    }
  }

  _destroy() {
    if (isINode(this.lng)) {
      (this.lng as SceneNode).destroy();
    }
  }

  set style(style: Styles | undefined) {
    if (isDev && this._style) {
      // Avoid processing style changes again
      console.warn(
        'Style already set: see docs/essentials/styling.md (style patterns to avoid)',
      );
    }

    if (Config.lockStyles && this._style) {
      return;
    }

    if (!style) {
      return;
    }

    this._style = style;

    // Keys set in JSX are more important
    for (const key in this._style) {
      // be careful of 0 values
      if (this[key as keyof Styles] === undefined) {
        this[key as keyof Styles] = this._style[key as keyof Styles];
      }
    }
  }

  get style(): Styles {
    return this._style || {};
  }

  set theme(styles: Styles | undefined) {
    if (!styles) {
      return;
    }
    this._theme = styles;
    for (const key in styles) {
      this[key as keyof Styles] = styles[key as keyof Styles];
    }
  }

  get theme(): Styles {
    this._theme = this._theme || {};
    return this._theme;
  }

  get hasChildren() {
    return this.children.length > 0;
  }

  /**
   * The image URL. Anything but a non-empty string clears the image (and a
   * texture with it) in the backend (scene contract R1). A node whose
   * colour the app never set draws its image untinted and nothing without
   * one; a colour the app set stays as it is.
   */
  set src(v) {
    const src = typeof v === 'string' && v !== '' ? v : null;
    this.lng.src = src;
    if (this._autoColor === true) {
      this.color = src === null ? 0x00000000 : 0xffffffff;
      this._autoColor = true;
    }
  }

  get src(): string | null | undefined {
    // Renderer 1.8 widened `src` to `string | Blob | ImageData`. The solid
    // `src` prop only ever assigns strings or null (see the setter above),
    // so the other arms are unreachable through this path.
    return this.lng.src as string | null | undefined;
  }

  getChildById(id: string) {
    return this.children.find((c) => c.id === id);
  }

  searchChildrenById(id: string): ElementNode | undefined {
    // traverse all the childrens children
    for (let i = 0; i < this.children.length; i++) {
      const child = this.children[i];
      if (isElementNode(child)) {
        if (child.id === id) {
          return child;
        }

        const found = child.searchChildrenById(id);
        if (found) {
          return found;
        }
      }
    }
  }

  set states(states: NodeStates) {
    this._states = this._states
      ? this._states.merge(states)
      : new States(this._stateChanged.bind(this), states);
    if (this.rendered) {
      this._stateChanged();
    }
  }

  get states(): States {
    this._states = this._states || new States(this._stateChanged.bind(this));
    return this._states;
  }

  /**
   * The settings `transition: true` and `animate()` without settings use:
   * the node's own, else the platform's standard motion token.
   */
  get animationSettings(): AnimationSettings {
    return this._animationSettings || motion().standard;
  }

  set animationSettings(animationSettings: AnimationSettings | undefined) {
    this._animationSettings = animationSettings;
  }

  set hidden(val: boolean) {
    this.alpha = val ? 0 : 1;
    // Kept apart from alpha, which a fade leaves at 0 for a while: `hidden`
    // is what takes a node out of the accessibility tree.
    this._hidden = val;
    if (semanticsHook !== undefined && this.rendered) semanticsHook(this);
  }

  get hidden() {
    return this.alpha === 0;
  }

  get preserve(): boolean {
    return this._queueDelete === 0;
  }

  set preserve(v: boolean) {
    this._queueDelete = v ? 0 : undefined;
  }

  /**
   * Sets the autofocus state of the element.
   * When set to a truthy value, the element will automatically gain focus.
   * You can also set it to a signal to recalculate
   *
   * @param val - A value to determine if the element should autofocus.
   *              A truthy value enables autofocus, otherwise disables it.
   */
  set autofocus(val: any) {
    this._autofocus = val;
    // A focus request like setFocus(): the latest one wins. The post-mutation
    // focus phase runs setFocus(), once the children have rendered:
    // forwardFocus needs them.
    if (val) requestFocus(this, true);
  }

  get autofocus() {
    return this._autofocus;
  }

  /**
   * Specifies the display behavior of an element. 'flex' enables flexbox layout.
   *
   * @default 'block'
   * @see docs/flow/layout.md
   */
  get display(): 'flex' | 'block' | undefined {
    return this._lstyle.display;
  }

  set display(v: 'flex' | 'block' | undefined) {
    if (this._lstyle.display === v) return;
    ownStyle(this).display = v;
    this._requiresLayout = v === 'flex' || this._onLayout !== undefined;
    if (!inLayout) markNeedsLayout(this);
  }

  /**
   * Callback run after flex layout is calculated on flex elements.
   *
   * @see docs/flow/layout.md
   */
  get onLayout():
    | ((this: ElementNode, target: ElementNode) => void)
    | undefined {
    return this._onLayout;
  }

  set onLayout(
    fn: ((this: ElementNode, target: ElementNode) => void) | undefined,
  ) {
    this._onLayout = fn;
    this._requiresLayout = this._lstyle.display === 'flex' || fn !== undefined;
  }

  requiresLayout() {
    return this._requiresLayout;
  }

  /**
   * Lays the node out again in this microtask whenever the value changes.
   * Layout inputs already do that on their own; this is for what layout
   * cannot see.
   */
  set updateLayoutOn(_v: unknown) {
    requestLayout(this);
  }

  get updateLayoutOn() {
    return null;
  }

  updateLayout() {
    if (this.hasChildren) {
      if (isDev) log('Layout: ', this);

      if (this.display === 'flex' && this.flexGrow && this.width === 0) {
        return;
      }

      // The engine's own writes store targets only and mark nothing.
      let changed: boolean;
      beginLayout();
      try {
        const flexChanged = this.display === 'flex' && calculateFlex(this);
        // After flex has placed the children: a text wider than the room left
        // in its parent is cut to that room instead of painting over the edge.
        changed = constrainTextChildren(this) || flexChanged;
      } finally {
        endLayout();
      }
      layoutQueue.delete(this);
      if (isDev && Config.overflowAudit && laidOut[laidOut.length - 1] !== this)
        laidOut.push(this);
      // Its return value is ignored: a write it makes to a layout input
      // queues that layout itself.
      if (isFunction(this.onLayout)) this.onLayout.call(this, this);

      if (changed && this._parent !== undefined) requestLayout(this._parent);

      if (this._containsFlexGrow === true) {
        // Need to reprocess children
        const children = this.children;
        for (let i = 0; i < children.length; i++) {
          const c = children[i]!;
          if (c.display === 'flex' && isElementNode(c)) {
            // calculating directly to prevent infinite loops recalculating parents
            beginLayout();
            try {
              calculateFlex(c);
            } finally {
              endLayout();
            }
            if (isFunction(c.onLayout)) c.onLayout.call(c, c);
            requestLayout(this);
          }
        }
      }
    }
  }

  _stateChanged() {
    if (isDev) log('State Changed: ', this, this.states);

    if (isDev) {
      const div = (this.lng as { div?: HTMLElement })?.div;
      if (div) {
        if (this.states.length > 0) {
          div.dataset.states = this.states.join(' ');
        } else {
          delete div.dataset.states;
        }
      }
    }

    if (this.forwardStates) {
      // apply states to children first
      const states = this.states.slice() as States;
      this.children.forEach((c) => {
        c.states = states;
      });
    }

    const states = this.states;

    // An empty _undoStyles (left behind once a state style has been undone)
    // must not force the resolution branch: with nothing to undo and no style
    // matching any active state, the branch provably assigns nothing, and it
    // runs on every path element of every focus change.
    if (
      (this._undoStyles !== undefined && this._undoStyles.length > 0) ||
      keyExists(this, states)
    ) {
      let stylesToUndo: { [key: string]: any } | undefined;
      if (this._undoStyles && this._undoStyles.length) {
        stylesToUndo = {};
        this._undoStyles.forEach((styleKey) => {
          let fallbackValue = this.theme[styleKey];

          if (fallbackValue === undefined) {
            fallbackValue = this.style[styleKey];
          }

          if (isDev) {
            if (fallbackValue === undefined) {
              console.warn('fallback style key not found: ', styleKey);
            }
          }
          stylesToUndo![styleKey] = fallbackValue;
        });
      }

      const numStates = states.length;
      if (numStates === 0) {
        Object.assign(this, stylesToUndo);
        this._undoStyles = [];
        return;
      }

      let newStyles: Styles;
      if (numStates === 1) {
        newStyles = this[states[0] as keyof Styles] as Styles;
        newStyles = stylesToUndo
          ? { ...stylesToUndo, ...newStyles }
          : newStyles;
      } else {
        let sortedStates = states as DollarString[];
        const stateOrder = this.stateOrder || Config.stateOrder;
        if (stateOrder && stateOrder.length > 0) {
          sortedStates = states.slice().sort((a, b) => {
            const aIdx = stateOrder.indexOf(a);
            const bIdx = stateOrder.indexOf(b);

            // If a state is in the stateOrder, it should have higher specificity
            // than states not in the stateOrder.
            if (aIdx !== -1 && bIdx === -1) return 1;
            if (aIdx === -1 && bIdx !== -1) return -1;

            return aIdx - bIdx;
          });
        }

        newStyles = sortedStates.reduce((acc, state) => {
          const styles = this[state];
          return styles ? { ...acc, ...styles } : acc;
        }, stylesToUndo || {});
      }

      if (newStyles) {
        this._undoStyles = Object.keys(newStyles);
        // Apply transition first
        if (newStyles.transition !== undefined) {
          this.transition = newStyles.transition;
        }

        // Apply the styles
        Object.assign(this, newStyles);
      } else {
        this._undoStyles = [];
      }
    }
  }

  render(topNode?: boolean) {
    // Elements are inserted from the inside out, then rendered from the outside in.
    // Render starts when an element is inserted with a parent that is already renderered.
    const node = this;
    const parent = this.parent;

    if (!parent) {
      console.warn('Parent not set - no node created for: ', this);
      return;
    }

    if (!parent.rendered) {
      console.warn('Parent not rendered yet: ', this);
      return;
    }

    // An insert or a move changes the parent's layout. The inserting call
    // schedules the flush (render(true) below, or the delete queue for a
    // move), so the texts measured before it are laid out in it.
    if (parent.requiresLayout()) {
      layoutQueue.add(parent);
    }

    if (this.rendered) {
      // This happens if Array of items is reordered to reuse elements.
      // We return after layout is queued so the change can trigger layout updates.
      this.onRender?.(this);
      return;
    }

    if (this._states) {
      this._stateChanged();
    }

    const props = node.lng;
    // Explicit dimensions live on the element until render; copy them before
    // the missing-dimension fallback below so aspect-ratio-derived sizes and
    // plain width/height agree with the renderer node.
    if (this.w) props.w = this.w;
    if (this.h) props.h = this.h;
    const parentWidth = parent.w || 0;
    const parentHeight = parent.h || 0;

    props.x = props.x || 0;
    props.y = props.y || 0;
    props.parent = parent.lng as SceneNode;

    if (this.right || this.right === 0) {
      props.x = parentWidth - this.right;
      props.mountX = 1;
    }

    if (this.bottom || this.bottom === 0) {
      props.y = parentHeight - this.bottom;
      props.mountY = 1;
    }

    if (this.center) {
      this.centerX = this.centerY = true;
    }

    if (this.centerX) {
      props.x += parentWidth / 2;
      props.mountX = 0.5;
    }

    if (this.centerY) {
      props.y += parentHeight / 2;
      props.mountY = 0.5;
    }

    if (isElementText(node)) {
      const textProps = props as TextProps;
      if (_fontTemplate === undefined) buildFontTemplate();
      const tpl = _fontTemplate!;
      if (tpl.length > 0) {
        const familyIdx = _fontFamilyIdx;
        const familyWithWeight =
          textProps['fontWeight'] === undefined
            ? _fontFamilyWithWeight
            : undefined;
        for (let i = 0; i < tpl.length; i++) {
          const entry = tpl[i]!;
          const key = entry[0];
          if (textProps[key] === undefined) {
            textProps[key] =
              i === familyIdx && familyWithWeight !== undefined
                ? familyWithWeight
                : entry[1];
          }
        }
      }
      textProps.text = textProps.text || node.getText();

      if (textProps.textAlign && !textProps.contain) {
        console.warn('Text align requires contain: ', node.getText());
      }

      // contain is either width or both
      if (textProps.contain) {
        if (textProps.contain === 'both') {
          textProps.maxWidth = textProps.maxWidth ?? textProps.w;
          textProps.maxHeight = textProps.maxHeight ?? textProps.h;
        } else if (textProps.contain === 'width') {
          textProps.maxWidth = textProps.maxWidth ?? textProps.w;
        }

        if (!textProps.h && !textProps.maxHeight) {
          textProps.maxLines = textProps.maxLines ?? 99;
        }

        if (!textProps.maxWidth) {
          textProps.maxWidth =
            parentWidth - textProps.x! - (node.marginRight || 0);
        }

        if (textProps.contain === 'both' && !textProps.maxHeight) {
          textProps.maxHeight =
            parentHeight - textProps.y! - (node.marginBottom || 0);
        } else if (textProps.maxLines === 1) {
          textProps.maxHeight =
            textProps.maxHeight || textProps.lineHeight || textProps.fontSize;
        }
        // textProps.w = textProps.h = 0;
      }

      // Can you put effects on Text nodes? Need to confirm...
      // A built shader node (WebGL, Canvas, or the DOM test fake) always has a
      // `shaderType`; a raw StyleEffects props object never does. Only convert
      // the latter — a built shader is already ready to render.
      if (SHADERS_ENABLED && props.shader && !('shaderType' in props.shader)) {
        props.shader = Config.convertToShader(node, props.shader);
      }

      if (isDev) log('Rendering: ', this, props);

      node.lng = (renderer as SceneRenderer).createTextNode(
        props as Partial<SceneTextProps>,
      );
      snapshotTargets(node, props);

      if (parent.requiresLayout()) {
        if (!textProps.maxWidth || !textProps.maxHeight) {
          node._layoutOnLoad();
        }
      } else if (!textProps.contain && !textProps.maxWidth && parentWidth > 0) {
        // A block parent does not lay itself out again when its text is
        // measured. Hear the size anyway, so a text that turns out wider than
        // the parent's box is cut to it (constrainTextChildren).
        node._layoutOnLoad();
      }
    } else {
      // If its not an image or texture apply some defaults
      if (!props.texture) {
        // Set width and height to parent less offset
        if (isNaN(props.w as number)) {
          // A flex container that sizes its width to its children (contain on the
          // main axis) should default to 1 rather than filling its parent, so it
          // shrinks to fit content once layout runs.
          let flexFitsWidth = false;
          if (node.display === 'flex') {
            const flexDirection = node.flexDirection || 'row';
            const isFlexRow =
              flexDirection === 'row' || flexDirection === 'row-reverse';
            flexFitsWidth = isFlexRow && node.flexBoundary !== 'fixed';

            // Every justify mode except flexStart positions children out of the
            // container's free space. Shrinking to fit leaves none, so fall back
            // to filling the parent unless the developer explicitly asked to
            // contain — in which case honor it and warn about the contradiction.
            if (
              flexFitsWidth &&
              node.justifyContent !== undefined &&
              node.justifyContent !== 'flexStart'
            ) {
              if (node.flexBoundary === undefined) {
                flexFitsWidth = false;
              } else if (isDev) {
                console.warn(
                  `justifyContent '${node.justifyContent}' has no free space to distribute on a flexBoundary 'contain' container without an explicit width: `,
                  this,
                );
              }
            }
          }

          if (node.flexGrow || flexFitsWidth) {
            props.w = 0;
          } else {
            props.w = parentWidth - props.x;
          }
          node._calcWidth = true;
        }

        if (isNaN(props.h as number)) {
          props.h = parentHeight - props.y;
          node._calcHeight = true;
        }

        if (!props.color) {
          // No colour of the app's: transparent without a src, the
          // backend's white with one, and switched by the src setter.
          node._autoColor = true;
          if (!props.src) {
            props.color = 0x00000000;
          }
        }
      }

      if (SHADERS_ENABLED && props.shader && !('shaderType' in props.shader)) {
        props.shader = Config.convertToShader(node, props.shader);
      }

      if (isDev) log('Rendering: ', this, props);

      node.lng = (renderer as SceneRenderer).createNode(
        props as Partial<SceneNodeProps>,
      );
      snapshotTargets(node, props);

      if (node._hasRenderedChildren) {
        node._hasRenderedChildren = false;

        for (const child of node.children) {
          if (isElementNode(child) && isINode(child.lng)) {
            child.lng.parent = node.lng as SceneNode;
          }
        }
      }
    }

    node.rendered = true;
    if (isDev) {
      // Store props so we can recreate raw renderer code
      node._rendererProps = props;
    }

    if (node.autosize && parent.requiresLayout()) {
      node._layoutOnLoad();
    }

    this.onCreate?.(this);
    this.onRender?.(this);

    if (node.onEvent) {
      const onEvent = node.onEvent;
      // Own enumerable keys in order, as Object.entries gave them.
      for (const name in onEvent) {
        if (!hasOwnProperty.call(onEvent, name)) continue;
        const handler = onEvent[name as keyof OnEvent]!;
        if (typeof node.lng.on === 'function') {
          node.lng.on(name, (_inode, data) => handler.call(node, node, data));
        }
      }
    }

    // L3 Inspector adds div to the lng object
    const div = (node.lng as { div?: HTMLElement })?.div;
    if (isDev && div) {
      div.element = node;
      if (node._states && node._states.length > 0) {
        div.dataset.states = node._states.join(' ');
      }
    }

    if (node._type === NodeType.Element) {
      // only element nodes will have children that need rendering
      const numChildren = node.children.length;
      for (let i = 0; i < numChildren; i++) {
        const c = node.children[i];
        if (isDev) assertTruthy(c, 'Child is undefined');
        // Text elements sneak in from Solid creating tracked nodes
        if (isElementNode(c)) {
          c.render();
        }
      }
    }
    if (topNode) {
      // Schedule one post-mutation pass; <For> may add many children in one
      // tick, but the scheduler dedupes and runs everything once.
      schedulePostMutation();
    }

    if (node._autofocus) requestFocusOnRender(node);
  }
}

LightningRendererNumberProps.forEach((key, slot) => {
  TARGET_SLOT[key] = slot;
  const isColor = key.startsWith('color');
  Object.defineProperty(ElementNode.prototype, key, {
    // The target once the node has animated, else the backend's value.
    get(this: ElementNode): number {
      const targets = this._targets;
      if (targets !== null) {
        const target = targets[slot]!;
        if (target === target) return target;
      }
      return (this.lng as Record<string, number>)[key]!;
    },
    set(this: ElementNode, v: number | string) {
      const value =
        isColor && typeof v === 'string' && v.startsWith('#') ? hexColor(v) : v;
      // The app's colour from now on (the src setter puts its flag back).
      if (isColor) this._autoColor = false;
      const targets = this._targets;
      if (targets !== null) targets[slot] = num(value);
      this._sendToLightningAnimatable(key, value as number);
    },
  });
});

// Layout inputs and x/y/w/h (layoutProps.ts).
Object.defineProperties(ElementNode.prototype, STYLE_ACCESSORS);
Object.defineProperties(ElementNode.prototype, GEOMETRY_ACCESSORS);

LightningRendererNonAnimatingProps.forEach((key) => {
  Object.defineProperty(ElementNode.prototype, key, {
    get(): unknown {
      return this.lng[key];
    },
    set(v: unknown) {
      this.lng[key] = v;
    },
  });
});

// `text` is forwarded like the props above; a change also renames whatever
// is labelled by that text.
Object.defineProperty(ElementNode.prototype, 'text', {
  get(this: ElementNode): unknown {
    return (this.lng as { text?: string }).text;
  },
  set(this: ElementNode, v: string) {
    (this.lng as { text?: string }).text = v;
    if (semanticsHook !== undefined && this.rendered) semanticsHook(this);
  },
});

// Accessibility props are kept on the node; a semantics host, when one is
// attached, hears of each change to a rendered node.
ACCESSIBILITY_PROPS.forEach((key) => {
  Object.defineProperty(ElementNode.prototype, key, {
    get(this: ElementNode): unknown {
      return this._a11y === undefined ? undefined : this._a11y[key];
    },
    set(this: ElementNode, v: never) {
      (this._a11y ??= {})[key] = v;
      if (semanticsHook !== undefined && this.rendered) semanticsHook(this);
    },
  });
});

export function createRawShaderAccessor<T>(key: keyof StyleEffects) {
  return {
    set(this: ElementNode, value: T) {
      // `borderRadius` set before the gradient: the gradient takes it. Set
      // after, it is written to the gradient's props like any shader's.
      this.shader = [key, gradientProps(value, this._effects?.rounded)];
    },

    get(this: ElementNode) {
      return this.shader;
    },
  };
}

export function shaderAccessor<T extends Record<string, any> | number>(
  key:
    | 'border'
    | 'shadow'
    | 'rounded'
    | 'borderBottom'
    | 'borderLeft'
    | 'borderRight'
    | 'borderTop',
) {
  return {
    set(this: ElementNode, value: T) {
      let target = this.lng.shader || {};
      this._effects = this._effects || {};
      this._effects[key] = value;

      let animationSettings: AnimationSettings | undefined;

      if (this.lng.shader?.props) {
        target = this.lng.shader.props;
        const transitionKey = key === 'rounded' ? 'borderRadius' : key;
        if (
          this.transition &&
          (this.transition === true || this.transition[transitionKey])
        ) {
          target = {};
          animationSettings =
            this.transition === true || this.transition[transitionKey] === true
              ? undefined
              : (this.transition[transitionKey] as
                  | undefined
                  | AnimationSettings);
        }
      }

      assignShaderProp(key, value, target);

      const props = this._shaderProps;
      if (props !== undefined) {
        const animated = target !== this.lng.shader?.props;
        if (animated) this._syncShaderType(target);
        if (props !== target) assignShaderProp(key, value, props);
        if (!animated) this._syncShaderType();
      }

      this._writeShaderTarget(target);

      if (animationSettings) {
        const animation = this.animate(
          { shaderProps: target },
          animationSettings,
        ).start();
        if (props !== undefined) {
          void animation.waitUntilStopped().then(() => this._syncShaderType());
        }
      }
    },
    get(this: ElementNode) {
      return this._effects?.[key];
    },
  };
}

if (isDev) {
  ElementNode.prototype.lngTree = function () {
    return logRenderTree(this);
  };
}

Object.defineProperties(ElementNode.prototype, {
  border: shaderAccessor<BorderStyle>('border'),
  borderBottom: shaderAccessor<BorderStyle>('borderBottom'),
  borderTop: shaderAccessor<BorderStyle>('borderTop'),
  borderLeft: shaderAccessor<BorderStyle>('borderLeft'),
  borderRight: shaderAccessor<BorderStyle>('borderRight'),
  shadow: shaderAccessor<ShadowProps>('shadow'),
  rounded: shaderAccessor<BorderRadius>('rounded'),
  // Alias for rounded
  borderRadius: shaderAccessor<BorderRadius>('rounded'),
  linearGradient:
    createRawShaderAccessor<LinearGradientProps>('linearGradient'),
  radialGradient:
    createRawShaderAccessor<RadialGradientProps>('radialGradient'),
});
