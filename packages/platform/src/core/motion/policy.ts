// The one gate every animation passes: `ElementNode.animate()` (and so
// `chain()`) through planRun, the `transition` prop through planProp, and
// shader transitions through `animate()`. Nothing else in the framework
// reads the reduced-motion preference or the app's switch to decide whether
// something moves.
//
// | role            | full | reduced                                              | off   |
// | --------------- | ---- | ---------------------------------------------------- | ----- |
// | `ui` (default)  | runs | alpha and colour fade with `reducedFade`; the rest   | lands |
// |                 |      | lands; a loop, repeat or reversing run lands         |       |
// | `scroll`        | runs | runs (UIKit and Android keep scrolling animated)     | lands |
// | `gesture`       | runs | runs (HIG: keep motion that tracks a gesture)        | runs  |
//
// Inside `withoutTransitions(fn)` everything lands, whatever the role.
import { untrack } from 'solid-js';
import { Config } from '../config.js';
import type { AnimationSettings } from '../intrinsicTypes.js';
import { wantsReducedMotion } from '../motionPreference.js';
import { transitionsSuspended } from '../transitionScope.js';
import { motion, type MotionSpec } from './tokens.js';

export type MotionPolicy = 'full' | 'reduced' | 'off';

/**
 * `'off'` while the app has turned animations off
 * (`Config.animationsEnabled = false`), `'reduced'` while the user asks for
 * less motion, `'full'` otherwise. A reactive reader runs again when the
 * user's setting changes; the run planners below read it untracked, so an
 * effect that animates is not re-run by it.
 */
export function motionPolicy(): MotionPolicy {
  if (!Config.animationsEnabled) return 'off';
  return wantsReducedMotion() ? 'reduced' : 'full';
}

/** Props Reduced Motion fades rather than lands: alpha and colours. */
function fades(prop: string): boolean {
  return prop === 'alpha' || prop.startsWith('color');
}

/** A run that only decorates: it repeats, or ends where it began. */
function repeats(settings: AnimationSettings): boolean {
  return (
    settings.loop === true ||
    settings.stopMethod === 'reverse' ||
    (settings.repeat !== undefined && settings.repeat > 1)
  );
}

// The settings a caller's settings become under Reduced Motion, one object
// per caller object, so a backend that keeps a run going while it is handed
// the same settings object (animateProp) keeps doing so. Rebuilt when the
// app changes the reducedFade token.
let reducedFor: MotionSpec | undefined;
let reduced = new WeakMap<AnimationSettings, AnimationSettings>();

/** `settings` with reducedFade's timing, or null when reducedFade lands. */
function reducedSettings(
  settings: AnimationSettings,
): AnimationSettings | null {
  const fade = motion().reducedFade;
  if (fade.spring === undefined && !(fade.duration > 0)) return null;
  if (fade !== reducedFor) {
    reducedFor = fade;
    reduced = new WeakMap();
  }
  let out = reduced.get(settings);
  if (out === undefined) {
    const copy: Record<string, unknown> = {};
    for (const key in settings)
      if (key !== 'spring' && key !== 'duration' && key !== 'easing')
        copy[key] = settings[key as keyof AnimationSettings];
    if (fade.spring !== undefined) copy.spring = fade.spring;
    else {
      copy.duration = fade.duration;
      copy.easing = fade.easing;
    }
    out = copy as AnimationSettings;
    reduced.set(settings, out);
  }
  return out;
}

/**
 * What one transition write of `prop` runs with: `settings` itself, the
 * Reduced Motion fade made from it (the same object for the same
 * `settings`), or null when the write lands at once. Allocates nothing once
 * a caller's settings have been seen.
 */
export function planProp(
  prop: string,
  settings: AnimationSettings,
): AnimationSettings | null {
  if (transitionsSuspended()) return null;
  const role = settings.role;
  if (role === 'gesture') return settings;
  const policy = untrack(motionPolicy);
  if (policy === 'full') return settings;
  if (policy === 'off') return null;
  if (role === 'scroll') return settings;
  if (!fades(prop) || repeats(settings)) return null;
  return reducedSettings(settings);
}

/**
 * What `animate(props, settings)` does: `run` animates with `settings`,
 * `land` is written at `start()`. Either may be null. The object is reused by
 * the next call: read it at once.
 */
export interface MotionPlan<P extends object> {
  land: P | null;
  run: P | null;
  settings: AnimationSettings;
}

const plan: MotionPlan<object> = { land: null, run: null, settings: {} };

function planned<P extends object>(
  land: P | null,
  run: P | null,
  settings: AnimationSettings,
): MotionPlan<P> {
  plan.land = land;
  plan.run = run;
  plan.settings = settings;
  return plan as MotionPlan<P>;
}

/**
 * The plan for a direct animation of several props. Allocates only to split
 * them, under Reduced Motion, into the fading ones that run and the rest
 * that land.
 */
export function planRun<P extends object>(
  props: P,
  settings: AnimationSettings,
): MotionPlan<P> {
  if (transitionsSuspended()) return planned(props, null, settings);
  const role = settings.role;
  if (role === 'gesture') return planned(null, props, settings);
  const policy = untrack(motionPolicy);
  if (policy === 'full') return planned(null, props, settings);
  if (policy === 'off') return planned(props, null, settings);
  if (role === 'scroll') return planned(null, props, settings);
  if (repeats(settings)) return planned(props, null, settings);
  const fade = reducedSettings(settings);
  if (fade === null) return planned(props, null, settings);
  let fading = 0;
  let still = 0;
  for (const key in props) {
    if (fades(key)) fading++;
    else still++;
  }
  if (fading === 0) return planned(props, null, settings);
  if (still === 0) return planned(null, props, fade);
  const run: Record<string, unknown> = {};
  const land: Record<string, unknown> = {};
  for (const key in props)
    (fades(key) ? run : land)[key] = (props as Record<string, unknown>)[key];
  return planned(land as P, run as P, fade);
}
