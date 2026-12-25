import { flingDistance } from '../../sdk/scroll.js';
import type { BackDispatcher } from '../../sdk/shortcuts.js';
import type { KeyBridge } from './KeyBridge.js';
import type { LifecycleEvents } from './lifecycle.js';

/** A native view that takes gesture recognizers. */
export interface RemoteContainer {
  addGestureRecognizer(recognizer: object): void;
  removeGestureRecognizer(recognizer: object): void;
}

/**
 * The app's window, `Application.ios.window`. The recognizers go on its
 * root view controller's view: UIKit gathers a press's recognizers from
 * the views between the focused item and that view, and the window's own
 * see no press at all (measured on the tvOS 26.4 simulator). The focused
 * item is the Canvas view, which `@nativescript/canvas` makes focusable, so
 * every press has a responder, and the system gets what the recognizers
 * leave.
 */
export interface RemoteWindow extends RemoteContainer {
  rootViewController: { view: RemoteContainer } | null;
}

/** What {@link RemoteOptions.onPress} receives. */
export interface RemotePress {
  /**
   * The key name the bridge received, or `Backspace` for a Menu press given
   * to the Back dispatcher.
   */
  key: string;
  /**
   * `down` and `up` for a button held and released, `tap` for a button that
   * raises a press with no hold (Menu, play/pause), `back` for Menu given to
   * {@link RemoteOptions.back}, `glide` for a step of a finger moving on the
   * touch surface and `coast` for a step raised after it lifted.
   */
  phase: 'down' | 'up' | 'tap' | 'back' | 'glide' | 'coast';
  /**
   * True when a listener called `preventDefault()`, or, for `back`, when
   * the dispatcher took the press.
   */
  handled: boolean;
  /**
   * True when the press was left to the system: an unhandled
   * {@link RemoteOptions.passThrough} key, or a Menu press the dispatcher
   * did not take.
   */
  passed: boolean;
}

export interface RemoteOptions {
  /**
   * The host's Back dispatcher. With it, Menu is Back and never a key: each
   * press runs {@link BackDispatcher.handle} once when it begins, which goes
   * through the dispatcher's chain (registered handlers, one synthetic Back
   * through the focus path, screen history), and nothing reaches the bridge.
   * When nothing took the press, it goes to the system, which returns to
   * the Home screen: tvOS has no exit action of its own. Holding Menu is one
   * press.
   */
  back?: Pick<BackDispatcher, 'handle'>;
  /**
   * Keys whose unhandled press goes to the system. Default
   * `["Backspace", "MediaPlayPause"]`. A Menu (`Backspace`) the app does not
   * handle returns to the Home screen, as tvOS review expects, and an
   * unhandled play/pause reaches the system's media controls. A press is
   * handled when a `keydown` listener called `preventDefault()`: the focus
   * manager does for a handler that returned true when
   * `Config.preventDefaultOnHandledKeys` is set (the native host sets it),
   * and `bindMediaKeys` does for a key it maps. Not read for Menu when
   * {@link RemoteOptions.back} is set: the dispatcher's answer decides.
   */
  passThrough?: readonly string[];
  /** Called after every press the remote delivers, for logging. */
  onPress?: (press: RemotePress) => void;
  /**
   * Points of finger travel on the touch surface per arrow step. Default
   * 300, a guess: not tuned on a Siri Remote.
   */
  stepDistance?: number;
  /**
   * How fast a flick's coast slows: the share of its velocity left after
   * each millisecond. Default 0.998, `UIScrollView`'s normal deceleration
   * rate (a time constant of about 500 ms). The coast ends, as UIKit's does,
   * when its speed falls to the velocity floor (`UIKIT_PHYSICS`).
   */
  decay?: number;
  /**
   * The app's suspend event, `Application`: a coast still running when the
   * app leaves the foreground stops there, and does not finish on return.
   */
  lifecycle?: Pick<LifecycleEvents, 'on' | 'off'>;
}

export interface RemoteBinding {
  /** Removes the recognizers from the view. */
  unbind(): void;
}

interface PressKey {
  /** `UIPressType`. */
  type: number;
  key: string;
  /** The press is delivered as a tap: no hold, no repeats. */
  tap: boolean;
}

/** `UIPressType` of the Menu button (Back on the newer Siri Remote). */
const MENU_PRESS = 5;

/**
 * The Siri Remote's buttons by `UIPressType`, and the key each one is.
 * Menu is `Backspace`, the name SolidTV maps to `Back`, and a tap: one
 * press is one Back however long it is held, so holding it cannot pop
 * screen after screen. Play/pause is a tap too, since a media key that
 * repeated while held would surprise.
 */
const PRESS_KEYS: readonly PressKey[] = [
  { type: 0, key: 'ArrowUp', tap: false },
  { type: 1, key: 'ArrowDown', tap: false },
  { type: 2, key: 'ArrowLeft', tap: false },
  { type: 3, key: 'ArrowRight', tap: false },
  { type: 4, key: 'Enter', tap: false },
  { type: MENU_PRESS, key: 'Backspace', tap: true },
  { type: 6, key: 'MediaPlayPause', tap: true },
];

// UIGestureRecognizerState
const STATE_BEGAN = 1;
const STATE_CHANGED = 2;
const STATE_ENDED = 3;
const STATE_CANCELLED = 4;
const STATE_FAILED = 5;

const DEFAULT_PASS_THROUGH: readonly string[] = ['Backspace', 'MediaPlayPause'];

/** `UITouchType.Indirect`: the Siri Remote's touch surface. */
const TOUCH_INDIRECT = 1;
const DEFAULT_STEP_DISTANCE = 300;
/** `UIScrollView.DecelerationRate.normal`, per millisecond. */
const DEFAULT_DECAY = 0.998;
/** Points the finger travels before the glide picks its axis. */
const AXIS_LOCK = 24;
/**
 * The least time between two steps of the touch surface, in ms: about a
 * frame at 60 Hz. The focus manager drops an arrow repeat sooner than 16 ms
 * after the last one it took (`REPEAT_COALESCE_MS`).
 */
const STEP_INTERVAL = 16;

// The slice of the NativeScript iOS runtime this module touches, typed by
// the members used so the package carries no dependency on its typings and
// the tests can stand the globals in.

interface NativeArray<T> {
  readonly count: number;
  objectAtIndex(index: number): T;
}

interface NativeSet<T> {
  readonly allObjects: NativeArray<T>;
}

interface NativePress {
  readonly type: number;
}

interface NativeRecognizer {
  allowedPressTypes: number[];
  delegate: object | null;
  state: number;
}

interface NativePoint {
  readonly x: number;
  readonly y: number;
}

interface NativePanRecognizer {
  allowedTouchTypes: number[];
  delegate: object | null;
  readonly state: number;
  translationInView(view: object): NativePoint;
  velocityInView(view: object): NativePoint;
}

interface NativeClassOptions {
  name?: string;
  protocols?: object[];
  exposedMethods?: Record<string, { returns: unknown; params: unknown[] }>;
}

interface NativeClass<T extends object> {
  new (): T;
  alloc(): { initWithTargetAction(target: object, action: string): T };
  extend(methods: object, options?: NativeClassOptions): NativeClass<T>;
}

interface NativeRuntime {
  NSObject: NativeClass<object>;
  UIGestureRecognizer: NativeClass<NativeRecognizer>;
  UIPanGestureRecognizer: NativeClass<NativePanRecognizer>;
  UIGestureRecognizerDelegate: object;
  UIAccessibilityIsReduceMotionEnabled(): boolean;
  interop: { types: { void: unknown; id: unknown } };
}

function nativeRuntime(): NativeRuntime {
  const host = globalThis as unknown as Partial<NativeRuntime>;
  if (
    host.NSObject === undefined ||
    host.UIGestureRecognizer === undefined ||
    host.UIPanGestureRecognizer === undefined ||
    host.UIAccessibilityIsReduceMotionEnabled === undefined ||
    host.UIGestureRecognizerDelegate === undefined ||
    host.interop === undefined
  ) {
    throw new Error(
      'bindRemote needs the NativeScript iOS or tvOS runtime: UIGestureRecognizer is not defined',
    );
  }
  return host as NativeRuntime;
}

/**
 * One button of the remote: what its recognizer tells the bridge, or the
 * Back dispatcher for Menu when the host has one. The recognizer calls it
 * from `pressesBegan`, `pressesEnded` and `pressesCancelled`, and takes the
 * state each returns. A recognizer that fails leaves the press to the
 * responder chain and the system, and is not told when the press ends, so
 * a press that fails is over for the app when `began` returns. A press
 * stops the touch surface's glide before anything else, so a click on the
 * surface never also steps.
 */
class PressChannel {
  private down = false;
  /** The recognizer took the press and its end has not come yet. */
  pressed = false;

  constructor(
    readonly type: number,
    readonly key: string,
    private readonly tap: boolean,
    private readonly passThrough: boolean,
    private readonly bridge: KeyBridge,
    private readonly back: Pick<BackDispatcher, 'handle'> | null,
    private readonly report: (press: RemotePress) => void,
    private readonly interrupt: () => void,
  ) {}

  began(): number {
    this.interrupt();
    const state = this.press();
    this.pressed = state === STATE_BEGAN;
    return state;
  }

  ended(): number {
    return this.release(STATE_ENDED);
  }

  cancelled(): number {
    return this.release(STATE_CANCELLED);
  }

  private press(): number {
    if (this.back !== null) {
      // The dispatcher delivers the focus path's one Back itself. The focus
      // manager listens on the bridge, so a key there would be a second.
      const handled = this.back.handle() === true;
      this.report({ key: this.key, phase: 'back', handled, passed: !handled });
      return handled === true ? STATE_BEGAN : STATE_FAILED;
    }
    if (this.tap === true) {
      const handled = this.bridge.tap(this.key) === false;
      const passed = handled === false && this.passThrough === true;
      this.report({ key: this.key, phase: 'tap', handled, passed });
      return passed === true ? STATE_FAILED : STATE_BEGAN;
    }
    const handled = this.bridge.down(this.key) === false;
    if (handled === false && this.passThrough === true) {
      // Nothing took it: fail, so the press reaches the responder chain and
      // the system as one no recognizer consumed. No end is coming, hence
      // the release here.
      this.bridge.up(this.key);
      this.report({ key: this.key, phase: 'down', handled, passed: true });
      return STATE_FAILED;
    }
    this.down = true;
    this.report({ key: this.key, phase: 'down', handled, passed: false });
    return STATE_BEGAN;
  }

  private release(state: number): number {
    this.pressed = false;
    if (this.down === false) {
      return state;
    }
    this.down = false;
    const handled = this.bridge.up(this.key) === false;
    this.report({ key: this.key, phase: 'up', handled, passed: false });
    return state;
  }
}

/**
 * The touch surface. A finger moving on it steps an arrow for every
 * `stepDistance` points of travel along the axis it moved along first, in
 * either direction; a flick coasts on after the finger lifts. The arrow is
 * held on the bridge while the glide lasts: the first step is a `keydown`,
 * each later one a repeat, so a list follows it as it follows a held arrow,
 * and the `keyup` comes once the finger is up, the coast is over and every
 * step has been raised.
 *
 * The coast projects the release velocity `v` with exponential decay, as a
 * `UIScrollView` decelerates: after `t` ms it has gone `v·τ·(1 − e^(−t/τ))`,
 * and it ends where UIKit's does, when the speed has fallen to the velocity
 * floor, `(|v| − floor)·τ` from the release (`flingDistance`). Each step is a
 * one-shot timer set for the moment that distance crosses the step's
 * boundary; once the last has fired no timer is left.
 *
 * Steps are raised one frame apart at the closest: a finger or a coast that
 * passes two boundaries in one frame owes the second, which a one-shot timer
 * raises a frame later. Two focus moves in one frame would draw one, and the
 * focus manager drops an arrow repeat that comes sooner than that after the
 * last, so without the pacing a fast glide would lose steps.
 */
class Glide {
  /** 0 for x, 1 for y, -1 until the finger has gone far enough to tell. */
  private axis = -1;
  /** Travel along the axis at the last step boundary, in points. */
  private origin = 0;
  /** Travel along the axis now, in points. */
  private position = 0;
  /** A finger is on the surface: its steps are `glide`, later ones `coast`. */
  private touching = false;
  /** A button was pressed during this touch: its release does not coast. */
  private pressed = false;
  /** The arrow the glide holds on the bridge. */
  private key: string | null = null;
  /** Boundaries passed and not yet raised as steps, signed along the axis. */
  private owed = 0;
  /** `performance.now()` after the last step was raised. */
  private last = -Infinity;
  /** Raises the next owed step, a frame after the last. */
  private pacer: ReturnType<typeof setTimeout> | null = null;
  /** Fires when the coast crosses its next boundary. */
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** The coast's direction along the axis, 1 or -1. */
  private direction = 0;
  /** Points from the release to the coast's next step boundary. */
  private next = 0;
  /** Points the decay approaches and never reaches: `v·τ`. */
  private span = 0;
  /** Points from the release to where the coast ends. */
  private reach = 0;
  /** Milliseconds from the release to the step the timer is set for. */
  private at = 0;
  /** The decay's time constant, in milliseconds. */
  private readonly tau: number;
  private readonly tick = (): void => {
    this.coastStep();
  };
  private readonly paced = (): void => {
    this.pacer = null;
    this.drain();
  };

  constructor(
    private readonly bridge: KeyBridge,
    private readonly report: (press: RemotePress) => void,
    private readonly stepDistance: number,
    /** The share of the coast's speed left after each millisecond. */
    private readonly decay: number,
    /** Whether a button is down: the glide steps only while none is. */
    private readonly buttonDown: () => boolean,
    private readonly reduceMotion: () => boolean,
  ) {
    this.tau = -1 / Math.log(decay);
  }

  /** A button press began: the glide stops, and this touch will not coast. */
  interrupt(): void {
    this.stop();
    this.pressed = true;
  }

  /** The pan recognizer's action, for every state it reports. */
  panned(recognizer: NativePanRecognizer, view: object): void {
    const state = recognizer.state;
    if (state === STATE_BEGAN) {
      this.stop();
      this.touching = true;
      this.axis = -1;
      this.origin = 0;
      this.position = 0;
      this.pressed = this.buttonDown();
      this.move(recognizer.translationInView(view));
    } else if (state === STATE_CHANGED) {
      this.move(recognizer.translationInView(view));
    } else if (state === STATE_ENDED) {
      this.move(recognizer.translationInView(view));
      this.touching = false;
      this.coast(recognizer.velocityInView(view));
    } else {
      // Cancelled or failed: the touch is over, with nothing to coast.
      this.touching = false;
      this.stop();
    }
  }

  /** Ends the glide at once: no further step, and the arrow is released. */
  stop(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.pacer !== null) {
      clearTimeout(this.pacer);
      this.pacer = null;
    }
    this.owed = 0;
    this.release();
  }

  private move(translation: NativePoint): void {
    if (this.axis === -1) {
      const across = Math.abs(translation.x);
      const along = Math.abs(translation.y);
      if (across < AXIS_LOCK && along < AXIS_LOCK) {
        return;
      }
      this.axis = across >= along ? 0 : 1;
    }
    const position = this.axis === 0 ? translation.x : translation.y;
    this.position = position;
    if (this.buttonDown() === true) {
      // A finger clicking the surface moves a little: no step for that.
      this.origin = position;
      return;
    }
    const step = this.stepDistance;
    while (position - this.origin >= step) {
      this.origin += step;
      this.advance(1);
    }
    while (position - this.origin <= -step) {
      this.origin -= step;
      this.advance(-1);
    }
  }

  private coast(velocity: NativePoint): void {
    if (
      this.axis === -1 ||
      this.pressed === true ||
      this.buttonDown() === true ||
      this.reduceMotion() === true
    ) {
      this.settle();
      return;
    }
    // Points per millisecond along the axis.
    const speed = (this.axis === 0 ? velocity.x : velocity.y) / 1000;
    const direction = speed > 0 ? 1 : -1;
    const reach = Math.abs(flingDistance(speed, this.decay));
    // The boundary ahead in the coast's direction, from where the finger
    // lifted: the last boundary passed is `origin`, the next ones a step on
    // either side of it.
    const next = this.stepDistance - direction * (this.position - this.origin);
    if (!(next < reach)) {
      this.settle();
      return;
    }
    this.direction = direction;
    this.next = next;
    this.span = Math.abs(speed) * this.tau;
    this.reach = reach;
    this.at = 0;
    this.schedule();
  }

  private schedule(): void {
    // When v·τ·(1 − e^(−t/τ)) reaches `next`.
    const at = -this.tau * Math.log(1 - this.next / this.span);
    this.timer = setTimeout(this.tick, at - this.at);
    this.at = at;
  }

  private coastStep(): void {
    this.timer = null;
    this.next += this.stepDistance;
    if (this.next < this.reach) {
      this.schedule();
    }
    this.advance(this.direction);
  }

  /** A boundary passed: its step is raised now, or a frame after the last. */
  private advance(direction: number): void {
    this.owed += direction;
    this.drain();
  }

  private drain(): void {
    if (this.pacer !== null) {
      return;
    }
    if (this.owed === 0) {
      this.settle();
      return;
    }
    const wait = this.last + STEP_INTERVAL - performance.now();
    if (wait > 0) {
      this.pacer = setTimeout(this.paced, Math.ceil(wait));
      return;
    }
    const direction = this.owed > 0 ? 1 : -1;
    this.owed -= direction;
    this.step(direction);
    // After the listeners ran: the focus manager times its repeats from
    // when it took the key.
    this.last = performance.now();
    if (this.owed !== 0) {
      this.pacer = setTimeout(this.paced, STEP_INTERVAL);
    } else {
      this.settle();
    }
  }

  /** Lets the arrow go once the finger is up, the coast over and no step owed. */
  private settle(): void {
    if (
      this.touching === false &&
      this.timer === null &&
      this.pacer === null &&
      this.owed === 0
    ) {
      this.release();
    }
  }

  private step(direction: number): void {
    const phase = this.touching === true ? 'glide' : 'coast';
    const key =
      this.axis === 0
        ? direction > 0
          ? 'ArrowRight'
          : 'ArrowLeft'
        : direction > 0
          ? 'ArrowDown'
          : 'ArrowUp';
    let handled: boolean;
    if (key === this.key && this.bridge.isDown(key) === true) {
      handled = this.bridge.raiseRepeat(key) === false;
    } else {
      // The first step, or the finger turned back: a fresh press.
      this.release();
      this.key = key;
      handled = this.bridge.hold(key) === false;
    }
    this.report({ key, phase, handled, passed: false });
  }

  private release(): void {
    const key = this.key;
    if (key === null) {
      return;
    }
    this.key = null;
    // The bridge may have let it go already: its releaseAll on suspend.
    if (this.bridge.isDown(key) === true) {
      this.bridge.up(key);
    }
  }
}

interface PressRecognizer extends NativeRecognizer {
  channel?: PressChannel | null;
}

interface GlideTarget {
  onPan?: ((recognizer: NativePanRecognizer) => void) | null;
}

interface RemoteDelegate {
  /** The binding's pan recognizer. */
  pan?: object | null;
  /** A finger touched the surface. */
  onTouch?: (() => void) | null;
}

interface RemoteClasses {
  /** The runtime the classes were made for. */
  base: NativeClass<NativeRecognizer>;
  press: NativeClass<PressRecognizer>;
  glideTarget: NativeClass<GlideTarget>;
  delegate: NativeClass<RemoteDelegate>;
}

/**
 * The bindings in force. The runtime keeps a native object's JavaScript
 * side only while JavaScript holds it: a recognizer whose wrapper was
 * collected gets a fresh one, with no channel, when UIKit calls it, and
 * then sits undecided, which holds up the end of every press for the
 * responder chain and the system too. So a binding stays referenced here
 * until it is unbound, whatever the caller does with it.
 */
const liveBindings: RemoteBinding[] = [];

let classes: RemoteClasses | null = null;

function hasType(presses: NativeSet<NativePress>, type: number): boolean {
  const all = presses.allObjects;
  for (let i = 0; i < all.count; i++) {
    if (all.objectAtIndex(i).type === type) {
      return true;
    }
  }
  return false;
}

function channelOf(recognizer: PressRecognizer): PressChannel | null {
  const channel = recognizer.channel;
  return channel === undefined || channel === null ? null : channel;
}

function isPressRecognizer(recognizer: object): boolean {
  return channelOf(recognizer as PressRecognizer) !== null;
}

/**
 * The native classes, made once per runtime. A `UIGestureRecognizer`
 * subclass that overrides the press methods is the one recognizer that
 * reports a press began and ended per press type; `UITapGestureRecognizer`
 * reports neither, and the tvOS runtime has no press handling of its own.
 */
function remoteClasses(runtime: NativeRuntime): RemoteClasses {
  if (classes !== null && classes.base === runtime.UIGestureRecognizer) {
    return classes;
  }
  // Each override declares both parameters: the runtime matches a JS
  // method to a selector by name and parameter count, and one declared
  // with fewer is no override at all.
  const pressMethods: ThisType<PressRecognizer> & {
    pressesBeganWithEvent(presses: NativeSet<NativePress>, event: object): void;
    pressesEndedWithEvent(presses: NativeSet<NativePress>, event: object): void;
    pressesCancelledWithEvent(
      presses: NativeSet<NativePress>,
      event: object,
    ): void;
  } = {
    pressesBeganWithEvent(presses, _event) {
      const channel = channelOf(this);
      if (channel === null || hasType(presses, channel.type) === false) {
        return;
      }
      this.state = channel.began();
    },
    pressesEndedWithEvent(presses, _event) {
      const channel = channelOf(this);
      if (channel === null || hasType(presses, channel.type) === false) {
        return;
      }
      this.state = channel.ended();
    },
    pressesCancelledWithEvent(presses, _event) {
      const channel = channelOf(this);
      if (channel === null || hasType(presses, channel.type) === false) {
        return;
      }
      this.state = channel.cancelled();
    },
  };
  const press = runtime.UIGestureRecognizer.extend(pressMethods, {
    name: 'SolidTVPressRecognizer',
  }) as NativeClass<PressRecognizer>;

  const glideMethods: ThisType<GlideTarget> & {
    panned(recognizer: NativePanRecognizer): void;
  } = {
    panned(recognizer) {
      const onPan = this.onPan;
      if (onPan !== undefined && onPan !== null) {
        onPan(recognizer);
      }
    },
  };
  const glideTarget = runtime.NSObject.extend(glideMethods, {
    name: 'SolidTVGlideTarget',
    exposedMethods: {
      panned: {
        returns: runtime.interop.types.void,
        params: [runtime.interop.types.id],
      },
    },
  }) as NativeClass<GlideTarget>;

  const delegateMethods: ThisType<RemoteDelegate> & {
    gestureRecognizerShouldRecognizeSimultaneouslyWithGestureRecognizer(
      recognizer: object,
      other: object,
    ): boolean;
    gestureRecognizerShouldReceiveTouch(
      recognizer: object,
      touch: object,
    ): boolean;
  } = {
    // The buttons recognize together, one held while another is pressed,
    // and with the touch surface's pan. The pan never waits for a button:
    // a button's recognizer stays undecided until a press comes, so the pan
    // would wait for ever. A press that begins stops the glide instead.
    gestureRecognizerShouldRecognizeSimultaneouslyWithGestureRecognizer(
      recognizer,
      other,
    ) {
      const pan = this.pan;
      const ours = (each: object): boolean =>
        isPressRecognizer(each) === true ||
        (pan !== undefined && pan !== null && each === pan);
      return ours(recognizer) === true && ours(other) === true;
    },
    // Asked as a finger lands, before any recognizer sees the touch: it
    // stops a coast still running from the last flick.
    gestureRecognizerShouldReceiveTouch(_recognizer, _touch) {
      const onTouch = this.onTouch;
      if (onTouch !== undefined && onTouch !== null) {
        onTouch();
      }
      return true;
    },
  };
  const delegate = runtime.NSObject.extend(delegateMethods, {
    name: 'SolidTVRecognizerDelegate',
    protocols: [runtime.UIGestureRecognizerDelegate],
  }) as NativeClass<RemoteDelegate>;

  classes = {
    base: runtime.UIGestureRecognizer,
    press,
    glideTarget,
    delegate,
  };
  return classes;
}

const noReport = (): void => {};

/**
 * Turns the Siri Remote into bridge calls, and Menu into Back.
 *
 * @remarks
 * One recognizer per button, each allowed its own `UIPressType`, calls
 * {@link KeyBridge.down} when the press begins and {@link KeyBridge.up}
 * when it ends, so a held arrow repeats through the bridge's timer. The
 * arrows are `ArrowUp` to `ArrowRight` and select is `Enter`. Play/pause
 * is a tap of `MediaPlayPause`.
 *
 * The touch surface moves focus with the finger, as tvOS's own focus does:
 * a `UIPanGestureRecognizer` for indirect touches steps an arrow every
 * {@link RemoteOptions.stepDistance} points the finger travels along the
 * axis it moved along first, and a flick coasts on, slowing at
 * {@link RemoteOptions.decay} until UIKit's velocity floor, for a finite
 * number of further steps. Steps come a frame apart at the closest: one the
 * finger or the coast passes sooner is raised a frame after the last, so
 * the focus manager, which drops an arrow repeat sooner than that, takes
 * every one. The arrow is held while the glide lasts: one `keydown`, then
 * repeats, then one `keyup`. The next touch, any button press, Reduce Motion
 * (no coast at all), {@link RemoteOptions.lifecycle}'s suspend and
 * {@link RemoteBinding.unbind} each stop a coast; nothing is scheduled once
 * the last step has fired. While a button is down the surface steps nothing,
 * so a click is never also a step. The step distance and decay are
 * unverified on a Siri Remote.
 *
 * Menu goes to {@link RemoteOptions.back}, the host's Back dispatcher: one
 * `handle()` per press runs the dispatcher's documented chain (handlers the
 * screens registered, one synthetic Back through the focus path so an open
 * `Modal` closes, then the screen history), as the browser hosts' Back key
 * and the iOS edge swipe do, and puts no key on the bridge. Without a
 * dispatcher Menu is a tap of `Backspace` on the bridge. Either way one
 * press is one Back, however long it is held.
 *
 * A recognizer that recognizes consumes its press, so the app, not the
 * system, gets it. The exception is a press nothing took: a Menu the
 * dispatcher declined (at the root screen), or an unhandled
 * {@link RemoteOptions.passThrough} key. Its recognizer fails and the press
 * goes on to the responder chain and the system, which returns to the Home
 * screen for Menu and drives Now Playing for play/pause. On the bridge the
 * app decides per press by calling `preventDefault()` on the `keydown` it
 * handles.
 *
 * tvOS only: it needs the runtime's `UIGestureRecognizer`, and throws
 * without it. The Canvas view raises `keydown` and `keyup` of its own for
 * the presses the recognizers leave to it. Keep nothing: the binding stays
 * alive until {@link RemoteBinding.unbind}.
 */
export function bindRemote(
  bridge: KeyBridge,
  view: RemoteWindow,
  options?: RemoteOptions,
): RemoteBinding {
  const runtime = nativeRuntime();
  const native = remoteClasses(runtime);
  const passThrough =
    options === undefined || options.passThrough === undefined
      ? DEFAULT_PASS_THROUGH
      : options.passThrough;
  const report =
    options === undefined || options.onPress === undefined
      ? noReport
      : options.onPress;
  const back =
    options === undefined || options.back === undefined ? null : options.back;
  const stepDistance =
    options === undefined || options.stepDistance === undefined
      ? DEFAULT_STEP_DISTANCE
      : options.stepDistance;
  const decay =
    options === undefined || options.decay === undefined
      ? DEFAULT_DECAY
      : options.decay;
  const lifecycle =
    options === undefined || options.lifecycle === undefined
      ? null
      : options.lifecycle;
  // Either out of range would step for ever.
  if (!(stepDistance > 0) || stepDistance === Infinity) {
    throw new RangeError('bindRemote: stepDistance must be a positive number');
  }
  if (!(decay > 0 && decay < 1)) {
    throw new RangeError('bindRemote: decay must be between 0 and 1');
  }
  const container = view.rootViewController;
  const host: RemoteContainer = container === null ? view : container.view;

  const channels: PressChannel[] = [];
  const buttonDown = (): boolean => {
    for (let i = 0; i < channels.length; i++) {
      if ((channels[i] as PressChannel).pressed === true) {
        return true;
      }
    }
    return false;
  };
  const glide = new Glide(
    bridge,
    report,
    stepDistance,
    decay,
    buttonDown,
    () => runtime.UIAccessibilityIsReduceMotionEnabled() === true,
  );
  const interrupt = (): void => {
    glide.interrupt();
  };

  const delegate = new native.delegate();
  const pressRecognizers: PressRecognizer[] = [];
  for (let i = 0; i < PRESS_KEYS.length; i++) {
    const entry = PRESS_KEYS[i] as PressKey;
    const recognizer = new native.press();
    const channel = new PressChannel(
      entry.type,
      entry.key,
      entry.tap,
      passThrough.indexOf(entry.key) !== -1,
      bridge,
      entry.type === MENU_PRESS ? back : null,
      report,
      interrupt,
    );
    channels.push(channel);
    recognizer.channel = channel;
    recognizer.allowedPressTypes = [entry.type];
    recognizer.delegate = delegate;
    host.addGestureRecognizer(recognizer);
    pressRecognizers.push(recognizer);
  }

  const glideTarget = new native.glideTarget();
  const pan = runtime.UIPanGestureRecognizer.alloc().initWithTargetAction(
    glideTarget,
    'panned',
  );
  pan.allowedTouchTypes = [TOUCH_INDIRECT];
  pan.delegate = delegate;
  glideTarget.onPan = (recognizer: NativePanRecognizer): void => {
    glide.panned(recognizer, host);
  };
  delegate.pan = pan;
  delegate.onTouch = (): void => {
    glide.stop();
  };
  host.addGestureRecognizer(pan);
  const suspend = (): void => {
    glide.stop();
  };
  if (lifecycle !== null) {
    lifecycle.on('suspend', suspend);
  }

  const binding: RemoteBinding = {
    unbind(): void {
      const index = liveBindings.indexOf(binding);
      if (index !== -1) {
        liveBindings.splice(index, 1);
      }
      for (let i = 0; i < pressRecognizers.length; i++) {
        const recognizer = pressRecognizers[i] as PressRecognizer;
        host.removeGestureRecognizer(recognizer);
        recognizer.delegate = null;
        recognizer.channel = null;
      }
      host.removeGestureRecognizer(pan);
      pan.delegate = null;
      glideTarget.onPan = null;
      delegate.pan = null;
      delegate.onTouch = null;
      glide.stop();
      if (lifecycle !== null) {
        lifecycle.off('suspend', suspend);
      }
    },
  };
  liveBindings.push(binding);
  return binding;
}
