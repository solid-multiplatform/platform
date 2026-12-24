/** Interpolator samples taken once per keyboard animation: 17 calls. */
const SAMPLES = 16;

/**
 * A renderer easing from an Android interpolator: sampled once at SAMPLES + 1
 * points, piecewise linear between them. No interpolator is linear.
 */
export function sampleInterpolator(interpolator) {
  if (!interpolator) return 'linear';
  const at = [];
  for (let i = 0; i <= SAMPLES; i++) {
    at.push(interpolator.getInterpolation(i / SAMPLES));
  }
  return (progress) => {
    if (!(progress > 0)) return 0;
    if (progress >= 1) return 1;
    const x = progress * SAMPLES;
    const i = Math.floor(x);
    return at[i] + (at[i + 1] - at[i]) * (x - i);
  };
}

const isIme = (animation) =>
  (animation.getTypeMask() &
    androidx.core.view.WindowInsetsCompat.Type.ime()) !==
  0;

let ImeAnimationCallback;

/**
 * Publishes the keyboard's inset with the system's own animation of it, as
 * one value: the end state, the duration and the curve.
 *
 * The system announces an IME animation (`onPrepare`), dispatches the end
 * state to the view tree, then starts it (`onStart`). The end state is held
 * from `onPrepare` and published at `onStart` with the animation's duration
 * and its interpolator, sampled once. Frames (`onProgress`) are not followed:
 * the renderer runs the curve. The hold belongs to one animation: only its
 * own `onStart` and `onEnd` publish and release it, so a late `onEnd` of an
 * interrupted animation leaves a newer one held. A change that arrived while
 * held and was not shown at `onStart` is published at `onEnd`, at once.
 *
 * `read()` returns the IME inset now in scene units (`undefined` when the
 * view is detached); it is called only when no dispatch came between
 * `onPrepare` and `onStart`. `publish({height, animation?})` publishes the
 * keyboard.
 *
 * Returns the `callback` to register on the root view
 * (`ViewCompat.setWindowInsetsAnimationCallback`), which stops the dispatch
 * there, and `insets(height)`: give it each inset dispatch's IME, and it
 * returns the keyboard to publish with the other kinds (the one shown while
 * an animation holds it).
 */
export function createImeAnimationCallback({ read, publish }) {
  /** The IME animation whose end state is held, from onPrepare to onEnd. */
  let holding;
  /** A dispatch has reported the held animation's end state. */
  let seen = false;
  /** The IME the system last reported. */
  let latest = 0;
  /** The IME last published. */
  let shown = 0;
  const handler = {
    prepare(animation) {
      holding = animation;
      seen = false;
    },
    start(animation) {
      if (animation !== holding) return;
      if (!seen) latest = read() ?? latest;
      shown = latest;
      publish({
        height: shown,
        animation: {
          duration: Number(animation.getDurationMillis()),
          easing: sampleInterpolator(animation.getInterpolator()),
        },
      });
    },
    end(animation) {
      if (animation !== holding) return;
      holding = undefined;
      if (latest === shown) return;
      shown = latest;
      publish({ height: shown });
    },
  };
  // One class for every binding (a Java class name is defined once). The
  // static binding generator reads this call at build time: keep the class
  // name a literal and the methods in the object.
  ImeAnimationCallback ??=
    androidx.core.view.WindowInsetsAnimationCompat.Callback.extend(
      'org.solidmultiplatform.ImeAnimationCallback',
      {
        onPrepare(animation) {
          if (isIme(animation)) this.handler.prepare(animation);
        },
        onStart(animation, bounds) {
          if (isIme(animation)) this.handler.start(animation);
          return bounds;
        },
        onProgress(insets) {
          return insets;
        },
        onEnd(animation) {
          if (isIme(animation)) this.handler.end(animation);
        },
      },
    );
  const callback = new ImeAnimationCallback(
    androidx.core.view.WindowInsetsAnimationCompat.Callback.DISPATCH_MODE_STOP,
  );
  callback.handler = handler;
  return {
    callback,
    insets(height) {
      latest = height;
      if (holding === undefined) {
        shown = height;
        return { height };
      }
      seen = true;
      return { height: shown };
    },
  };
}
