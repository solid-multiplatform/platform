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
}

/**
 * An app's overrides for `setMotion`: a spec replaces the family's spec of
 * that name (a `scroll` or `release` without a role keeps its slot's role);
 * `marquee` is merged field by field.
 */
export type MotionOverrides = Partial<
  Omit<MotionTokens, 'family' | 'marquee'>
> & { marquee?: Partial<MotionTokens['marquee']> };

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

const apple: MotionTokens = {
  family: 'apple',
  // CATransaction's default duration (0.25 s) with kCAMediaTimingFunctionDefault, which is CSS `ease`.
  fade: { duration: 250, easing: 'ease' },
  // SwiftUI `.smooth`, the default spring of withAnimation.
  standard: { spring: SPRINGS.smooth },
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
};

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
};

// The tv column runs on Roku's compositor without the JS clock: eased
// curves SceneGraph has (outCubic, inOutCubic), no spring, delay, loop or
// repeat (tests/contract-motion-tokens.test.ts).
const tv: MotionTokens = {
  family: 'tv',
  // SceneGraph outCubic; duration approx., unverified (the previous TV screen fade).
  fade: { duration: 150, easing: 'ease-out-cubic' },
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
};

const desktop: MotionTokens = {
  family: 'desktop',
  // approx., unverified: a short web UI fade.
  fade: { duration: 150, easing: 'ease-out' },
  // approx., unverified: the M3 standard curve at a desktop pace.
  standard: { duration: 200, easing: 'cubic-bezier(0.2, 0, 0, 1)' },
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
  };
}

function withRole(spec: MotionSpec, role: MotionRole): MotionSpec {
  return spec.role === undefined ? { ...spec, role } : spec;
}
