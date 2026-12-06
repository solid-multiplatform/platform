import type { AndroidApplication } from '@nativescript/core';
import type { BackDispatcher } from '@solid-multiplatform/platform';
import { createEffect, createRoot } from 'solid-js';

/**
 * Android's hardware/gesture Back on a phone, through the activity's
 * `OnBackPressedDispatcher` (an `OnBackInvokedCallback` underneath from API
 * 33, which is how predictive back delivers it).
 *
 * The callback is enabled only while the scene wants Back
 * (`dispatcher.wants()`: a screen below the root, a dialog, a registered
 * handler). Otherwise it is disabled and the system handles the press
 * itself: at the root it goes home, with its own predictive preview.
 *
 * A target that also delivers Back as a key (Android TV does) runs the app's
 * key handler first; this is for the form that has only touch.
 */
export function bindAndroidBack(
  app: AndroidApplication,
  dispatcher: BackDispatcher,
) {
  const activity = (app.foregroundActivity ??
    app.startActivity) as androidx.activity.ComponentActivity;
  const callback = new BackCallback(false);
  callback.dispatcher = dispatcher;
  activity.getOnBackPressedDispatcher().addCallback(activity, callback);
  // Runs only when what `wants()` reads changes: a handler, the focus path,
  // the screen history's position. Nothing runs while the scene is idle.
  const stop = createRoot((dispose) => {
    createEffect(() => callback.setEnabled(dispatcher.wants()));
    return dispose;
  });
  return () => {
    stop();
    callback.remove();
    callback.dispatcher = undefined;
  };
}

// The dispatcher runs the precedence chain; at the root its exit action
// finishes the activity, for a press that reached an enabled callback that
// nothing then took.
const BackCallback = androidx.activity.OnBackPressedCallback.extend({
  handleOnBackPressed(this: { dispatcher?: BackDispatcher }) {
    this.dispatcher?.handle();
  },
}) as unknown as new (
  enabled: boolean,
) => androidx.activity.OnBackPressedCallback & {
  dispatcher?: BackDispatcher;
};

/**
 * NativeScript (9.1) adds an `OnBackPressedCallback` of its own to each
 * activity from API 33, always enabled. While any callback is enabled the
 * system never handles Back itself, so the root press could not go home with
 * the system's preview. NativeScript skips it when the activity is flagged,
 * which has to happen before the activity's `onCreate`: call this at start-up,
 * before the first activity exists. Below API 33 NativeScript adds none, and
 * its `onBackPressed` reaches the dispatcher through `super`.
 */
export function keepNativeScriptBackCallbackOff(app: AndroidApplication) {
  if (android.os.Build.VERSION.SDK_INT < 33) return;
  const none = () => {};
  app.getNativeApplication().registerActivityLifecycleCallbacks(
    new android.app.Application.ActivityLifecycleCallbacks({
      onActivityPreCreated(activity: android.app.Activity) {
        (activity as unknown as { _onBackPressed: boolean })._onBackPressed =
          true;
      },
      onActivityCreated: none,
      onActivityStarted: none,
      onActivityResumed: none,
      onActivityPaused: none,
      onActivityStopped: none,
      onActivitySaveInstanceState: none,
      onActivityDestroyed: none,
    }),
  );
}
