// Demand-driven presentation for the canvas plugin's contexts.
//
// The plugin puts a frame on screen only from a native vsync chain
// (AChoreographer) that every context starts in its constructor and re-posts
// on every vsync for as long as the context lives: the swap happens inside
// that callback, when something was drawn since the last one. Left running,
// the chain wakes the main thread every vsync while the scene is idle. The
// context's `continuousRenderMode` starts and stops the chain, and this module
// decides when: on while frames are requested, off a few vsyncs after the
// renderer goes idle. The scene surface's frame-rate vote follows the same
// switch. No NativeScript import: the host passes the calls.

/** Vsyncs between the renderer going idle and the stop: its last frame's swap comes first. */
export const STOP_AFTER_VSYNCS = 2;

const ON = 0;
const STOPPING = 1;
const OFF = 2;
const SUSPENDED = 3;
const DISPOSED = 4;

/**
 * The presentation of one GL context.
 *
 * @remarks
 * `setContinuous(on)` writes the context's `continuousRenderMode`.
 * `vote(on)`, when given, is called with the same value whenever the chain
 * starts or stops (not for the stop at creation, before anything was
 * voted): the host asks for the display's rate while the scene draws and
 * withdraws the request when it stops, once each, never per frame.
 * `postVsync(tick)` runs `tick` once on the next vsync of the main thread
 * (the host posts one reused callback to the thread's native choreographer,
 * which the plugin's chain is on); it is the only scheduling done here, and
 * only after an idle.
 *
 * - `frameRequested()` is called with every animation frame the loop asks
 *   for. Its cost while presenting is one comparison. It starts the chain
 *   when stopped, and cancels a stop that is counting down.
 * - `idle()` is called once the renderer has drawn its last frame, or has
 *   otherwise stopped drawing (a pause, a loop error). The chain stops after
 *   {@link STOP_AFTER_VSYNCS} vsyncs, so the native callback that swaps that
 *   frame runs first: the chain swaps a frame drawn in a vsync's callbacks on
 *   the next vsync, and the margin of one more covers a callback queue that
 *   runs in no fixed order against the chain's (the Java `Choreographer`
 *   fallback).
 * - `suspend()` stops at once (the app left the foreground) and keeps the
 *   chain stopped until `resume()`. A frame requested in between starts it
 *   on `resume()`: the renderer's pause asks for one frame to notice it is
 *   paused, and that request must not restart the chain in the background.
 *   The plugin's Canvas view also restarts the chain when it loads again
 *   (activity onStart), past `continuousRenderMode`; the frame the resumed
 *   renderer draws (bindLifecycle) ends in an idle that stops it.
 * - `dispose()` stops for good.
 *
 * The plugin starts the chain with the context; the presentation stops it at
 * once, until the first frame is requested.
 */
export function createPresentation({ setContinuous, postVsync, vote }) {
  let state = OFF;
  let remaining = 0;
  let posted = false;
  let requested = false;
  const turn = (on) => {
    setContinuous(on);
    if (vote !== undefined) vote(on);
  };
  const post = () => {
    if (posted) return;
    posted = true;
    postVsync(tick);
  };
  function tick() {
    posted = false;
    if (state !== STOPPING) return;
    remaining -= 1;
    if (remaining > 0) {
      post();
      return;
    }
    state = OFF;
    turn(false);
  }
  setContinuous(false);
  return {
    frameRequested() {
      if (state === ON) return;
      if (state === STOPPING) {
        state = ON;
      } else if (state === OFF) {
        state = ON;
        turn(true);
      } else if (state === SUSPENDED) {
        requested = true;
      }
    },
    idle() {
      if (state !== ON && state !== STOPPING) return;
      state = STOPPING;
      remaining = STOP_AFTER_VSYNCS;
      post();
    },
    suspend() {
      if (state === SUSPENDED || state === DISPOSED) return;
      const running = state !== OFF;
      state = SUSPENDED;
      requested = false;
      if (running) turn(false);
    },
    resume() {
      if (state !== SUSPENDED) return;
      state = OFF;
      if (requested) {
        requested = false;
        state = ON;
        turn(true);
      }
    },
    dispose() {
      if (state === DISPOSED) return;
      const running = state === ON || state === STOPPING;
      state = DISPOSED;
      if (running) turn(false);
    },
  };
}

/**
 * The renderer settings that tell a presentation when drawing stops, over
 * the app's `settings`: `presentOnIdle`, so the renderer calls
 * `Platform.present` when its loop goes idle or pauses, and a
 * `handleLoopError` that calls `idle` before the app's own handler. A frame
 * that throws with nothing left to draw leaves the loop asleep without an
 * idle; an error the loop recovers from is followed by a frame request,
 * which cancels the stop.
 */
export function presentationSettings(settings, idle) {
  const handle = settings.handleLoopError;
  return {
    presentOnIdle: true,
    handleLoopError(error) {
      idle();
      if (handle !== undefined) handle(error);
    },
  };
}

/**
 * Wraps `getContext` of a canvas that is never shown (SVG rasterization, the
 * renderer's probes) so that its context's vsync chain is stopped as soon as
 * the context exists: the plugin starts one for 2D contexts too, and an
 * off-screen canvas has nothing to present. Reads (`getImageData`, a bitmap
 * of the canvas) do not depend on the chain. Returns the canvas.
 */
export function offscreenCanvas(canvas) {
  const getContext = canvas.getContext;
  canvas.getContext = function (type, attributes) {
    const context = getContext.call(this, type, attributes);
    const native = context?.native;
    if (native !== undefined && native !== null)
      native.continuousRenderMode = false;
    return context;
  };
  return canvas;
}
