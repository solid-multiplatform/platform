/**
 * The scene contract: what the platform's ElementNode, layout, focus and
 * primitives may use of a drawing backend. WebGL, Canvas 2D, Roku SceneGraph
 * and the DOM test backend each satisfy it (see `<backend>/contract.check.ts`),
 * and a new backend only has to satisfy it too.
 *
 * It is types plus one constant table. The platform holds the backend's node
 * object directly and writes its properties, so the contract adds no call or
 * allocation to a frame.
 */

/** `SceneNode.renderState` values. */
export const RenderState = {
  Init: 0,
  OutOfBounds: 2,
  InBounds: 4,
  InViewport: 8,
} as const;
export type RenderStateValue = (typeof RenderState)[keyof typeof RenderState];

/**
 * A node's position, size, color, transform and source. All are writable.
 * `Self` is the backend's own node type: a node's parent is always a node of
 * the same backend.
 */
export interface SceneNodeProps<Self = SceneNode> {
  x: number;
  y: number;
  w: number;
  h: number;
  alpha: number;
  color: number;
  colorTop: number;
  colorBottom: number;
  colorLeft: number;
  colorRight: number;
  colorTl: number;
  colorTr: number;
  colorBl: number;
  colorBr: number;
  scale: number | null;
  scaleX: number;
  scaleY: number;
  rotation: number;
  mount: number;
  mountX: number;
  mountY: number;
  pivot: number;
  pivotX: number;
  pivotY: number;
  /** Paint order among siblings; ties paint in child order. */
  zIndex: number;
  /** Clip children to this node's box, or to `[x, y, w, h]` inside it. */
  clipping: boolean | [number, number, number, number];
  autosize: boolean;
  rtl?: boolean | null;
  ignoreParentAlpha: boolean;
  /** Color drawn while `src`/`texture` is loading. */
  placeholderColor: number;
  /**
   * Image URL; `null` clears it. The platform writes URLs only. A backend may
   * also accept decoded image data (Canvas takes a Blob or ImageData).
   */
  src: string | object | null;
  texture: SceneTexture | null;
  textureOptions: object;
  /** Sub-rectangle of the source image. */
  srcX?: number;
  srcY?: number;
  srcWidth?: number;
  srcHeight?: number;
  imageType?: string | null;
  /** A shader from `createShader`, or a backend-specific effects object. */
  shader: object | null;
  /** Free-form data the backend may surface in its inspector. */
  data: Record<string, unknown> | null;
  parent: Self | null;
}

/** The props only a text node has. */
export interface SceneTextLayoutProps {
  text: string;
  fontFamily: string;
  fontSize: number;
  fontStyle: string;
  fontStretch?: string;
  lineHeight: number | undefined;
  letterSpacing: number;
  textAlign: string;
  verticalAlign: string;
  /** `none`, `width` or `both`: which of `maxWidth`/`maxHeight` bound layout. */
  contain: string;
  maxWidth: number;
  maxHeight: number;
  maxLines: number;
  overflowSuffix: string;
  wordBreak: string;
  offsetY: number;
  forceLoad: boolean;
}

/** Every prop of a text node. */
export interface SceneTextProps<Self = SceneNode>
  extends SceneNodeProps<Self>, SceneTextLayoutProps {}

/** The numeric props `animate` and `animateProp` accept. */
export type SceneAnimatableProps = Partial<
  Pick<
    SceneNodeProps,
    | 'x'
    | 'y'
    | 'w'
    | 'h'
    | 'alpha'
    | 'color'
    | 'colorTop'
    | 'colorBottom'
    | 'colorLeft'
    | 'colorRight'
    | 'colorTl'
    | 'colorTr'
    | 'colorBl'
    | 'colorBr'
    | 'scaleX'
    | 'scaleY'
    | 'rotation'
    | 'mountX'
    | 'mountY'
    | 'pivotX'
    | 'pivotY'
    | 'zIndex'
  > & { scale: number; mount: number; pivot: number }
>;

/**
 * A mass on a damped spring pulls the prop to its target. Every backend
 * samples the one solver in `common/spring.ts`.
 */
export interface SceneSpring {
  /** Force per unit of displacement. Higher is faster. Default 170. */
  stiffness: number;
  /** Force per unit of velocity. Lower bounces more. Default 26. */
  damping: number;
  /** Default 1. */
  mass: number;
  /** The starting velocity, in the prop's units per second. Default 0. */
  velocity: number;
}

/**
 * Every backend runs these the same way; the conformance suite holds each
 * to it. Times are in ms.
 */
export interface SceneAnimationSettings {
  /** The length of one play. */
  duration: number;
  /**
   * The wait before the first play, before every lap of a `loop`, and
   * before the way back of `stopMethod: 'reverse'`. Not the wait between the
   * plays of a `repeat`: that is `repeatDelay`.
   */
  delay: number;
  /**
   * A name, a CSS `cubic-bezier(x1, y1, x2, y2)` string, or a function from
   * progress to eased progress. The names are `linear`, `step-start`,
   * `step-end`, and the CSS curves `ease`, `ease-in`, `ease-out`,
   * `ease-in-out` and `ease-in-`, `ease-out-`, `ease-in-out-` followed by
   * `sine`, `cubic`, `circ` or `back`. An unknown name eases linearly.
   */
  easing: string | ((progress: number) => number);
  /** Play again and again until `stop()`, waiting `delay` before each lap. */
  loop: boolean;
  /** How many times to play. 0 and 1 play once. */
  repeat: number;
  /**
   * The wait between two plays of a `repeat`, with the props at the value
   * the play ended on. A `loop` does not use it.
   */
  repeatDelay: number;
  /**
   * `'reverse'`: having reached the target, play back to the start and stop
   * there. With `loop`, back and forth.
   */
  stopMethod: 'reverse' | false;
  /**
   * Move as a spring does. The spring decides how long a play takes and how
   * it eases: `duration` and `easing` are not used. `{}` is the default
   * spring, which does not overshoot.
   */
  spring: Partial<SceneSpring>;
}

/**
 * What `animate` and `animateProp` return. `animate` returns it not started:
 * `state` is `'stopped'` and nothing moves until `start()`.
 */
export interface SceneAnimationController {
  /**
   * Starts the run, or resumes it after `pause()`. On a controller whose
   * run has ended or was stopped, plays it again from the values it began
   * at.
   */
  start(): SceneAnimationController;
  /** Ends the run. The props stay where they are. */
  stop(): SceneAnimationController;
  /** Holds the props where they are until `start()`. Schedules nothing. */
  pause(): SceneAnimationController;
  /**
   * Ends the run and puts the animated props back to their values from
   * before it, also when the run has already ended.
   */
  restore(): SceneAnimationController;
  /**
   * Resolves when the current run stops: at its end, or through `stop()` or
   * `restore()`. At once when no run is under way. Each run has its own.
   */
  waitUntilStopped(): Promise<void>;
  /**
   * `'stopped'` before `start()` and after the run; `'scheduled'` from
   * `start()` to the first frame of a backend that has one; `'running'`;
   * `'paused'`.
   */
  readonly state: 'scheduled' | 'running' | 'paused' | 'stopped';
  /** How much of the current play has run, from 0 to 1; 0 when stopped. */
  readonly progress: number;
  /**
   * The speed of the animated prop now, in its units per second, signed;
   * 0 unless the run is under way. For an `animate()` of several props, the
   * first one given. A gesture reads it to take a moving node over, and a
   * spring that replaces a moving animation starts with it.
   */
  readonly velocity: number;
}

/**
 * Node events. `loaded` and `failed` report the node's image or text;
 * the viewport events follow `renderState`.
 */
export type SceneNodeEvent =
  | 'loaded'
  | 'failed'
  | 'freed'
  | 'inBounds'
  | 'outOfBounds'
  | 'inViewport'
  | 'outOfViewport';

export type SceneListener = (target: any, data: any) => void;

/**
 * A backend node. Reading a prop while an animation or a transition of it
 * runs gives a backend-defined value: WebGL and Canvas give the interpolated
 * value of the last frame, the Roku compositor keeps the start value until
 * the run stops. Core must not depend on it: layout, navigation and
 * primitives read the ElementNode getters, which give the value the prop is
 * heading to. The box on screen now is {@link SceneNode.getWorldBounds}.
 */
export interface SceneNode extends SceneNodeProps {
  /** The shader in effect; reading always gives a shader instance. */
  shader: SceneShader | null;
  /** Position in root coordinates after every ancestor's translation. */
  readonly absX: number;
  readonly absY: number;
  /** The axis-aligned box in the last composed frame, including ancestor transforms. */
  getWorldBounds?(): { x: number; y: number; width: number; height: number };
  readonly renderState: number;
  /**
   * Inserts `child` before `before` in paint order, or appends it when
   * `before` is null. A child that is already a child is moved.
   */
  insertBefore(child: SceneNode, before: SceneNode | null): void;
  /** A controller that animates `props` from where they are once started. */
  animate(
    props: SceneAnimatableProps,
    settings: Partial<SceneAnimationSettings>,
  ): SceneAnimationController;
  /**
   * Animates one numeric prop, started. A running animation of that prop is
   * replaced: the prop goes on from where it is, and the controller of the
   * replaced one is this one or is stopped. A spring goes on at the speed
   * the prop had too; its `velocity` setting is for a prop at rest.
   */
  animateProp(
    name: string,
    value: number,
    settings: Partial<SceneAnimationSettings>,
  ): SceneAnimationController;
  on(event: string, listener: SceneListener): void;
  once(event: string, listener: SceneListener): void;
  off(event: string, listener?: SceneListener): void;
  destroy(): void;
}

/** A displayed line's unscaled box in the text node's own coordinates. */
export interface SceneTextGeometryLine {
  text: string;
  /** UTF-16 index into the geometry's displayed text. */
  start: number;
  x: number;
  y: number;
  width: number;
  height: number;
  baseline: number;
  /** Monotonic x offsets from `x` for every UTF-16 boundary in `text`. */
  charX: number[];
}

export interface SceneTextGeometry {
  /** The displayed lines joined with a newline, including suffixes provided by layout. */
  text: string;
  lines: SceneTextGeometryLine[];
}

export interface SceneTextNode extends SceneNode, SceneTextLayoutProps {
  /** A snapshot for selection, or null when the rendered geometry is unavailable. */
  getTextGeometry(): SceneTextGeometry | null;
}

/** A shader instance. `props` is live: writing a prop redraws the node. */
export interface SceneShader {
  readonly shaderType: unknown;
  props?: Record<string, any>;
}

/** A texture from `createTexture`, assignable to `SceneNodeProps.texture`. */
export interface SceneTexture {
  on?(event: string, listener: SceneListener): void;
  once?(event: string, listener: SceneListener): void;
}

/**
 * The effect kinds the platform asks for. Props are the flat bag the
 * platform builds from `border`, `borderRadius`, `shadow` and the gradient
 * props (`radius`, `border-w`, `border-color`, `shadow-x`, `colors`, ...).
 * A backend may accept further kinds of its own.
 *
 * `cutout` erases the scene inside the node's box (`radius`), so that a
 * surface under the scene shows through. A backend that cannot erase
 * (SceneGraph) leaves it out of `capabilities.effects`, and one that
 * registers it on first use (WebGL, Canvas 2D) lists it from then on.
 */
export type SceneEffectKind =
  | 'rounded'
  | 'roundedWithBorder'
  | 'roundedWithShadow'
  | 'roundedWithBorderWithShadow'
  | 'linearGradient'
  | 'radialGradient'
  | 'cutout';

export type SceneTextureKind = 'ImageTexture' | 'SubTexture';

/**
 * What `loadFont` takes. Beyond the family name the options belong to the
 * backend: an SDF atlas for WebGL, a font file URL for Canvas and Roku.
 */
export interface SceneFont {
  fontFamily: string;
  [option: string]: unknown;
}

/**
 * What a backend can do, declared so that nothing has to be probed.
 */
export interface SceneCapabilities {
  /**
   * The effect kinds `createShader` makes, as of now: a backend whose
   * shader types are registered after it is made lists them once they are.
   */
  readonly effects: readonly SceneEffectKind[];
  /**
   * The props an animation can move off the JavaScript thread (on Roku's
   * render thread: `x`, `y`, `alpha`), so that it goes on while JavaScript
   * is busy. Empty for a backend that animates in its own frame loop.
   */
  readonly compositorProps: readonly (keyof SceneAnimatableProps)[];
}

/** Renderer events. `idle` fires when a frame ends with nothing left to draw. */
export type SceneRendererEvent = 'idle' | 'fpsUpdate' | 'frameTick';

export interface SceneRenderer<
  Node extends SceneNode = SceneNode,
  TextNode extends SceneTextNode = SceneTextNode,
> {
  readonly root: Node;
  readonly capabilities: SceneCapabilities;
  createNode(props?: Partial<SceneNodeProps<Node>>): Node;
  createTextNode(props?: Partial<SceneTextProps<Node>>): TextNode;
  /**
   * Null when the backend has no shader of that kind. For the kinds of
   * `SceneEffectKind`, `capabilities.effects` says so without asking.
   */
  createShader(
    kind: SceneEffectKind | (string & {}),
    props?: Record<string, any>,
  ): SceneShader | null;
  createTexture(
    kind: SceneTextureKind | (string & {}),
    props: Record<string, any>,
  ): SceneTexture;
  /**
   * Registers a {@link SceneFont}. Text using the family draws once it has
   * loaded. Typed loosely because each backend checks its own options.
   */
  loadFont(font: any): unknown;
  on(event: SceneRendererEvent | (string & {}), listener: SceneListener): void;
  /** Schedules a frame. Backends draw only when something changed. */
  requestRender(): void;
  destroy(): void;

  /** Runs `callback` after the pending node updates were applied this frame. */
  reprocessUpdates?(callback: () => void): void;
  /** Resizes the drawing surface; logical scene coordinates are unchanged. */
  resize?(width: number, height: number, pixelRatio?: number): void;
  pause?(options?: { immediate?: boolean }): void;
  resume?(): void;
  memoryInfo?(): unknown;
}

/** @deprecated Use {@link SceneNode}. */
export type HostNode = Pick<SceneNode, 'parent' | 'destroy'>;
/**
 * @deprecated Use {@link SceneRenderer}. The earlier, partial shape, kept
 * while the platform moves to the full contract.
 */
export interface HostRenderer<
  Node extends HostNode = HostNode,
  Shader = unknown,
  Texture = unknown,
> {
  readonly root: Node;
  createNode(props: Record<string, unknown>): Node;
  createTextNode(props: Record<string, unknown>): Node;
  createShader(kind: string, props: Record<string, unknown>): Shader;
  createTexture(kind: string, props: Record<string, unknown>): Texture;
  on(event: 'idle', callback: () => void): void;
  readonly stage: {
    loadFont(kind: string, options: object): unknown;
    reprocessUpdates?(callback: () => void): void;
  };
}
