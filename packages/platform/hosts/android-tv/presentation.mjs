// Demand-driven presentation for the canvas plugin's contexts.
//
// The plugin puts a frame on screen only from a native vsync chain
// (AChoreographer) that every context starts in its constructor and re-posts
// on every vsync for as long as the context lives: the swap happens inside
// that callback, when something was drawn since the last one. Left running,
// the chain wakes the main thread every vsync while the scene is idle. The
// context's `continuousRenderMode` starts and stops the chain, and this module
// decides when: on while frames are requested, off a few vsyncs after the
// renderer goes idle. No NativeScript import: the host passes the two calls.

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
 * `postVsync(tick)` runs `tick` once on the next vsync of the main thread
 * (the host passes `Choreographer.postFrameCallback` through one reused
 * callback); it is the only scheduling done here, and only after an idle.
 *
 * - `frameRequested()` is called with every animation frame the loop asks
 *   for. Its cost while presenting is one comparison. It starts the chain
 *   when stopped, and cancels a stop that is counting down.
 * - `idle()` is called once the renderer has drawn its last frame. The chain
 *   stops after {@link STOP_AFTER_VSYNCS} vsyncs, so the native callback that
 *   swaps that frame runs first: the Java and native choreographers run in no
 *   guaranteed order within a vsync.
 * - `suspend()` stops at once (the app left the foreground) and keeps the
 *   chain stopped until `resume()`. A frame requested in between starts it
 *   on `resume()`: the renderer's pause asks for one frame to notice it is
 *   paused, and that request must not restart the chain in the background.
 * - `dispose()` stops for good.
 *
 * The plugin starts the chain with the context; the presentation stops it at
 * once, until the first frame is requested.
 */
export function createPresentation({ setContinuous, postVsync }) {
  let state = OFF;
  let remaining = 0;
  let posted = false;
  let requested = false;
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
    setContinuous(false);
  }
  setContinuous(false);
  return {
    frameRequested() {
      if (state === ON) return;
      if (state === STOPPING) {
        state = ON;
      } else if (state === OFF) {
        state = ON;
        setContinuous(true);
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
      if (running) setContinuous(false);
    },
    resume() {
      if (state !== SUSPENDED) return;
      state = OFF;
      if (requested) {
        requested = false;
        state = ON;
        setContinuous(true);
      }
    },
    dispose() {
      if (state === DISPOSED) return;
      const running = state === ON || state === STOPPING;
      state = DISPOSED;
      if (running) setContinuous(false);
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
