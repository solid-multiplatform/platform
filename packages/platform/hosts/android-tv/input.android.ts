import { Application } from '@nativescript/core';
import type { HistorySource } from '@solid-multiplatform/platform/host';
import type { BackDispatcher } from '@solid-multiplatform/platform';
import type { KeyBridge } from '@solid-multiplatform/platform/nativescript';
import { bindViewKeys, createInputController } from './input.mjs';

export interface AndroidInputOptions {
  /**
   * `tv`: the canvas holds view focus in touch mode too, asks for it again
   * on resume, and Back arrives here (NativeScript's `activityBackPressed`).
   * `phone`: the canvas takes focus with the first hardware key, Android
   * restores whatever had focus on resume (a native editor keeps it), and
   * Back is `bindAndroidBack`'s.
   */
  form: 'phone' | 'tv';
  /** The TV's history, for a host with no dispatcher. */
  history?: HistorySource;
  /** The TV's Back dispatcher. */
  dispatcher?: BackDispatcher;
}

/** Hardware keys on the scene canvas `view`, through `bridge`. */
export function bindAndroidInput(
  bridge: KeyBridge,
  view: android.view.View,
  { form, history, dispatcher }: AndroidInputOptions,
) {
  const input = createInputController(bridge);
  const tv = form === 'tv';
  const unbindKeys = bindViewKeys(view, input, tv);
  const release = () => input.release();
  const focus = () => view.requestFocus();
  Application.on('suspend', release);
  if (tv) Application.on('resume', focus);
  const back = (args: any) => {
    // The app's Back key handler runs first. An unhandled press goes through
    // the host's dispatcher (screen history, then the exit action); the old
    // history-only path stays for a host that has no dispatcher.
    if (input.back()) {
      args.cancel = true;
      return;
    }
    if (dispatcher !== undefined) {
      if (dispatcher.handle({ synthesize: false })) args.cancel = true;
      return;
    }
    if (history?.canGoBack?.() && history.go !== undefined) {
      args.cancel = true;
      history.go(-1);
    }
  };
  if (tv) Application.android.on('activityBackPressed', back);
  return () => {
    unbindKeys();
    if (tv) {
      Application.android.off('activityBackPressed', back);
      Application.off('resume', focus);
    }
    Application.off('suspend', release);
  };
}
