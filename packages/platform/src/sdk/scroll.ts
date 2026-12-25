import { createSignal, type Accessor } from 'solid-js';

/**
 * A wheel event's deltas in scene units. `deltaMode` 0 is pixels, 1 is lines
 * (16 units each, the CSS/W3C suggested line height) and 2 is pages (the
 * visible size the host passes). Hosts that already report layout pixels can
 * pass the event as it is. Native wheel momentum is carried by the platform's
 * events: this only converts units, it never adds an animation of its own.
 */
export function normalizeWheelDelta(
  event: {
    deltaX: number;
    deltaY: number;
    deltaMode?: number;
  },
  pageSize = 800,
): { x: number; y: number } {
  if (event.deltaMode === 1) {
    return { x: event.deltaX * 16, y: event.deltaY * 16 };
  }
  if (event.deltaMode === 2) {
    return { x: event.deltaX * pageSize, y: event.deltaY * pageSize };
  }
  return { x: event.deltaX, y: event.deltaY };
}

/**
 * One platform's scroll physics. Every scroll engine and velocity tracker
 * reads one profile; {@link UIKIT_PHYSICS} is the default on every host.
 * Rates are per millisecond, velocities in scene units per millisecond.
 */
export interface ScrollPhysics {
  /** Velocity a free deceleration keeps per millisecond. */
  readonly decelerationRate: number;
  /** Distance left a glide from rest into a snap slot keeps per millisecond. */
  readonly glideRate: number;
  /** Overshoot a bounce keeps per millisecond on its way back to the edge. */
  readonly bounceRate: number;
  /** The rubber band's coefficient `c` in `(1 - 1 / (x * c / d + 1)) * d`. */
  readonly rubberBand: number;
  /** Least raw 2-D speed of the last sample for a release to fling. */
  readonly minFlingVelocity: number;
  /** Largest release speed on each axis. */
  readonly maxFlingVelocity: number;
  /** Speed at which a deceleration's projection ends. */
  readonly velocityFloor: number;
  /** A pointer that has not moved for longer than this (ms, event time) has stopped: it releases at 0. */
  readonly stoppedAfterMs: number;
}

/** UIScrollView's physics. Each value names where it comes from. */
export const UIKIT_PHYSICS: ScrollPhysics = Object.freeze({
  // UIScrollViewDecelerationRateNormal, UIKit SDK header UIScrollView.h.
  decelerationRate: 0.998,
  // UIScrollViewDecelerationRateFast, same header.
  glideRate: 0.99,
  // Telegram-iOS UIKit decode: the ln(0.99) literal in
  // _getBouncingDecelerationOffset. Trace-pending.
  bounceRate: 0.99,
  // Grant Paul's published rubber-band formula; Telegram-iOS UIKit decode
  // (_rubberBandContentOffsetForOffset).
  rubberBand: 0.55,
  // Telegram-iOS UIKit decode §4, on the raw pre-blend 2-D speed.
  // Trace-pending.
  minFlingVelocity: 0.25,
  // AOSP ViewConfiguration.MAXIMUM_FLING_VELOCITY (8000 dp/s), applied as a
  // sanity cap.
  maxFlingVelocity: 8,
  // Telegram-iOS UIKit decode: scrollViewWillEndDragging's projection.
  velocityFloor: 0.01,
  // AOSP VelocityTracker ASSUME_POINTER_STOPPED_TIME; Compose
  // AssumePointerMoveStoppedMilliseconds.
  stoppedAfterMs: 40,
});

/**
 * Movement, in scene units, before a nested gesture locks to one axis.
 * Unsourced; the scene pointer's 8-unit slop replaces it with the touch
 * router (scroll design 2.8).
 */
export const AXIS_LOCK_SLOP = 10;

/**
 * Samples closer than this, in ms on the gesture's clock, are one instant: the
 * velocity is measured to the next sample, which keeps their movement.
 * Engineering guard: one event time per input frame (6a461513; motion-core-14).
 */
const SAME_INSTANT_MS = 1;
/**
 * The stop rule's allowance when a gesture's times are dispatch times (the
 * host gave none): one 60 Hz frame of JS lateness. Engineering
 * (scroll-physics-01's verifier).
 */
const DISPATCH_LATENESS_MS = 16.7;
/**
 * UIPanGestureRecognizer's drag blend: `0.2 * current + 0.8 * previous raw
 * sample`. Telegram-iOS UIKit decode.
 */
const DRAG_BLEND_CURRENT = 0.2;
/**
 * UIKit's release low-pass, `0.75 * previous blend + 0.25 * latest`, applied
 * only when the previous blend is not zero. Telegram-iOS UIKit decode §4 and
 * its 2026-08-10 correction.
 */
const RELEASE_BLEND_PREVIOUS = 0.75;
/**
 * A settle is finished within half a scene unit of its target. Engineering
 * tolerance, below one device pixel at scale >= 0.5.
 */
const SETTLE_EPSILON = 0.5;
/**
 * A bounce also needs its speed under this, in units/ms, to rest. Engineering
 * tolerance; trace-pending.
 */
const BOUNCE_REST_SPEED = 0.05;
/**
 * A snap fling travels at least this far, else the release glides into the
 * slot. Engineering: below it the flight is invisible.
 */
const MIN_SNAP_FLIGHT = 1;
/**
 * A programmatic glide leaves this fraction of its distance at its duration's
 * end. Engineering: an iOS-shaped ease-out that is visibly done by then.
 */
const GLIDE_REMAINING = 0.001;
/**
 * Stretch past the leading edge that refreshes: AndroidX
 * SwipeRefreshLayout's DEFAULT_CIRCLE_TARGET, 64 dp.
 */
const PULL_TO_REFRESH_DISTANCE = 64;
/**
 * A driverless engine's largest frame step, in ms. Engineering guard: a
 * background tab's frame must not jump the content.
 */
const MAX_FRAME_MS = 64;

const defaultNow = () =>
  typeof performance === 'undefined' ? Date.now() : performance.now();

/**
 * The standard rubber-band function from the UIScrollView guides:
 * `f(x, d, c) = (x * d * c) / (d + c * x)`, where `x` is the distance past
 * the edge, `d` the viewport's length on the axis and `c` the coefficient.
 * It approaches but never reaches `d` — the content cannot be dragged away
 * forever.
 */
export function rubberBandDistance(
  distance: number,
  dimension: number,
  coefficient = UIKIT_PHYSICS.rubberBand,
): number {
  if (distance === 0) return 0;
  const d = Math.max(1, dimension);
  return (distance * d * coefficient) / (d + coefficient * Math.abs(distance));
}

/**
 * The inverse of {@link rubberBandDistance}: the distance past the edge whose
 * stretch is `stretch`, `x = f * d / (c * (d - f))`. A stretch the rubber
 * band cannot reach (a bounce can overshoot further) is taken just inside it.
 */
function rubberBandInverse(
  stretch: number,
  dimension: number,
  coefficient: number,
): number {
  if (stretch === 0) return 0;
  const d = Math.max(1, dimension);
  const f = Math.min(Math.abs(stretch), d - SETTLE_EPSILON);
  return (Math.sign(stretch) * f * d) / (coefficient * (d - f));
}

/**
 * UIKit's projection: how far a fling with `velocity` (scene units per
 * millisecond) travels under the exponential decay, integrated down to the
 * velocity floor — `(|v| - floor) / |ln(rate)|`.
 */
export function flingDistance(
  velocity: number,
  rate = UIKIT_PHYSICS.decelerationRate,
  floor = UIKIT_PHYSICS.velocityFloor,
): number {
  const speed = Math.abs(velocity) - floor;
  if (speed <= 0) return 0;
  return (Math.sign(velocity) * speed) / -Math.log(rate);
}

/**
 * The axis a nested gesture locks to once it has moved `slop` units: `'x'` or
 * `'y'` for the dominant direction, `undefined` below the slop. Ties go to
 * the horizontal axis. Used with {@link lockDragAxis}.
 */
export function chooseDragAxis(
  dx: number,
  dy: number,
  slop = AXIS_LOCK_SLOP,
): 'x' | 'y' | undefined {
  if (dx * dx + dy * dy < slop * slop) return undefined;
  return Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
}

/**
 * Pick a scroller for a drag from axis values ordered innermost first. Returns
 * the index of the innermost scroller on the gesture's dominant axis, or `-1`
 * when the gesture has not left the slop or no nested scroller has that axis
 * (the gesture is then swallowed rather than moving a perpendicular view).
 */
export function lockDragAxis(
  axes: readonly ('x' | 'y')[],
  dx: number,
  dy: number,
  slop = AXIS_LOCK_SLOP,
): number {
  const axis = chooseDragAxis(dx, dy, slop);
  if (axis === undefined) return -1;
  for (let i = 0; i < axes.length; i++) {
    if (axes[i] === axis) return i;
  }
  return -1;
}

/**
 * A pointer's release velocity, the way UIKit measures it, with the guards
 * Android's VelocityTracker adds. One tracker follows one gesture at a time.
 *
 * Times are the host's event times, in ms. A gesture started without a time
 * runs on the tracker's own clock instead (dispatch times, "synthetic"), and
 * its stop rule allows one frame of lateness. The two clocks never mix within
 * a gesture.
 *
 * - Samples less than 1 ms apart are one instant: the velocity is measured
 *   to the next sample, so their movement is kept and no burst explodes.
 * - While dragging, each axis blends `0.2 * sample + 0.8 * previous sample`.
 * - At release, a pointer that has not moved for over
 *   {@link ScrollPhysics.stoppedAfterMs} releases at 0. Otherwise each axis
 *   releases `0.75 * previous blend + 0.25 * latest blend` (the latest alone
 *   when the previous is 0), capped at {@link ScrollPhysics.maxFlingVelocity}.
 * - The release flings only if the pointer had not stopped and the last
 *   sample's raw 2-D speed reaches {@link ScrollPhysics.minFlingVelocity}.
 */
export interface VelocityTracker {
  /**
   * A gesture begins at (`x`, `y`). Pass the event's `time` to run it on the
   * host's clock; leave it out and the tracker reads its own clock for every
   * sample of the gesture. `synthetic` marks given times as dispatch times.
   */
  start(x: number, y: number, time?: number, synthetic?: boolean): void;
  /** The pointer is at (`x`, `y`) at `time`. */
  move(x: number, y: number, time?: number): void;
  /**
   * The pointer lifted at (`x`, `y`) at `time`. A lift away from the last
   * sample is a sample; one at the same place adds nothing (Android's
   * VelocityTracker skips ACTION_UP the same way).
   */
  end(x: number, y: number, time?: number): void;
  /**
   * Velocity on `axis` in units/ms, positive where the coordinate grows.
   * While tracking, the release the blends give now; after `end`, the
   * release velocity.
   */
  velocity(axis: 'x' | 'y'): number;
  /** After `end`: the release is a fling. */
  flings(): boolean;
}

/**
 * Creates the framework's {@link VelocityTracker}. `now` is the clock of a
 * gesture started without times; it defaults to `performance.now`.
 */
export function createVelocityTracker(
  physics: Partial<ScrollPhysics> = {},
  now: () => number = defaultNow,
): VelocityTracker {
  const stoppedAfter = physics.stoppedAfterMs ?? UIKIT_PHYSICS.stoppedAfterMs;
  const maxFling = physics.maxFlingVelocity ?? UIKIT_PHYSICS.maxFlingVelocity;
  const minFling = physics.minFlingVelocity ?? UIKIT_PHYSICS.minFlingVelocity;
  // The clock: this gesture reads `now()` itself, or takes the given times;
  // `lateness` is the stop rule's allowance for dispatch times.
  let ownClock = false;
  let lateness = 0;
  // The anchor: the last sample a velocity was measured to.
  let anchorX = 0;
  let anchorY = 0;
  let anchorTime = 0;
  // The latest position and time seen, a merged sample included.
  let lastX = 0;
  let lastY = 0;
  let lastTime = 0;
  let movedAt = 0;
  let samples = 0;
  let rawX = 0;
  let rawY = 0;
  let blendX = 0;
  let blendY = 0;
  let previousX = 0;
  let previousY = 0;
  let ended = false;
  let releaseX = 0;
  let releaseY = 0;
  let fling = false;

  const clock = (time: number | undefined) =>
    ownClock ? now() : (time ?? lastTime);

  function sample(x: number, y: number, t: number) {
    if (x !== lastX || y !== lastY) movedAt = t;
    lastX = x;
    lastY = y;
    lastTime = t;
    const dt = t - anchorTime;
    if (dt < SAME_INSTANT_MS) return;
    const vx = (x - anchorX) / dt;
    const vy = (y - anchorY) / dt;
    previousX = blendX;
    previousY = blendY;
    if (samples === 0) {
      blendX = vx;
      blendY = vy;
    } else {
      blendX = DRAG_BLEND_CURRENT * vx + (1 - DRAG_BLEND_CURRENT) * rawX;
      blendY = DRAG_BLEND_CURRENT * vy + (1 - DRAG_BLEND_CURRENT) * rawY;
    }
    rawX = vx;
    rawY = vy;
    anchorX = x;
    anchorY = y;
    anchorTime = t;
    samples++;
  }

  const lowPass = (previous: number, latest: number) =>
    previous !== 0
      ? RELEASE_BLEND_PREVIOUS * previous +
        (1 - RELEASE_BLEND_PREVIOUS) * latest
      : latest;

  const cap = (v: number) => Math.max(-maxFling, Math.min(maxFling, v));

  return {
    start(x, y, time, synthetic) {
      ownClock = time === undefined;
      lateness = ownClock || synthetic === true ? DISPATCH_LATENESS_MS : 0;
      const t = ownClock ? now() : time!;
      anchorX = lastX = x;
      anchorY = lastY = y;
      anchorTime = lastTime = movedAt = t;
      samples = 0;
      rawX = rawY = blendX = blendY = previousX = previousY = 0;
      ended = fling = false;
      releaseX = releaseY = 0;
    },
    move(x, y, time) {
      if (!ended) sample(x, y, clock(time));
    },
    end(x, y, time) {
      if (ended) return;
      const t = clock(time);
      if (x !== lastX || y !== lastY) sample(x, y, t);
      ended = true;
      const stopped = samples === 0 || t - movedAt > stoppedAfter + lateness;
      releaseX = stopped ? 0 : cap(lowPass(previousX, blendX));
      releaseY = stopped ? 0 : cap(lowPass(previousY, blendY));
      fling = !stopped && Math.hypot(rawX, rawY) >= minFling;
    },
    velocity(axis) {
      if (ended) return axis === 'x' ? releaseX : releaseY;
      return axis === 'x'
        ? cap(lowPass(previousX, blendX))
        : cap(lowPass(previousY, blendY));
    },
    flings: () => fling,
  };
}

/**
 * A pointer sample for {@link ScrollEngine.drag}: where, and when on the
 * gesture's clock. A scene pointer's `ScenePoint` is one.
 */
export interface DragSample {
  readonly x: number;
  readonly y: number;
  /** The host's event time in ms; see {@link VelocityTracker}. */
  readonly time?: number;
  /** `time` is a dispatch time, not the host's event time. */
  readonly synthetic?: boolean;
}

/**
 * What a run moves the content for, in motion's terms: a `gesture` run
 * continues the user's own gesture (fling, bounce, snap glide) and keeps its
 * motion under Reduced Motion, as UIKit and Android do; a `scroll` run is a
 * programmatic scroll and follows the motion policy.
 */
export type ScrollRunRole = 'gesture' | 'scroll';

/**
 * How a scroll engine moves its content in the renderer. With a driver the
 * renderer animates a fling, glide or bounce; without one the engine steps
 * the offset on `requestAnimationFrame`, which only tests and pages use.
 */
export interface ScrollDriver {
  /**
   * Moves the content to `offset` over `duration` ms, along `easing`, and
   * returns the run's controller, started. `role` says what the run is for.
   */
  animate(
    offset: number,
    duration: number,
    easing: (progress: number) => number,
    role: ScrollRunRole,
  ): { stop(): unknown; waitUntilStopped(): Promise<void> };
  /** Where the content is drawn now, as an offset. */
  read(): number;
}

export interface ScrollEngineOptions {
  axis: 'x' | 'y';
  /** Animates the content in the renderer; see {@link ScrollDriver}. */
  driver?: ScrollDriver;
  /** The physics; unset values come from {@link UIKIT_PHYSICS}. */
  physics?: Partial<ScrollPhysics>;
  /**
   * Snap slots in scene units, or a getter when the slot follows the items
   * (a `Row` snaps to item width + gap). `0` or `undefined` scrolls
   * continuously.
   */
  snap?: number | (() => number);
  /** Called after every offset change the engine makes. */
  onOffset?: (offset: number) => void;
  /** Called once when a drag, fling, snap or rubber-band return rests. */
  onSettle?: () => void;
  /** A vertical drag was released beyond the leading-edge refresh threshold. */
  onPullToRefresh?: () => void;
  /** Time source; tests pass a fake clock. Defaults to `performance.now`. */
  now?: () => number;
  /** Frame scheduler; tests pass a fake one. Defaults to `requestAnimationFrame`. */
  raf?: (callback: () => void) => number;
  /** Cancels a frame from `raf`. */
  cancelRaf?: (handle: number) => void;
}

/**
 * A pointer-driven scroll model: content follows a drag, stretches with a
 * rubber band past either edge, flings with exponential deceleration and
 * optionally snaps to a slot. It exposes one offset signal. A resting engine
 * has no frame, timer or listener.
 *
 * ```ts
 * const engine = createScrollEngine({ axis: 'x', snap: 220, driver });
 * engine.layout(contentWidth, viewportWidth);
 * engine.drag('start', point); // point: { x, y, time }
 * engine.drag('move', point);
 * engine.drag('end', point);
 * ```
 */
export interface ScrollEngine {
  /** Scroll offset: 0 at the start, `max` at the end. */
  readonly offset: Accessor<number>;
  /** Largest offset for the current content and viewport. */
  readonly max: Accessor<number>;
  /** True when no drag, fling, snap, return or catch is under way. */
  readonly settled: Accessor<boolean>;
  /**
   * Update the content and viewport lengths, plus the inset of the content
   * from the viewport's leading edge. Clamps an offset past the new maximum.
   */
  layout(content: number, visible: number, inset?: number): void;
  /** Move to a clamped offset; `duration` 0 (the default) applies at once. */
  to(value: number, duration?: number): void;
  /** Reveal `[start, end]` within the viewport, only as far as needed. */
  reveal(start: number, end: number, visible: number, duration?: number): void;
  /** Stop every frame and leave the offset where it is. */
  stop(): void;
  /**
   * A finger landed on the content. If it is moving (a fling, bounce or
   * glide), it stops where it is drawn, in bounds or not, and is held there
   * until a drag takes it or {@link release} lets it go. True when the
   * content was moving or is held: that press is a catch, not a tap.
   */
  catch(): boolean;
  /**
   * The finger that caught the content lifted without dragging it: the
   * content settles as a drag released at rest does (back inside the bounds,
   * into a snap slot, or where it is). Does nothing unless held.
   */
  release(): void;
  /** Set the offset without animating, for a writer outside the engine. */
  sync(value: number): void;
  /** Follow a pointer: `start`, `move`, `end` or `cancel`. */
  drag(phase: 'start' | 'move' | 'end' | 'cancel', point: DragSample): void;
  /**
   * Follow one axis of a pointer, after an axis lock decided it. `time` is
   * the event's time, as for {@link drag}.
   */
  dragAxis(
    phase: 'start' | 'move' | 'end' | 'cancel',
    value: number,
    time?: number,
  ): void;
  /** The release velocity in units per millisecond, in offset space. */
  velocity(): number;
}

type Mode = 'idle' | 'dragging' | 'held' | 'decel' | 'bounce' | 'glide';

/** The framework's touch scroller. One module and no new dependency. */
export function createScrollEngine(options: ScrollEngineOptions): ScrollEngine {
  const axis = options.axis;
  const physics: ScrollPhysics = { ...UIKIT_PHYSICS, ...options.physics };
  const RATE = physics.decelerationRate;
  const LN_RATE = Math.log(RATE);
  const LN_BOUNCE = Math.log(physics.bounceRate);
  const FLOOR = physics.velocityFloor;
  const now = options.now ?? defaultNow;
  const driver = options.driver;
  let raf = options.raf;
  let cancelRaf = options.cancelRaf;
  if (driver === undefined && raf === undefined) {
    // A driverless engine steps on the display's frames. A host without them
    // (Roku) must give the engine a driver: stepping on a timer ran every
    // flight in JS.
    if (typeof requestAnimationFrame !== 'function')
      throw new Error(
        'createScrollEngine: no requestAnimationFrame here; pass a `driver` that animates the content in the renderer',
      );
    raf = (callback) => requestAnimationFrame(callback);
  }
  if (cancelRaf === undefined && typeof cancelAnimationFrame === 'function')
    cancelRaf = (handle) => cancelAnimationFrame(handle);

  const tracker = createVelocityTracker(physics, now);

  const [offset, setOffset] = createSignal(0);
  const [max, setMax] = createSignal(0);
  const [settled, setSettled] = createSignal(true);

  let visible = 1;
  let frame = 0;
  let mode: Mode = 'idle';
  let lastTime = 0;

  // Drag state: the raw offset and pointer value the drag is measured from.
  let startOffset = 0;
  let startPointer = 0;

  // Flight state: the active velocity, the exponential curve, its snap
  // target in decel/glide, and the edge a bounce settles on.
  let velocity = 0;
  let flightRate = RATE;
  let flightTarget: number | null = null;
  let bounceEdge = 0;
  let glideTarget = 0;
  let glideRate = physics.glideRate;

  // A flight the driver runs: its controller, a token that outlives a
  // cancelled one, and the decay it follows, for `velocity()`.
  let flight: { stop(): unknown } | null = null;
  let flightRun = 0;
  let flightStart = 0;
  let flightVelocity = 0;
  let flightLn = 0;
  let flightTo = 0;

  const clamp = (value: number) => Math.max(0, Math.min(max(), value));

  function apply(value: number) {
    if (value !== offset()) {
      setOffset(value);
      options.onOffset?.(value);
    }
  }

  function stopFrames() {
    if (frame !== 0) {
      cancelRaf?.(frame);
      frame = 0;
    }
    if (flight !== null) {
      // Whoever stops a flight goes on from where the content is.
      const controller = flight;
      flight = null;
      flightRun++;
      controller.stop();
      apply(driver!.read());
    }
  }

  function drive(
    target: number,
    duration: number,
    easing: (progress: number) => number,
    role: ScrollRunRole,
    startVelocity: number,
    velocityLn: number,
    then: () => void,
  ) {
    if (!(duration > 0)) {
      then();
      return;
    }
    const run = ++flightRun;
    flightTo = target;
    flightStart = now();
    flightVelocity = startVelocity;
    flightLn = velocityLn;
    const controller = driver!.animate(target, duration, easing, role);
    flight = controller;
    void controller.waitUntilStopped().then(() => {
      if (run !== flightRun) return;
      flight = null;
      then();
    });
  }

  /** One renderer animation for an exponential deceleration or approach. */
  function fly(
    target: number,
    duration: number,
    rate: number,
    role: ScrollRunRole,
    startVelocity: number,
    then: () => void,
  ) {
    const ln = Math.log(rate);
    const span = Math.expm1(duration * ln);
    drive(
      target,
      duration,
      (p) => Math.expm1(p * duration * ln) / span,
      role,
      startVelocity,
      ln,
      then,
    );
  }

  /**
   * Starts the deceleration a release set up (`velocity`, `flightRate`,
   * `flightTarget`). With a driver its path is
   * known ahead: `x(t) = x0 + v * rate / (1 - rate) * (1 - rate^t)`, the sum
   * of the steps `decelStep` takes, until the velocity is under its floor or
   * the content meets an edge. Either is one animation.
   */
  function startDecel() {
    setSettled(false);
    mode = 'decel';
    const from = offset();
    const maxV = max();
    if (driver === undefined) {
      startFrames();
      return;
    }
    const rate = flightRate;
    const ln = Math.log(rate);
    const reach = (velocity * rate) / (1 - rate);
    const duration = Math.log(FLOOR / Math.abs(velocity)) / ln;
    const landing = from + reach * (1 - Math.exp(duration * ln));
    if (velocity < 0 ? landing < 0 : landing > maxV) {
      // The edge comes first: fly to it, then the bounce takes the speed
      // the content has there.
      const edge = landing < 0 ? 0 : maxV;
      const untilEdge = Math.log(1 - (edge - from) / reach) / ln;
      const speed = velocity * Math.exp(untilEdge * ln);
      fly(edge, untilEdge, rate, 'gesture', velocity, () => {
        velocity = speed;
        apply(edge);
        startBounce(edge);
      });
      return;
    }
    if (landing < 0 || landing > maxV) {
      // An inward release from overscroll can run out of speed outside the
      // edge. Decelerate there before starting the return.
      const speed = Math.sign(velocity) * FLOOR;
      fly(landing, duration, rate, 'gesture', velocity, () => {
        velocity = speed;
        apply(landing);
        startBounce(landing < 0 ? 0 : maxV);
      });
      return;
    }
    // A snap flight lands exactly on its slot; a free one on a whole unit.
    const target = clamp(
      flightTarget !== null ? flightTarget : Math.round(landing),
    );
    fly(target, duration, rate, 'gesture', velocity, () => {
      flightTarget = null;
      apply(target);
      settleDone();
    });
  }

  function startBounce(edge: number) {
    bounceEdge = edge;
    setSettled(false);
    mode = 'bounce';
    if (driver === undefined) {
      startFrames();
      return;
    }

    const over = offset() - edge;
    const speed = velocity;
    const decayLn = LN_RATE + LN_BOUNCE;
    const carry = (speed * RATE) / (1 - RATE);
    // Successive bounceStep updates compose into this distance at time t.
    const at = (t: number) =>
      Math.exp(t * LN_BOUNCE) * (over - carry * Math.expm1(t * LN_RATE));
    const turning = ((over + carry) * LN_BOUNCE) / (carry * decayLn);
    const peakTime =
      turning > 0 && turning < 1 ? Math.log(turning) / LN_RATE : 0;
    const peak = at(peakTime);
    const goesOut =
      peakTime > 0 && Math.sign(peak) === Math.sign(over || speed);
    const finish = () => {
      apply(edge);
      settleDone();
    };

    function returnToEdge(t: number, from: number) {
      // After the peak, find the same position and velocity tolerances as
      // bounceStep. The exponential envelope gives the search's upper bound.
      let low = Math.max(
        t,
        goesOut ? peakTime : 0,
        Math.log(BOUNCE_REST_SPEED / Math.abs(speed)) / decayLn,
      );
      let high = Math.max(
        low,
        Math.log(SETTLE_EPSILON / (Math.abs(over) + Math.abs(carry))) /
          LN_BOUNCE,
      );
      if (Math.abs(at(low)) <= SETTLE_EPSILON) high = low;
      while (high - low > 0.01) {
        const mid = (high + low) / 2;
        if (Math.abs(at(mid)) <= SETTLE_EPSILON) high = mid;
        else low = mid;
      }
      const duration = high - t;
      if (from === 0) finish();
      else
        drive(
          edge,
          duration,
          (p) => (p === 1 ? 1 : 1 - at(t + p * duration) / from),
          'gesture',
          speed * Math.exp(t * decayLn),
          decayLn,
          finish,
        );
    }

    // A tween needs distinct endpoints. A bounce starting at the edge
    // therefore reaches its peak in one run and returns in the next.
    if (over !== 0 || !goesOut) returnToEdge(0, over);
    else
      drive(
        edge + peak,
        peakTime,
        (p) => (at(p * peakTime) - over) / (peak - over),
        'gesture',
        speed,
        decayLn,
        () => returnToEdge(peakTime, peak),
      );
  }

  function settleDone() {
    stopFrames();
    mode = 'idle';
    velocity = 0;
    setSettled(true);
    options.onSettle?.();
  }

  function startFrames() {
    lastTime = now();
    if (frame === 0) frame = raf!(step);
  }

  function step() {
    const time = now();
    const dt = Math.max(0, Math.min(MAX_FRAME_MS, time - lastTime));
    lastTime = time;
    if (dt > 0) {
      if (mode === 'decel') decelStep(dt);
      else if (mode === 'bounce') bounceStep(dt);
      else if (mode === 'glide') glideStep(dt);
    }
    // A finishing mode called `settleDone` itself; a drag or a catch that
    // started mid-frame owns the scroller now. Either way, no next frame.
    if (mode === 'decel' || mode === 'bounce' || mode === 'glide')
      frame = raf!(step);
    else frame = 0;
  }

  /** `dx = v * rate * (1 - rate^dt) / (1 - rate)`, then `v *= rate^dt`. */
  function decelStep(dt: number) {
    const rate = flightRate;
    const decay = Math.exp(dt * Math.log(rate));
    const delta = (velocity * rate * (1 - decay)) / (1 - rate);
    const next = offset() + delta;
    const maxV = max();
    const inside = offset() >= 0 && offset() <= maxV;
    if (inside && (next < 0 || next > maxV)) {
      // A fling reaching an edge integrates to the edge, then hands the
      // frame remainder to the bounce spring.
      const edge = next < 0 ? 0 : maxV;
      const spent =
        Math.abs(delta) > 0 ? Math.abs((edge - offset()) / delta) : 1;
      velocity *= Math.exp(Math.min(1, Math.max(0, spent)) * dt * LN_RATE);
      apply(edge);
      bounceEdge = edge;
      mode = 'bounce';
      return;
    }
    if (!inside && (next < 0 ? velocity < 0 : next > maxV && velocity > 0)) {
      // Out of bounds and moving further out: the bounce owns this.
      bounceEdge = next < 0 ? 0 : maxV;
      mode = 'bounce';
      return;
    }
    apply(next);
    velocity *= decay;
    if (Math.abs(velocity) < FLOOR) {
      if (offset() < 0 || offset() > maxV) {
        bounceEdge = offset() < 0 ? 0 : maxV;
        mode = 'bounce';
      } else if (flightTarget !== null) {
        // A snap flight lands exactly on its slot.
        apply(clamp(flightTarget));
        flightTarget = null;
        settleDone();
      } else {
        apply(clamp(Math.round(offset())));
        settleDone();
      }
    }
  }

  /** The bounce: the overshoot contracts at the bounce rate with the carried velocity. */
  function bounceStep(dt: number) {
    const springK = Math.exp(dt * LN_BOUNCE);
    const decay = Math.exp(dt * LN_RATE);
    const edge = bounceEdge;
    const over = offset() - edge;
    const next =
      edge +
      over * springK +
      (velocity * RATE * springK * (1 - decay)) / (1 - RATE);
    velocity *= decay * springK;
    // A bounce carrying the content back across its edge hands off to a
    // free deceleration, as a fling released from an overscroll does.
    if (
      (edge === 0 && next > SETTLE_EPSILON && next < max()) ||
      (edge === max() && next < max() - SETTLE_EPSILON && next > 0)
    ) {
      apply(next);
      mode = 'decel';
      flightRate = RATE;
      return;
    }
    apply(next);
    if (
      Math.abs(next - edge) < SETTLE_EPSILON &&
      Math.abs(velocity) < BOUNCE_REST_SPEED
    ) {
      apply(edge);
      settleDone();
    }
  }

  /** An exponential approach to a target: `to()` and a slot settle. */
  function glideStep(dt: number) {
    const decay = Math.exp(dt * Math.log(glideRate));
    const current = offset();
    const next = glideTarget + (current - glideTarget) * decay;
    apply(next);
    if (Math.abs(next - glideTarget) < SETTLE_EPSILON) {
      apply(glideTarget);
      settleDone();
    }
  }

  function glideTo(target: number, rate: number, role: ScrollRunRole) {
    // A glide that takes a flight over starts where the content is.
    if (flight !== null) stopFrames();
    glideTarget = clamp(target);
    glideRate = rate;
    if (Math.abs(offset() - glideTarget) < SETTLE_EPSILON) {
      apply(glideTarget);
      settleDone();
      return;
    }
    setSettled(false);
    mode = 'glide';
    if (driver === undefined) {
      startFrames();
      return;
    }
    // `glideStep` multiplies the distance left by `rate` per ms until it is
    // under the settle epsilon: the same decay, known ahead.
    const left = Math.abs(offset() - glideTarget);
    fly(
      glideTarget,
      Math.log(SETTLE_EPSILON / left) / Math.log(rate),
      rate,
      role,
      0,
      () => {
        apply(glideTarget);
        settleDone();
      },
    );
  }

  /** The rubber-band offset for a raw dragged position. */
  function rubber(raw: number): number {
    const maxV = max();
    if (raw < 0) return -rubberBandDistance(-raw, visible, physics.rubberBand);
    if (raw > maxV)
      return maxV + rubberBandDistance(raw - maxV, visible, physics.rubberBand);
    return raw;
  }

  /** The raw dragged position whose rubber band is `value`: no jump on a catch. */
  function unrubber(value: number): number {
    const maxV = max();
    if (value < 0)
      return -rubberBandInverse(-value, visible, physics.rubberBand);
    if (value > maxV)
      return (
        maxV + rubberBandInverse(value - maxV, visible, physics.rubberBand)
      );
    return value;
  }

  function snapSize(): number {
    const snap = options.snap;
    const value = typeof snap === 'function' ? snap() : snap;
    return value !== undefined && value > 0 ? value : 0;
  }

  /** The snap slot nearest `value`, with the content's end as a slot too. */
  function nearestSnap(value: number, slot: number): number {
    const maxV = max();
    const rounded = Math.max(
      0,
      Math.min(maxV, Math.round(value / slot) * slot),
    );
    let best = rounded;
    let bestDistance = Math.abs(value - best);
    const distance = Math.abs(value - maxV);
    if (distance < bestDistance) {
      best = maxV;
      bestDistance = distance;
    }
    return best;
  }

  /**
   * The finger left the content with velocity `v` (offset space). `flings`
   * is the tracker's verdict; a velocity at or under the floor has nothing
   * to project.
   */
  function settleFrom(v: number, flings: boolean) {
    const fling = flings && Math.abs(v) > FLOOR;
    const maxV = max();
    const out = offset() < 0 || offset() > maxV;
    const inward = (offset() < 0 && v > 0) || (offset() > maxV && v < 0);
    const slot = snapSize();

    // Released past an edge: the bounce owns it, before any snap.
    if (out && !(fling && inward)) {
      flightTarget = null;
      velocity = inward ? 0 : v;
      startBounce(offset() < 0 ? 0 : maxV);
      return;
    }

    if (slot > 0) {
      // Only a fling projects: a release the tracker says does not fling
      // (it stopped, or its last sample was slow) settles from where the
      // finger left the content, as it does without slots, however fast the
      // blend still reads.
      const landing = offset() + (fling ? flingDistance(v, RATE, FLOOR) : 0);
      const target = nearestSnap(landing, slot);
      const distance = target - offset();
      if (
        fling &&
        Math.sign(distance) === Math.sign(v) &&
        Math.abs(distance) > MIN_SNAP_FLIGHT
      ) {
        // A fling: decay at the rate that lands exactly on the slot, the
        // same exponential curve UIKit's paging uses to reach its page.
        flightRate = Math.abs(distance) / (Math.abs(distance) + Math.abs(v));
        flightTarget = target;
        velocity = v;
        startDecel();
        return;
      }
      // Released slow or at rest: settle into the nearest slot.
      glideTo(target, physics.glideRate, 'gesture');
      return;
    }

    if (fling) {
      flightTarget = null;
      flightRate = RATE;
      velocity = v;
      startDecel();
      return;
    }
    // A drag that stops in bounds before release stays where the finger left it.
    apply(Math.round(offset()));
    settleDone();
  }

  function to(value: number, duration = 0) {
    if (duration <= 0) {
      stopFrames();
      mode = 'idle';
      velocity = 0;
      apply(clamp(value));
      settleDone();
      return;
    }
    // An exponential approach that covers all but GLIDE_REMAINING of the
    // distance in `duration` ms: an iOS-shaped ease for programmatic scrolls.
    glideTo(value, Math.exp(Math.log(GLIDE_REMAINING) / duration), 'scroll');
  }

  function reveal(
    start: number,
    end: number,
    viewportSize: number,
    duration = 0,
  ) {
    // A renderer-driven flight publishes its logical offset at rest. The
    // selection still needs to be compared with what's on screen now.
    const current = flight !== null ? driver!.read() : offset();
    if (start < current) to(start, duration);
    else if (end > current + viewportSize) to(end - viewportSize, duration);
  }

  function stop() {
    stopFrames();
    mode = 'idle';
    velocity = 0;
    setSettled(true);
  }

  /** The tracker measures the pointer; the content moves the other way. */
  const dragVelocity = () => 0 - tracker.velocity(axis);

  function dragAt(
    phase: 'start' | 'move' | 'end' | 'cancel',
    x: number,
    y: number,
    time: number | undefined,
    synthetic: boolean | undefined,
  ) {
    const value = axis === 'x' ? x : y;
    if (phase === 'start') {
      stopFrames();
      mode = 'dragging';
      flightTarget = null;
      velocity = 0;
      setSettled(false);
      // From where the content is drawn: past an edge, the raw position
      // whose rubber band is there, so a caught bounce does not jump.
      startOffset = unrubber(offset());
      startPointer = value;
      tracker.start(x, y, time, synthetic);
      return;
    }
    if (mode !== 'dragging') return;
    if (phase === 'move') {
      tracker.move(x, y, time);
      apply(rubber(startOffset - (value - startPointer)));
      return;
    }
    mode = 'idle';
    apply(rubber(startOffset - (value - startPointer)));
    if (phase === 'cancel') {
      // The platform took the gesture away: iOS animates back in bounds.
      const maxV = max();
      velocity = 0;
      if (offset() < -SETTLE_EPSILON || offset() > maxV + SETTLE_EPSILON) {
        startBounce(offset() < 0 ? 0 : maxV);
      } else {
        apply(clamp(offset()));
        settleDone();
      }
      return;
    }
    tracker.end(x, y, time);
    const refresh =
      axis === 'y' &&
      offset() <= -Math.min(PULL_TO_REFRESH_DISTANCE, visible / 4)
        ? options.onPullToRefresh
        : undefined;
    settleFrom(dragVelocity(), tracker.flings());
    refresh?.();
  }

  return {
    offset,
    max,
    settled,
    layout(content, visibleSize, inset = 0) {
      visible = Math.max(1, visibleSize);
      const next = Math.max(0, Math.max(0, content) + inset - visible);
      const previous = max();
      setMax(next);
      if (mode === 'idle' && offset() > next) apply(next);
      else if (flight !== null && next < previous && flightTo > next) {
        // The content shrank under a flight to past its new end.
        stopFrames();
        apply(clamp(offset()));
        settleDone();
      }
    },
    to,
    reveal,
    stop,
    catch() {
      if (mode === 'held') return true;
      if (mode !== 'decel' && mode !== 'bounce' && mode !== 'glide')
        return false;
      // Where it is drawn, in bounds or not; not settled until let go.
      stopFrames();
      mode = 'held';
      velocity = 0;
      flightTarget = null;
      return true;
    },
    release() {
      if (mode !== 'held') return;
      mode = 'idle';
      settleFrom(0, false);
    },
    sync(value) {
      stopFrames();
      mode = 'idle';
      velocity = 0;
      apply(clamp(value));
      setSettled(true);
    },
    drag(phase, point) {
      dragAt(phase, point.x, point.y, point.time, point.synthetic);
    },
    dragAxis(phase, value, time) {
      if (axis === 'x') dragAt(phase, value, 0, time, undefined);
      else dragAt(phase, 0, value, time, undefined);
    },
    velocity() {
      if (mode === 'dragging') return dragVelocity();
      // A flight in the renderer follows a decay the engine knows.
      return flight !== null
        ? flightVelocity * Math.exp((now() - flightStart) * flightLn)
        : velocity;
    },
  };
}
