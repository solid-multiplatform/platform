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
  /**
   * A visual offset, in scene units, default 0: the node paints at its
   * position (after mount) plus the offset, then pivots, scales and rotates
   * there, so the offset is not scaled by the node's own scale. Children
   * move with it, and `absX`/`absY`, `getWorldBounds` and hit testing
   * include it. Layout never reads or writes it: transitions move it
   * (UIKit's `transform` translation, Android's `translationX/Y`, CSS
   * `translate`). Physical: an RTL parent does not mirror it.
   */
  translateX: number;
  translateY: number;
  /** Paint order among siblings; ties paint in child order. */
  zIndex: number;
  /**
   * `true` clips the node's descendants to its box. An array is clip margins
   * `[top, right, bottom, left]` that grow the clip window past the box (a
   * focus ring's bleed); on a backend that mirrors `rtl`, left and right
   * swap under it. A clip window is the box (with its margins) intersected
   * with every ancestor's. A clipping node whose world transform rotates or
   * skews cannot clip: its parent's window applies to its descendants, and
   * a development build warns once.
   */
  clipping: boolean | [number, number, number, number];
  /**
   * Take the source's size (R7, R9): a node with autosize gets the image's
   * source pixels as its w and h when it loads.
   */
  autosize: boolean;
  rtl?: boolean | null;
  ignoreParentAlpha: boolean;
  /**
   * Color drawn while the image is not ready: before `src` loads (R3), and
   * after it fails for good unless `fallbackSrc` is drawn. 0 draws nothing.
   */
  placeholderColor: number;
  /**
   * Image URL. `null` or `''` clears it, and the texture with it (R1). The
   * platform writes URLs only. A backend may also accept decoded image data
   * (Canvas takes a Blob or ImageData).
   *
   * The node's `loaded` and `failed` events report this source (R4, R5),
   * never `placeholderSrc` or `fallbackSrc`. A node requests it only while
   * it is shown and near the viewport (R2); on a change the node resets to
   * its placeholder (R3).
   */
  src: string | object | null;
  /**
   * A texture from `createTexture`. Whichever of `src` and `texture` was
   * written last is what the node shows (R1).
   */
  texture: SceneTexture | null;
  textureOptions: SceneTextureOptions | null;
  /**
   * Drawn while `src` loads (R3): a URL, or `'thumbhash:<base64>'`. Fitted by
   * its own size; never sizes the node; emits no event.
   * `capabilities.images.placeholderSrc` says whether the backend draws it.
   */
  placeholderSrc?: string | null;
  /**
   * Drawn after `src` failed for good, in the placeholder's place (R6).
   * Emits no event. `capabilities.images.fallbackSrc` says whether the
   * backend draws it.
   */
  fallbackSrc?: string | null;
  /** Sub-rectangle of the source image, in source pixels (R9). */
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
    | 'translateX'
    | 'translateY'
    | 'zIndex'
  > & { scale: number; mount: number; pivot: number }
>;

/**
 * A mass on a damped spring pulls the prop to its target. Every backend
 * samples the one solver in `common/spring.ts`, which takes three
 * equivalent forms. Times are in ms.
 *
 * - Physics: `stiffness` (force per unit of displacement), `damping` (force
 *   per unit of velocity) and `mass` (default 1).
 * - SwiftUI's `Spring(duration:bounce:)`: `duration` is the period, `bounce`
 *   0 does not overshoot (default), up to 1 bounces more, below 0 creeps.
 * - SwiftUI's `.spring(response:dampingFraction:)`: `response` is the
 *   period, `dampingFraction` the damping ratio (default 0.825).
 *
 * With mass 1 and `w = 2 * pi / (duration / 1000)`, stiffness is `w^2` and
 * damping `2 * zeta * w`, where `zeta` is `1 - bounce` for a bounce of 0 or
 * more and `1 / (1 + bounce)` below 0; `response` is `duration` and
 * `dampingFraction` is `zeta`. `{}` is SwiftUI's `.smooth`: `{duration:
 * 500, bounce: 0}`, stiffness 157.91 and damping 25.13; a physics field
 * left out takes its value from it.
 *
 * `velocity` is the starting speed, in the prop's units per second, of a
 * prop at rest; a run that takes a moving prop over starts at the prop's
 * own speed instead.
 */
export type SceneSpring =
  | {
      stiffness?: number;
      damping?: number;
      mass?: number;
      velocity?: number;
    }
  | { duration: number; bounce?: number; velocity?: number }
  | { response: number; dampingFraction?: number; velocity?: number };

/**
 * Every backend runs these the same way; the conformance suite holds each
 * to it. Times are in ms.
 *
 * A prop has one run, whichever of `animate` and `animateProp` started
 * it. A leg (`animate(...).start()`, `animateProp`, and `animateProp`
 * reusing its controller) takes each of its props from the run that drives
 * it: when that run is under way (past its delay), the prop goes on from
 * its value now and at its speed now, and the run that lost it goes on with
 * its other props, or stops (and its `waitUntilStopped()` resolves) when it
 * has none left. A run that has ended drives nothing: the next leg starts
 * from where it ended, at rest. A `start()` that plays a run again begins
 * at the values it began at and carries no speed.
 *
 * Every run writes a prop as `to + (from - to) * a(t) + v * b(t)`, `v` its
 * starting speed in units per second. An eased leg from rest has
 * `a = 1 - E(p)` and `b = 0`, `E` the easing and `p` the share of
 * `duration` gone by. An eased leg that takes a moving prop over carries
 * its speed (common/carry.ts): `a = 1 - E(p) + c * H(p)`,
 * `b = (duration / 1000) * H(p)`, `H(p) = p (1 - p)^2`, where `c` is as
 * much of the curve's start slope as keeps it from ever stepping back; it
 * leaves `from` at the carried speed and ends as the curve does. A speed
 * toward the target is capped at `(c + k) * |to - from| * 1000 /
 * duration`, `k` the least `E'(p) / -H'(p)` past p = 1/3 (and never more
 * than the least `(1 - E(p)) / H(p)`), so the prop goes on to its target
 * without turning back short of it or passing it; a speed away from it
 * carries in full and the prop turns round. Loops, repeats, `stopMethod: 'reverse'`, a `delay` and step
 * easings carry nothing, and a colour carries no speed.
 *
 * A spring writes the same form from its solver, and rests when every prop
 * is within a fixed distance of its target, in the prop's own units, for
 * good: half a unit of length, 0.002 of alpha and of a colour's blend,
 * 0.0005 of scale, rotation, mount and pivot (`restDelta` in
 * common/spring.ts), and at most 10 s.
 */
export interface SceneAnimationSettings {
  /** The length of one play. */
  duration: number;
  /**
   * The wait before the first play, before every lap of a `loop`, and
   * before the way back of `stopMethod: 'reverse'`. Not the wait between the
   * plays of a `repeat`: that is `repeatDelay`. No wait draws or schedules a
   * frame: a backend sleeps through it and wakes near its end. A renderer
   * pause holds it where it is.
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
  spring: SceneSpring;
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
   * 0 unless the run is under way (not before `start()`, while paused or in
   * its delay, or after the run). For an `animate()` of several props, the
   * first one given that this run still drives. A run not yet stepped has
   * the speed it starts with. A gesture reads it to take a moving node
   * over; a run that takes a prop over reads each prop's own.
   */
  readonly velocity: number;
}

/**
 * Node events. `loaded` ({@link SceneLoadedPayload}) and `failed`
 * ({@link SceneFailedPayload}) report the node's image or text; `freed`
 * (`{ type: 'texture' }`) says a cleanup released the node's image, which
 * loads again when the node is next wanted, without a second `loaded`
 * (R4). `inViewport` fires when the node's `renderState` becomes
 * `InViewport` (from `Init` too) and `outOfViewport` when it stops being
 * `InViewport`, once per change, with `{ previous, current }` render
 * states. Every backend emits them, always: they cost nothing for a node
 * that has no listener.
 */
export type SceneNodeEvent =
  | 'loaded'
  | 'failed'
  | 'freed'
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
  /**
   * Where the node is, a {@link RenderState} value. Its window is the
   * viewport intersected with the clip window of every clipping ancestor
   * (`clipping`; the node's own clip bounds its descendants, not itself).
   * `InViewport` when the node's world box meets the window, edges
   * included, and the window has an area (one that left the viewport,
   * nested clips that do not meet and a clipping node of zero size show
   * nothing); else `InBounds` when it meets the window grown by the
   * backend's bounds margin; else, for a node of zero width or height, its
   * parent's state; else `OutOfBounds`. Geometry alone decides it: alpha
   * does not. A node outside the window does not take its descendants with
   * it unless its own window shows nothing: they paint where they are, and
   * each is classified by its own box (a clipping node's margins can reach
   * the viewport while its box is out). It is current from the frame that
   * applied the write (at once on a backend without frames); `Init` before
   * that. Under a clipping ancestor whose window shows nothing, the WebGL
   * and Canvas backends do not classify again: a node attached there keeps
   * the state it had (`Init` when new) until that window can show it.
   */
  readonly renderState: number;
  /**
   * Inserts `child` before `before` in paint order, or appends it when
   * `before` is null. A child that is already a child is moved.
   */
  insertBefore(child: SceneNode, before: SceneNode | null): void;
  /**
   * A controller that animates `props` once started, taking each from the
   * run that drives it (see `SceneAnimationSettings`).
   */
  animate(
    props: SceneAnimatableProps,
    settings: Partial<SceneAnimationSettings>,
  ): SceneAnimationController;
  /**
   * Animates one numeric prop, started, taking it from the run that drives
   * it: the prop goes on from where it is at the speed it has (see
   * `SceneAnimationSettings`). Called again with the same settings object,
   * it returns the same controller on a new leg; the controller of a run it
   * took the prop from is stopped once it drives nothing.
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

/**
 * A texture from `createTexture`, assignable to `SceneNodeProps.texture`.
 * Where it has events: `loaded` with `{ w, h }` (source pixels; a
 * SubTexture's region), `failed` with the {@link SceneImageError}, once and
 * only when final (R5), and `freed` with no payload.
 */
export interface SceneTexture {
  on?(event: string, listener: SceneListener): void;
  once?(event: string, listener: SceneListener): void;
}

// ---------------------------------------------------------------------------
// Images
//
// One image contract for every backend. Each new member is optional: a
// backend that implements one says so in `capabilities.images`. The rules
// R1 to R11 below are normative; the conformance cases in
// `conformance/images.ts` hold each backend to the ones it can show.
//
// R1  Last write wins between `src` and `texture`. `src = null` or `''`
//     clears both the source and the texture, and drops the node's wants
//     and references at once.
// R2  A node requests its image only while its world alpha is above 0 and
//     its box is inside a band around the viewport (at least the viewport;
//     the band is the backend's: WebGL `boundsMargin`, Roku one screen),
//     unless `textureOptions.preload` is set.
// R3  Reset on src change: from the frame that applied the write the node
//     draws `placeholderSrc` (if set and ready), else `placeholderColor` (if
//     set), else nothing, until the new image is ready. With
//     `textureOptions.keepPrevious` it keeps drawing the old image instead.
//     A memory hit draws the new image in that same frame, with no fade.
// R4  `loaded` fires once per src assignment that completes, memory hits
//     included, for any size (1 px too), with source pixels. A src replaced
//     before it completed never reports. `placeholderSrc` and `fallbackSrc`
//     never report. An image evicted while its node was away and loaded
//     again when it returns does not report a second time.
// R5  `failed` fires once per src assignment, only when the backend has
//     given up (after its retries). It may be followed by `loaded` for the
//     same src if the backend recovers later; the fallback then gives way to
//     the image.
// R6  `fallbackSrc` is drawn from the frame after `failed` once it is
//     ready (at once when it is in memory); until `failed` the placeholder
//     stays, and from `failed` until the fallback is ready the node draws
//     `placeholderColor`. Without `fallbackSrc` the placeholder stays.
// R7  Fit: no `resizeMode` stretches; `cover` fills the box and crops
//     around `clipX`/`clipY`; `contain` fits inside the box, centred.
//     Autosize takes the source size. The placeholder is fitted by its own
//     size and never sizes the node.
// R8  Release: a texture nobody wants (out of the band, alpha 0, detached)
//     is kept in an LRU until the budget needs room or `trimMemory` runs; a
//     wanted texture is never evicted by a trim.
// R9  Decoding at box size never changes what the app sees in numbers:
//     `loaded`, autosize, contain, crop coordinates and SubTexture regions
//     are in source pixels, and an autosize node always gets a source-size
//     decode. Declared exception: a backend that cannot learn the source
//     size of a box-decoded image reports the decoded size (same aspect
//     ratio) and sets `capabilities.images.intrinsicSize` false.
// R10 Decode size (each backend its own bucket math): at least the node's
//     layout box times the device pixel ratio for its fit, never larger than
//     the source, quantized so that small size changes do not decode again;
//     a node that grows past its bucket gets a larger decode without a blank
//     frame; a decode never shrinks while the image lives.
// R11 EXIF orientation is not part of the contract: backends decode with
//     their platform's default handling and never distort an image whose
//     orientation swaps width and height.
// ---------------------------------------------------------------------------

/** How an image fits its node (R7). No `resizeMode` stretches it (fill). */
export interface SceneResizeMode {
  type: 'cover' | 'contain';
  /** Cover only: the focal point, 0..1 from the left. 0.5 by default. */
  clipX?: number;
  /** Cover only: the focal point, 0..1 from the top. 0.5 by default. */
  clipY?: number;
}

/** `SceneNodeProps.textureOptions`. */
export interface SceneTextureOptions {
  resizeMode?: SceneResizeMode | null;
  /** Load while alpha is 0 or outside the band (staged swaps; R2). */
  preload?: boolean;
  /** Never evict while referenced (sprite sheets, app chrome). */
  preventCleanup?: boolean;
  flipX?: boolean;
  flipY?: boolean;
  /**
   * `'box'` (the default): decode at the node's box in device pixels, never
   * above the source (R10). `'source'`: decode the full source (zoomable
   * images, sprite sheets). `capabilities.images.decodeToSize` says whether
   * the backend decodes at the box at all.
   */
  decodeSize?: 'box' | 'source';
  /** On a src change keep drawing the previous image until the new one is ready (R3). */
  keepPrevious?: boolean;
  /**
   * Fade the new image in over this many ms (outCubic), over its placeholder
   * or, with `keepPrevious`, the previous image. 0 or absent: no fade. No
   * fade on a memory hit. `capabilities.images.fade` says whether the
   * backend honours it.
   */
  fade?: number;
}

/** Why an image failed (`SceneImageError.reason`). */
export type SceneImageFailure =
  /** A response with a status other than 2xx: `status` has it. */
  | 'http'
  /** No response. */
  | 'network'
  /** The request took longer than the backend allows. */
  | 'timeout'
  /** The bytes are not an image the platform can decode. */
  | 'decode'
  /** A format, size or URL scheme the backend cannot load at all. */
  | 'unsupported';

/** The error of an image's `failed` event. */
export interface SceneImageError extends Error {
  reason: SceneImageFailure;
  /** The HTTP status, with reason `'http'`. */
  status?: number;
}

/** The payload of a node's `loaded` event. */
export interface SceneLoadedPayload {
  type: 'texture' | 'text';
  /**
   * An image: its source pixels after the crop (`srcX`...), whatever size
   * was decoded (R9). Text: its layout box.
   */
  dimensions: { w: number; h: number };
}

/** The payload of a node's `failed` event. */
export interface SceneFailedPayload {
  type: 'texture' | 'text';
  /**
   * An image's failure is a {@link SceneImageError} on the backends that
   * can tell why (WebGL); Canvas, Roku and the DOM test backend's `<img>`
   * cannot yet, and give a plain Error.
   */
  error: SceneImageError | Error;
}

/**
 * What a backend does of the image contract. Each flag is true only once
 * the backend implements it (and a test holds it to it). Today WebGL sets
 * `placeholderSrc`, `fallbackSrc`, `trim` and `intrinsicSize`, and
 * `decodeToSize` once its startup check finds the platform resizing
 * decodes; Canvas sets
 * `fallbackSrc` and `intrinsicSize` (it decodes at source size); the DOM
 * test backend stores `placeholderSrc` and `fallbackSrc` and sets no flag;
 * Roku has no `capabilities.images` yet, which reads as every flag false.
 */
export interface SceneImageCapabilities {
  /** `placeholderSrc` is drawn while `src` loads. */
  readonly placeholderSrc: boolean;
  /** `fallbackSrc` is drawn after the final failure. */
  readonly fallbackSrc: boolean;
  /** `'thumbhash:'` placeholders are decoded by the backend. */
  readonly placeholderHash: boolean;
  /** `textureOptions.fade` is honoured. */
  readonly fade: boolean;
  /** `decodeSize: 'box'` is honoured: memory scales with the box (R10). */
  readonly decodeToSize: boolean;
  /** An in-flight load nobody wants any more is abandoned. */
  readonly cancel: boolean;
  /** `prefetchImage` is implemented. */
  readonly prefetch: boolean;
  /** `trimMemory` and `setImageMemoryBudget` are implemented. */
  readonly trim: boolean;
  /** `loaded` dimensions are source pixels even for box decodes (R9). */
  readonly intrinsicSize: boolean;
}

/** What `prefetchImage` returns. */
export interface ScenePrefetch {
  /** Drops the want; an in-flight load nobody else wants is abandoned. */
  cancel(): void;
  /** True once decoded and uploaded (or already resident); false on failure or cancel. */
  readonly loaded: Promise<boolean>;
}

/**
 * `memoryInfo()`: the image stats. The WebGL names; Roku returns the first
 * four.
 */
export interface SceneMemoryInfo {
  /** Bytes of uploaded textures plus decoded images waiting for upload. */
  memUsed: number;
  /** The texture byte budget: past it a cleanup runs. */
  criticalThreshold: number;
  /** What a cleanup frees down to. */
  targetThreshold: number;
  /** Bytes of the textures some node wants. */
  renderableMemUsed: number;
  /** Decoded images not uploaded yet (part of `memUsed`). */
  decodedBytes?: number;
  /** Images queued, loading, decoded or waiting for a retry. */
  pending?: number;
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
  /** What the backend does of the image contract. Absent: it predates it. */
  readonly images?: SceneImageCapabilities;
  /**
   * A glyph the font lacks draws from a system font: a title in any script
   * the system can draw reads the same here as on a backend that draws text
   * with the system's text stack. False: it draws as the font's fallback
   * glyph (a space in a production build).
   */
  readonly textFallback: boolean;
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
  /** The image stats. */
  memoryInfo?(): SceneMemoryInfo;
  /**
   * Warm the cache for `src` at a box (scene units), at the lowest priority.
   * `capabilities.images.prefetch`.
   */
  prefetchImage?(
    src: string,
    box?: { w?: number; h?: number; fit?: 'cover' | 'contain' | 'fill' },
  ): ScenePrefetch;
  /**
   * Free memory now (R8). `'moderate'`: every uploaded texture no node
   * wants, ignoring the grace period. `'critical'`: also decoded images
   * nobody wants, and (where `capabilities.images.cancel`) the loads in
   * flight that only the band or a prefetch asked for. Never a texture a
   * node wants. `capabilities.images.trim`.
   */
  trimMemory?(level: 'moderate' | 'critical'): void;
  /**
   * The texture byte budget (the critical threshold; a cleanup frees down
   * to its target ratio). `capabilities.images.trim`.
   */
  setImageMemoryBudget?(bytes: number): void;
  /**
   * Load again the wanted images whose last failure was transient (network,
   * timeout, 5xx, 408, 429): the sdk calls it when the device is back online.
   */
  retryImages?(): void;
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
