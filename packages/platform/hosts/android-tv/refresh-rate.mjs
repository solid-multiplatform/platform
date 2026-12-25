// The scene surface's frame-rate vote on Android.
import { Application } from '@nativescript/core';
import { highestRefreshRate } from '../nativescript/providers/android/display.ts';
import { sceneSurfaceView } from './surface.mjs';

/** `Surface.FRAME_RATE_COMPATIBILITY_DEFAULT`: what Android names for anything that is not video. */
const COMPATIBILITY_DEFAULT = 0;
/**
 * `Surface.FRAME_RATE_COMPATIBILITY_AT_LEAST` (API 36): the surface renders at
 * least this fast. Android's docs name it for "UIs, animations, scrolling and
 * fling".
 */
const COMPATIBILITY_AT_LEAST = 2;
/**
 * `Surface.CHANGE_FRAME_RATE_ONLY_IF_SEAMLESS` (API 31): the display switches
 * modes for the vote only when the switch shows nothing (no blank screen, no
 * HDMI resync). The two-argument call of API 30 behaves the same.
 */
export const CHANGE_FRAME_RATE_ONLY_IF_SEAMLESS = 0;
const AT_LEAST_API = 36;
/** API 31 added the three-argument `setFrameRate` with a switch strategy. */
const STRATEGY_API = 31;
/** API 30 added `Surface.setFrameRate`. */
const VOTE_API = 30;

/**
 * The scene surface's vote for the display's highest refresh rate, held only
 * while the scene draws.
 *
 * Android runs a display in a mode its policy picks from the votes of the
 * visible surfaces; a 120 Hz phone panel otherwise idles at 60 Hz, and
 * `vote(true)` asks for the highest rate the display has. The vote is
 * `ONLY_IF_SEAMLESS`: a mode switch the viewer would see (a TV blanking for
 * an HDMI resync) is never made for it. `vote(false)` withdraws it
 * (`setFrameRate(0, ...)`), so an idle scene lets the panel drop to its idle
 * rate. The presentation calls `vote` when the vsync chain starts and stops,
 * never per frame: each call is a transaction to SurfaceFlinger.
 *
 * A SurfaceView's Surface exists only between `surfaceCreated` and
 * `surfaceDestroyed`, and a new one carries no vote: the host calls
 * `surfaceCreated()` and a vote held then is cast again.
 *
 * - `sdk`: `Build.VERSION.SDK_INT`.
 * - `surface()`: the scene's Surface while it is valid; `undefined` before
 *   it is created; `null` when the scene draws into a TextureView, which has
 *   no Surface of its own to vote with.
 * - `rate()`: the display's highest refresh rate in Hz at the resolution it
 *   shows (a mode at another one is never a seamless switch), 0 when
 *   unknown. Read once per Surface.
 * - `log(line)`: each distinct line is logged once.
 */
export function createFrameRateVote({ sdk, surface, rate, log }) {
  const compatibility =
    sdk >= AT_LEAST_API ? COMPATIBILITY_AT_LEAST : COMPATIBILITY_DEFAULT;
  const logged = new Set();
  const once = (line) => {
    if (logged.has(line)) return;
    logged.add(line);
    log(line);
  };
  let armed = false;
  /** The current Surface holds the vote. */
  let held = false;
  let target = 0;
  const set = (on, current, hz) => {
    held = false;
    try {
      if (sdk >= STRATEGY_API)
        current.setFrameRate(
          hz,
          compatibility,
          CHANGE_FRAME_RATE_ONLY_IF_SEAMLESS,
        );
      else current.setFrameRate(hz, compatibility);
      held = on;
      once(
        on
          ? `vote ${hz} Hz on the scene surface (ONLY_IF_SEAMLESS, compatibility ${compatibility === COMPATIBILITY_AT_LEAST ? 'AT_LEAST' : 'DEFAULT'})`
          : 'clear the scene surface vote (setFrameRate 0)',
      );
    } catch (error) {
      once(`setFrameRate(${hz}) failed: ${error?.message ?? error}`);
    }
  };
  const cast = () => {
    if (sdk < VOTE_API) {
      once(`API ${sdk}: no per-surface frame-rate vote before API 30`);
      return;
    }
    const current = surface();
    if (current === null) {
      once(
        'the scene is a TextureView: no surface vote; only the window request (preferDisplayRefreshRate) applies',
      );
      return;
    }
    // Not created yet: surfaceCreated casts it.
    if (current === undefined || held) return;
    if (!(target > 0)) target = rate();
    if (!(target > 0)) {
      once('no refresh rate from the display yet');
      return;
    }
    set(true, current, target);
  };
  return {
    vote(on) {
      armed = on;
      if (on) {
        cast();
        return;
      }
      if (!held) return;
      held = false;
      const current = surface();
      // A Surface that is gone took its vote with it.
      if (current) set(false, current, 0);
    },
    surfaceCreated() {
      held = false;
      target = 0;
      if (armed) cast();
    },
  };
}

/**
 * The scene canvas's frame-rate vote: `vote(on)` for the presentation, and
 * `dispose()`. Listens to the canvas's `surfaceCreated` and nothing else.
 */
export function bindFrameRateVote(canvas) {
  const app = Application.android;
  const view = sceneSurfaceView(canvas);
  const voter = createFrameRateVote({
    sdk: android.os.Build.VERSION.SDK_INT,
    surface() {
      if (view === undefined) return null;
      const current = view.getHolder().getSurface();
      return current?.isValid() ? current : undefined;
    },
    rate() {
      try {
        return app ? highestRefreshRate(app) : 0;
      } catch {
        return 0;
      }
    },
    log(line) {
      try {
        android.util.Log.d('SolidRefresh', line);
      } catch {
        // A log that cannot be written must not stop the scene.
      }
    },
  });
  const created = () => voter.surfaceCreated();
  canvas.on('surfaceCreated', created);
  return {
    vote: voter.vote,
    dispose() {
      canvas.off('surfaceCreated', created);
      voter.vote(false);
    },
  };
}
