// The motion vocabulary: every timing the framework uses, per platform
// family, as data. Nothing else in packages/platform/src restates a duration,
// a delay, an easing or a spring (tests/contract-motion-literals.test.ts).
//
// Tokens are data only (numbers, `cubic-bezier()` strings and easing names,
// springs in Apple's form), never functions, so every backend runs them,
// Roku's compositor included. Each value has a source comment above it: the
// platform constant or resource it was read from, or "approx., unverified"
// and what it imitates. The unverified ones are the first to check against
// traces and devices.
import type { SceneSpring } from '@solid-multiplatform/renderer/contracts';
import { untrack } from 'solid-js';
import {
  useCapabilities,
  type PlatformCapabilities,
} from '../../sdk/capabilities.js';

export type MotionFamily = 'apple' | 'material' | 'tv' | 'desktop';

/**
 * What a run is for, which decides what Reduced Motion and the app's
 * animation switch do to it (core/motion/policy.ts): `ui` (the default) is
 * decoration and state changes, `scroll` is focus-driven and programmatic
 * scrolling, `gesture` is a run that continues what a finger did (momentum,
 * a rubber band's return, a sheet's settle).
 */
export type MotionRole = 'ui' | 'scroll' | 'gesture';

/** One timing: eased over a duration, or a spring. Times in ms. */
export type MotionSpec = (
  | { duration: number; easing: string; spring?: undefined }
  | { spring: SceneSpring; duration?: undefined; easing?: undefined }
) & { delay?: number; role?: MotionRole };

/**
 * A length a pose moves by: scene units, or a percentage of the node's own
 * laid-out width (X) or height (Y).
 */
export type PoseValue = number | `${number}%`;

/**
 * How a view looks before it enters or after it exits, as offsets from its
 * rest (core/motion/pose.ts): `alpha` and `scale` multiply the view's own,
 * `translateX`/`translateY` move it by a render offset that layout never
 * touches.
 */
export interface Pose {
  readonly alpha?: number;
  readonly translateX?: PoseValue;
  readonly translateY?: PoseValue;
  readonly scale?: number;
}

/**
 * A view's entrance and exit: from `from` to rest with `enter`, from rest to
 * `to` (`from` when unset) with `exit`. `fadeEnter`/`fadeExit` time alpha on
 * its own (Android's quick fades); without them alpha moves with the rest.
 */
export interface PresenceMotion {
  readonly from: Pose;
  readonly enter: MotionSpec;
  readonly to?: Pose;
  readonly exit: MotionSpec;
  readonly fadeEnter?: MotionSpec;
  readonly fadeExit?: MotionSpec;
}

/**
 * The entrances and exits every family has. A slide is named by the way the
 * view moves as it enters: `slide-up` comes from below.
 */
export type PresenceKind = 'fade' | 'scale' | 'slide-up' | 'slide-down';

/**
 * A screen's pose (`ScreenStack`): a `Pose` against the whole window, and how
 * strongly black covers the screen (0 to 1). A horizontal move is mirrored
 * for a right-to-left locale.
 */
export interface ScreenPose extends Pose {
  readonly dim?: number;
}

/**
 * How two screens change places. The arriving screen runs from `from` to
 * rest and the leaving one from rest to `to`, each on its own timing, and
 * the leaving one goes once both have run. What a `to` does not name stays
 * as it is: `{}` holds the leaving screen in place. `fade` times alpha on
 * its own.
 */
export interface ScreenMotion {
  readonly incoming: {
    readonly from: ScreenPose;
    readonly spec: MotionSpec;
    readonly fade?: MotionSpec;
  };
  readonly outgoing: {
    readonly to: ScreenPose;
    readonly spec: MotionSpec;
    readonly fade?: MotionSpec;
  };
  /** Draw the arriving screen over the leaving one, or under it. */
  readonly incomingOnTop: boolean;
  /**
   * Fill the window with the theme's background behind the two screens while
   * they move: for a motion that leaves a strip of the window uncovered.
   */
  readonly backdrop?: boolean;
}

/** The screen changes with a motion of their own; Forward plays `push`. */
export type ScreenMotionKind = 'push' | 'pop' | 'replace';

export interface MotionTokens {
  readonly family: MotionFamily;
  /** Opacity-only changes and focus rings. */
  readonly fade: MotionSpec;
  /** `transition: true`, `animate()` without settings, small in-place changes. */
  readonly standard: MotionSpec;
  /** Larger changes: a shared element's flight, an expanding card. */
  readonly emphasized: MotionSpec;
  /** Focus-driven scrolling (role `scroll`). */
  readonly scroll: MotionSpec;
  /** A released gesture settling (role `gesture`). */
  readonly release: MotionSpec;
  /** What Reduced Motion runs alpha and colour with; duration 0 lands them. */
  readonly reducedFade: MotionSpec;
  /**
   * A marquee scrolls `cycles` times per focus, holding `hold` ms at the start
   * of each, then rests on its ellipsized text.
   */
  readonly marquee: { readonly cycles: number; readonly hold: number };
  /** `Presence`, `useTransition` and `ScreenTransition` by kind. */
  readonly presence: Readonly<Record<PresenceKind, PresenceMotion>>;
  /** `ScreenStack` by kind of change. */
  readonly screen: Readonly<Record<ScreenMotionKind, ScreenMotion>>;
}

/**
 * An app's overrides for `setMotion`: a spec replaces the family's spec of
 * that name (a `scroll` or `release` without a role keeps its slot's role);
 * `marquee` is merged field by field, `presence` and `screen` kind by kind.
 */
export type MotionOverrides = Partial<
  Omit<MotionTokens, 'family' | 'marquee' | 'presence' | 'screen'>
> & {
  marquee?: Partial<MotionTokens['marquee']>;
  presence?: Partial<Record<PresenceKind, PresenceMotion>>;
  screen?: Partial<Record<ScreenMotionKind, ScreenMotion>>;
};

/** The arriving screen fades in over the leaving one, which holds still. */
export const crossfade = (spec: MotionSpec): ScreenMotion => ({
  incoming: { from: { alpha: 0 }, spec },
  outgoing: { to: {}, spec },
  incomingOnTop: true,
});

/** SwiftUI's spring presets, in the Apple form the scene contract takes. */
export const SPRINGS = {
  // SwiftUI `.smooth`: Spring(duration: 0.5, bounce: 0); withAnimation's default since iOS 17.
  smooth: { duration: 500, bounce: 0 },
  // SwiftUI `.snappy`: Spring(duration: 0.5, bounce: 0.15).
  snappy: { duration: 500, bounce: 0.15 },
  // SwiftUI `.bouncy`: Spring(duration: 0.5, bounce: 0.3).
  bouncy: { duration: 500, bounce: 0.3 },
} as const satisfies Record<string, SceneSpring>;

/**
 * A held key's tracking legs (primitives/utils/handleNavigation.ts): linear,
 * so consecutive legs join at a constant speed, each lasting `lead` times the
 * time since the previous repeat (never more than the step's own duration),
 * so a repeat that comes late still finds the leg running.
 */
export const TRACKING = {
  // A constant speed between repeats; SceneGraph runs `linear` natively.
  easing: 'linear',
  // Repeats every 80 ms, each up to 8 ms early or late, come 64 to 96 ms apart: 1.5 x 64 = 96, so a late repeat never finds the list stopped (tests/webgl/held-arrow.test.tsx; design 2.5's 1.25 stalled there).
  lead: 1.5,
} as const;

// SwiftUI `.smooth`: what withAnimation animates with, transitions included, since iOS 17.
const appleSmooth: MotionSpec = { spring: SPRINGS.smooth };
// approx., unverified: UINavigationController's push and pop, 0.35 s without overshoot.
const appleScreen: MotionSpec = { spring: { duration: 350, bounce: 0 } };

const apple: MotionTokens = {
  family: 'apple',
  // CATransaction's default duration (0.25 s) with kCAMediaTimingFunctionDefault, which is CSS `ease`.
  fade: { duration: 250, easing: 'ease' },
  // SwiftUI `.smooth`, the default spring of withAnimation.
  standard: appleSmooth,
  // SwiftUI `.snappy`.
  emphasized: { spring: SPRINGS.snappy },
  // approx., unverified: UIScrollView setContentOffset(_:animated:); an out-curve that carries a held key's speed (design 2.2).
  scroll: { duration: 250, easing: 'ease-out-cubic', role: 'scroll' },
  // approx., unverified: a critically damped settle after a finger lifts.
  release: { spring: { duration: 350, bounce: 0 }, role: 'gesture' },
  // approx., unverified: HIG Accessibility, Reduce Motion replaces movement with a short fade.
  reducedFade: { duration: 200, easing: 'ease-out' },
  // approx., unverified: tvOS and Music marquee titles scroll a few times, holding at the start.
  marquee: { cycles: 3, hold: 1500 },
  // SwiftUI transitions under withAnimation's default, symmetric (removal reverses insertion).
  presence: {
    // SwiftUI `.opacity`.
    fade: { from: { alpha: 0 }, enter: appleSmooth, exit: appleSmooth },
    // approx., unverified: SwiftUI `.scale(0.8).combined(with: .opacity)` (`.scale` alone starts at 0).
    scale: {
      from: { alpha: 0, scale: 0.8 },
      enter: appleSmooth,
      exit: appleSmooth,
    },
    // SwiftUI `.move(edge: .bottom).combined(with: .opacity)`: by the view's own height.
    'slide-up': {
      from: { alpha: 0, translateY: '100%' },
      enter: appleSmooth,
      exit: appleSmooth,
    },
    // SwiftUI `.move(edge: .top).combined(with: .opacity)`.
    'slide-down': {
      from: { alpha: 0, translateY: '-100%' },
      enter: appleSmooth,
      exit: appleSmooth,
    },
  },
  // UINavigationController: the pushed screen slides over the one below, which moves aside by about 30% and dims by about 10% (both approx., unverified); pop is the reverse.
  screen: {
    push: {
      incoming: { from: { translateX: '100%' }, spec: appleScreen },
      outgoing: { to: { translateX: '-30%', dim: 0.1 }, spec: appleScreen },
      incomingOnTop: true,
    },
    pop: {
      incoming: { from: { translateX: '-30%', dim: 0.1 }, spec: appleScreen },
      outgoing: { to: { translateX: '100%' }, spec: appleScreen },
      incomingOnTop: false,
    },
    // approx., unverified: the `fade` token, for a change that is neither way.
    replace: crossfade({ duration: 250, easing: 'ease' }),
  },
};

// AOSP interpolator/fast_out_extra_slow_in.xml has two segments; this is its single-bezier stand-in.
const activityCurve = 'cubic-bezier(0.2, 0, 0, 1)';
// The translate of AOSP res/anim/activity_{open,close}_{enter,exit}.xml.
const activitySlide: MotionSpec = { duration: 450, easing: activityCurve };

const material: MotionTokens = {
  family: 'material',
  // AOSP values/config.xml config_shortAnimTime (200); M3 standard easing cubic-bezier(0.2, 0, 0, 1).
  fade: { duration: 200, easing: 'cubic-bezier(0.2, 0, 0, 1)' },
  // M3 motionDurationMedium2 (300 ms) with the M3 standard easing.
  standard: { duration: 300, easing: 'cubic-bezier(0.2, 0, 0, 1)' },
  // M3 motionDurationLong2 (500 ms); AOSP fast_out_extra_slow_in is two segments, this is its single-bezier stand-in.
  emphasized: { duration: 500, easing: 'cubic-bezier(0.2, 0, 0, 1)' },
  // AOSP interpolator/decelerate_cubic.xml (factor 1.5: 1 - (1 - t)^3); duration approx., unverified.
  scroll: { duration: 250, easing: 'ease-out-cubic', role: 'scroll' },
  // approx., unverified: a critically damped settle, as OverScroller's spring-back.
  release: { spring: { duration: 350, bounce: 0 }, role: 'gesture' },
  // Settings > Remove animations is ANIMATOR_DURATION_SCALE 0: every animation lands.
  reducedFade: { duration: 0, easing: 'linear' },
  // approx., unverified: TextView's marquee repeats marqueeRepeatLimit (3 by default) times.
  marquee: { cycles: 3, hold: 1500 },
  // AOSP res/anim (android-37.2), config_activityDefaultDur 220 and config_activityShortDur 150.
  presence: {
    // AOSP popup_enter_material / popup_exit_material, alpha only: 220 interpolator/standard in, 150 standard_accelerate out.
    fade: {
      from: { alpha: 0 },
      enter: { duration: 220, easing: 'cubic-bezier(0.2, 0, 0, 1)' },
      exit: { duration: 150, easing: 'cubic-bezier(0.3, 0, 1, 1)' },
    },
    // AOSP grow_fade_in_center / shrink_fade_out_center: scale 0.9 over 220 decelerate_quint (approximated), alpha over 150 decelerate_cubic.
    scale: {
      from: { alpha: 0, scale: 0.9 },
      enter: { duration: 220, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
      exit: { duration: 220, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
      fadeEnter: { duration: 150, easing: 'ease-out-cubic' },
      fadeExit: { duration: 150, easing: 'ease-out-cubic' },
    },
    // AOSP popup_enter_material (translateY 20dp to 0, 220 standard) and popup_exit_material (0 to -10dp, 150 standard_accelerate): it leaves the way it came.
    'slide-up': {
      from: { alpha: 0, translateY: 20 },
      to: { alpha: 0, translateY: -10 },
      enter: { duration: 220, easing: 'cubic-bezier(0.2, 0, 0, 1)' },
      exit: { duration: 150, easing: 'cubic-bezier(0.3, 0, 1, 1)' },
    },
    // approx.: popup_enter_material / popup_exit_material mirrored.
    'slide-down': {
      from: { alpha: 0, translateY: -20 },
      to: { alpha: 0, translateY: 10 },
      enter: { duration: 220, easing: 'cubic-bezier(0.2, 0, 0, 1)' },
      exit: { duration: 150, easing: 'cubic-bezier(0.3, 0, 1, 1)' },
    },
  },
  // AOSP res/anim/activity_open_enter, activity_open_exit, activity_close_enter and activity_close_exit (android-37.2), the default activity change. Their <extend> stretches the windows' edge pixels over the strip the 96dp move uncovers; the backdrop fills it here.
  screen: {
    push: {
      incoming: {
        from: { translateX: 96, alpha: 0 },
        spec: activitySlide,
        fade: { duration: 83, easing: 'linear', delay: 50 },
      },
      outgoing: { to: { translateX: -96 }, spec: activitySlide },
      incomingOnTop: true,
      backdrop: true,
    },
    pop: {
      incoming: { from: { translateX: -96 }, spec: activitySlide },
      outgoing: {
        to: { translateX: 96, alpha: 0 },
        spec: activitySlide,
        fade: { duration: 83, easing: 'linear', delay: 35 },
      },
      incomingOnTop: false,
      backdrop: true,
    },
    // approx., unverified: the `fade` token, for a change that is neither way.
    replace: crossfade({ duration: 200, easing: 'cubic-bezier(0.2, 0, 0, 1)' }),
  },
};

// The tv column runs on Roku's compositor without the JS clock: eased
// curves SceneGraph has (outCubic, inOutCubic), no spring, delay, loop or
// repeat (tests/contract-motion-tokens.test.ts).
// SceneGraph outCubic; duration approx., unverified (the previous TV screen fade).
const tvFade: MotionSpec = { duration: 150, easing: 'ease-out-cubic' };
// SceneGraph inCubic; approx., unverified: a fade out that leaves quickly.
const tvFadeOut: MotionSpec = { duration: 150, easing: 'ease-in-cubic' };
// Every kind is a crossfade on alpha, which Roku's render thread runs.
const tvPresence: PresenceMotion = {
  from: { alpha: 0 },
  enter: tvFade,
  exit: tvFadeOut,
};

// SceneGraph outCubic; duration approx., unverified. Alpha only, for the same reason.
const tvScreen = crossfade({ duration: 200, easing: 'ease-out-cubic' });

const tv: MotionTokens = {
  family: 'tv',
  // SceneGraph outCubic; duration approx., unverified (the previous TV screen fade).
  fade: tvFade,
  // SceneGraph outCubic; approx., unverified.
  standard: { duration: 200, easing: 'ease-out-cubic' },
  // SceneGraph inOutCubic; approx., unverified.
  emphasized: { duration: 300, easing: 'ease-in-out-cubic' },
  // SceneGraph outCubic, one curve for both directions; approx., unverified.
  scroll: { duration: 250, easing: 'ease-out-cubic', role: 'scroll' },
  // approx.: TV hosts have no touch drags; eased so that no tv token needs the JS clock.
  release: { duration: 350, easing: 'ease-out-cubic', role: 'gesture' },
  // SceneGraph outCubic; approx., unverified.
  reducedFade: { duration: 150, easing: 'ease-out-cubic' },
  // approx., unverified: TV title marquees scroll a few times, holding at the start.
  marquee: { cycles: 3, hold: 1500 },
  // Alpha only, on curves SceneGraph runs natively: until Roku runs translate and scale natively, a TV view fades in place.
  presence: {
    fade: tvPresence,
    scale: tvPresence,
    'slide-up': tvPresence,
    'slide-down': tvPresence,
  },
  // approx., unverified: TV screens change by a crossfade, the same both ways; on the leaving screen nothing runs.
  screen: { push: tvScreen, pop: tvScreen, replace: tvScreen },
};

// approx., unverified: a short web UI fade.
const desktopFade: MotionSpec = { duration: 150, easing: 'ease-out' };
// The M3 standard easing.
const m3Standard = 'cubic-bezier(0.2, 0, 0, 1)';
// approx., unverified: the M3 standard curve at a desktop pace.
const desktopStandard: MotionSpec = { duration: 200, easing: m3Standard };
// approx., unverified: an exit shorter than its entrance that speeds up as it leaves.
const desktopExit: MotionSpec = { duration: 150, easing: 'ease-in' };

// approx., unverified: a page change on a desktop is a short fade.
const desktopScreen = crossfade({ duration: 200, easing: 'ease-out' });

const desktop: MotionTokens = {
  family: 'desktop',
  // approx., unverified: a short web UI fade.
  fade: desktopFade,
  // approx., unverified: the M3 standard curve at a desktop pace.
  standard: desktopStandard,
  // approx., unverified: the M3 standard curve, longer.
  emphasized: { duration: 300, easing: 'cubic-bezier(0.2, 0, 0, 1)' },
  // approx., unverified: an out-curve that carries a held key's speed.
  scroll: { duration: 200, easing: 'ease-out-cubic', role: 'scroll' },
  // approx., unverified: a critically damped settle after a finger lifts.
  release: { spring: { duration: 350, bounce: 0 }, role: 'gesture' },
  // approx., unverified: prefers-reduced-motion keeps a short fade.
  reducedFade: { duration: 150, easing: 'ease-out' },
  // approx., unverified: a few cycles, holding at the start.
  marquee: { cycles: 3, hold: 1500 },
  // approx., unverified: short web UI entrances; dialogs and popovers grow from 0.96, slides move 24 units.
  presence: {
    fade: { from: { alpha: 0 }, enter: desktopFade, exit: desktopExit },
    scale: {
      from: { alpha: 0, scale: 0.96 },
      enter: desktopStandard,
      exit: desktopExit,
    },
    'slide-up': {
      from: { alpha: 0, translateY: 24 },
      enter: desktopStandard,
      exit: desktopExit,
    },
    'slide-down': {
      from: { alpha: 0, translateY: -24 },
      enter: desktopStandard,
      exit: desktopExit,
    },
  },
  // approx., unverified: the same fade both ways.
  screen: { push: desktopScreen, pop: desktopScreen, replace: desktopScreen },
};

/** Each family's tokens, as shipped. */
export const MOTION_FAMILIES: Readonly<Record<MotionFamily, MotionTokens>> = {
  apple,
  material,
  tv,
  desktop,
};

const TV_TARGETS: readonly PlatformCapabilities['target'][] = [
  'roku',
  'android-tv',
  'apple-tv',
  'tizen',
  'webos',
  'vizio',
  'ps4',
];

/** The family of a host: phones by OS, remote-first hosts are TV. */
export function motionFamilyOf(
  capabilities: PlatformCapabilities,
): MotionFamily {
  const target = capabilities.target;
  if (target === 'ios') return 'apple';
  if (target === 'android') return 'material';
  if (TV_TARGETS.includes(target) || capabilities.inputs.includes('remote'))
    return 'tv';
  return 'desktop';
}

let family: MotionFamily | undefined;
let overrides: MotionOverrides | undefined;
let resolved: MotionTokens | undefined;
let resolvedFor: PlatformCapabilities | undefined;

/**
 * The motion tokens of this host: its family's (from the capabilities the
 * host declared, unless `setMotion` chose one), with the app's overrides.
 * Resolved once and cached until the capabilities or the overrides change,
 * so the same spec object comes back every call. Not reactive: a prop write
 * reads it inside the render effect that writes the prop, which must not
 * re-run when the host's capabilities change.
 */
export function motion(): MotionTokens {
  const capabilities = untrack(useCapabilities);
  if (resolved !== undefined && resolvedFor === capabilities) return resolved;
  resolvedFor = capabilities;
  const base = MOTION_FAMILIES[family ?? motionFamilyOf(capabilities)];
  resolved = overrides === undefined ? base : override(base, overrides);
  return resolved;
}

/**
 * Choose a family (`setMotion('tv')`) or override tokens
 * (`setMotion({ standard: { duration: 180, easing: 'ease-out' } })`). Call
 * it before render: a list or a primitive reads its tokens when it is
 * created. Overrides add up across calls; choosing a family keeps them.
 */
export function setMotion(choice: MotionFamily | MotionOverrides): void {
  if (typeof choice === 'string') family = choice;
  else
    overrides =
      overrides === undefined
        ? choice
        : {
            ...overrides,
            ...choice,
            marquee: { ...overrides.marquee, ...choice.marquee },
            presence: { ...overrides.presence, ...choice.presence },
            screen: { ...overrides.screen, ...choice.screen },
          };
  resolved = undefined;
}

/** Back to the host's family and no overrides (tests). */
export function resetMotion(): void {
  family = undefined;
  overrides = undefined;
  resolved = undefined;
}

function override(base: MotionTokens, o: MotionOverrides): MotionTokens {
  return {
    family: base.family,
    fade: o.fade ?? base.fade,
    standard: o.standard ?? base.standard,
    emphasized: o.emphasized ?? base.emphasized,
    scroll: o.scroll ? withRole(o.scroll, 'scroll') : base.scroll,
    release: o.release ? withRole(o.release, 'gesture') : base.release,
    reducedFade: o.reducedFade ?? base.reducedFade,
    marquee: { ...base.marquee, ...o.marquee },
    presence:
      o.presence === undefined
        ? base.presence
        : { ...base.presence, ...o.presence },
    screen:
      o.screen === undefined ? base.screen : { ...base.screen, ...o.screen },
  };
}

function withRole(spec: MotionSpec, role: MotionRole): MotionSpec {
  return spec.role === undefined ? { ...spec, role } : spec;
}
