import { Application } from '@nativescript/core';
import type { HistorySource } from '@solid-multiplatform/platform/host';
import type { BackDispatcher } from '@solid-multiplatform/platform';
import type { KeyBridge } from '@solid-multiplatform/platform/nativescript';
import { bindViewKeys, createInputController } from './input.mjs';

export interface AndroidInputOptions {
  /**
   * `tv`: the canvas holds view focus in touch mode too, and Back arrives
   * here (NativeScript's `activityBackPressed`). `phone`: the canvas takes
   * focus with the first hardware key, and Back is `bindAndroidBack`'s.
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
  const unbindKeys = bindViewKeys(view, input, form === 'tv');
  const release = () => input.release();
  const focus = () => view.requestFocus();
  Application.on('suspend', release);
  Application.on('resume', focus);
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
  if (form === 'tv') Application.android.on('activityBackPressed', back);
  return () => {
    unbindKeys();
    if (form === 'tv') Application.android.off('activityBackPressed', back);
    Application.off('suspend', release);
    Application.off('resume', focus);
  };
}
