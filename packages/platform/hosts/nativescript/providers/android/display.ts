import type { DisplayInfo, DisplayPort } from '../../../../src/sdk/display.js';
import { mainHandler, type AndroidApp } from './runtime.js';

/** A rate rounded to two decimals: Android reports 60.000004 for 60 Hz. */
const rate = (hz: number): number => Math.round(hz * 100) / 100;

/**
 * The display's current mode and the modes it can switch to.
 *
 * `Display.getMode()` is API 23 (NativeScript's minimum is above it), and
 * `getSupportedModes()` gives every physical mode; duplicates (one per
 * resolution) are folded to one entry per rate.
 */
function readDisplay(
  manager: android.hardware.display.DisplayManager,
): DisplayInfo {
  const display = manager.getDisplay(android.view.Display.DEFAULT_DISPLAY);
  if (!display) return { refreshRate: 0, supportedRefreshRates: [] };
  const rates = new Set<number>();
  const modes = display.getSupportedModes();
  for (let i = 0; i < modes.length; i++)
    rates.add(rate(modes[i]!.getRefreshRate()));
  return {
    refreshRate: rate(display.getMode().getRefreshRate()),
    supportedRefreshRates: Array.from(rates).sort((a, b) => a - b),
  };
}

/**
 * The display's mode at its current resolution whose rate is nearest
 * `target` (`Infinity`: the fastest), or undefined when the display reports
 * none. A mode is a resolution *and* a rate: a mode at another resolution
 * would resize the window under the scene, and is never a seamless switch.
 */
function modeNear(
  manager: android.hardware.display.DisplayManager,
  target: number,
): android.view.Display.Mode | undefined {
  const display = manager.getDisplay(android.view.Display.DEFAULT_DISPLAY);
  if (!display) return undefined;
  const current = display.getMode();
  const modes = display.getSupportedModes();
  const distance = (mode: android.view.Display.Mode): number =>
    target === Infinity
      ? -mode.getRefreshRate()
      : Math.abs(mode.getRefreshRate() - target);
  let best = current;
  for (let i = 0; i < modes.length; i++) {
    const mode = modes[i]!;
    if (
      mode.getPhysicalWidth() === current.getPhysicalWidth() &&
      mode.getPhysicalHeight() === current.getPhysicalHeight() &&
      distance(mode) < distance(best)
    )
      best = mode;
  }
  return best;
}

/**
 * The Android display service: the current refresh rate, a display listener
 * for mode changes, and `prefer`, the window request an app makes with
 * `preferDisplayRefreshRate`.
 *
 * The host itself never calls `prefer`: the scene surface votes for the
 * display's highest rate while it draws, and only for a seamless switch
 * (hosts/android-tv/refresh-rate.mjs). `prefer` pins the window to one mode
 * for as long as the app is visible, and may switch modes visibly (a TV
 * blanking for an HDMI resync); an app that wants that asks for it.
 */
export function display(app: AndroidApp): DisplayPort {
  const manager: android.hardware.display.DisplayManager =
    app.context.getSystemService(android.content.Context.DISPLAY_SERVICE);

  const apply = (value: number | 'highest'): void => {
    const window = (app.foregroundActivity ?? app.startActivity)?.getWindow();
    if (!window) return;
    let mode: android.view.Display.Mode | undefined;
    try {
      mode = modeNear(manager, value === 'highest' ? Infinity : value);
    } catch {
      // A display that reports no modes: the rate hint below still applies.
    }
    const target = value === 'highest' ? (mode?.getRefreshRate() ?? 0) : value;
    if (!(target > 0)) return;
    const attributes = window.getAttributes();
    let changed = false;
    // The pre-11 hint, honoured by Pixel and most OEMs.
    if (attributes.preferredRefreshRate !== target) {
      attributes.preferredRefreshRate = target;
      changed = true;
    }
    // The exact mode. This is the request Android enforces: unlike a
    // frame-rate hint it is not subject to the display's adaptive policy.
    const modeId = mode?.getModeId() ?? -1;
    if (modeId >= 0 && attributes.preferredDisplayModeId !== modeId) {
      attributes.preferredDisplayModeId = modeId;
      changed = true;
    }
    if (changed) window.setAttributes(attributes);
  };

  return {
    get: () => readDisplay(manager),
    // A mode switch is the only display change that moves the frame rate;
    // added and removed displays do not change the default display's mode.
    subscribe(listener) {
      let last = readDisplay(manager).refreshRate;
      const displayListener =
        new android.hardware.display.DisplayManager.DisplayListener({
          onDisplayAdded: () => {},
          onDisplayRemoved: () => {},
          onDisplayChanged: () => {
            const info = readDisplay(manager);
            if (info.refreshRate === last) return;
            last = info.refreshRate;
            listener(info);
          },
        });
      manager.registerDisplayListener(displayListener, mainHandler());
      return () => manager.unregisterDisplayListener(displayListener);
    },
    prefer: apply,
  };
}

/** The default display's current refresh rate in Hz, or 0 before an activity's display exists. */
export function currentDisplayRefreshRate(app: AndroidApp): number {
  const manager: android.hardware.display.DisplayManager =
    app.context.getSystemService(android.content.Context.DISPLAY_SERVICE);
  return readDisplay(manager).refreshRate;
}

/**
 * The fastest rate the default display has at the resolution it is showing,
 * in Hz; 0 when it reports no mode. The rate a seamless switch can reach.
 */
export function highestRefreshRate(app: AndroidApp): number {
  const manager: android.hardware.display.DisplayManager =
    app.context.getSystemService(android.content.Context.DISPLAY_SERVICE);
  const mode = modeNear(manager, Infinity);
  return mode ? rate(mode.getRefreshRate()) : 0;
}
