import type {
  SystemBarAppearance,
  SystemBarsPort,
} from '../../../../src/sdk/device.js';
import { activityOf, sdk, type AndroidApp } from './runtime.js';

/** A scene colour (`0xRRGGBBAA`) as Android's ARGB int. */
const argb = (color: number): number => ((color & 0xff) << 24) | (color >>> 8);

/**
 * Status and navigation bar glyph colour, visibility and background.
 * Synchronous. Phone only: a TV window has no system bars.
 *
 * Glyphs and visibility go through AndroidX's `WindowInsetsControllerCompat`,
 * which is `WindowInsetsController` from Android 11 and the window's system
 * UI flags before it. Android's "light bar" appearance means dark glyphs, so
 * `content: 'dark'` sets it and `content: 'light'` clears it.
 *
 * From Android 15 an app is drawn edge to edge and the bars are transparent:
 * the bar colours cannot be set there and are left alone, so the scene's own
 * background shows behind the bars.
 */
export function systemBars(app: AndroidApp): SystemBarsPort {
  // What this port last asked of each bar's visibility. The window's insets
  // say what a bar was before the port touched it, but they follow a show or
  // a hide a moment later: read straight after a restore, they would give
  // the style being replaced, not the bar's own state.
  const asked = new Map<number, boolean>();
  return {
    apply(style) {
      const window = activityOf(app).getWindow();
      const decor = window.getDecorView();
      const controller = androidx.core.view.WindowCompat.getInsetsController(
        window,
        decor,
      );
      const types = androidx.core.view.WindowInsetsCompat.Type;
      const insets = androidx.core.view.ViewCompat.getRootWindowInsets(decor);
      const restore: (() => void)[] = [];
      const bar = (
        wanted: SystemBarAppearance | undefined,
        type: number,
        isLight: () => boolean,
        setLight: (light: boolean) => void,
        getColor: () => number,
        setColor: (color: number) => void,
      ) => {
        if (wanted === undefined) return;
        if (wanted.color !== undefined && sdk() < 35) {
          const previous = getColor();
          setColor(argb(wanted.color));
          restore.push(() => setColor(previous));
        }
        if (wanted.content !== undefined) {
          const previous = isLight();
          setLight(wanted.content === 'dark');
          restore.push(() => setLight(previous));
        }
        if (wanted.hidden !== undefined) {
          // Not attached yet: a window starts with its bars shown.
          const shown = asked.get(type) ?? insets?.isVisible(type) ?? true;
          const show = (visible: boolean) => {
            asked.set(type, visible);
            if (visible) return controller.show(type);
            controller.setSystemBarsBehavior(
              androidx.core.view.WindowInsetsControllerCompat
                .BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE,
            );
            controller.hide(type);
          };
          show(!wanted.hidden);
          restore.push(() => show(shown));
        }
      };
      bar(
        style.statusBar,
        types.statusBars(),
        () => controller.isAppearanceLightStatusBars(),
        (light) => controller.setAppearanceLightStatusBars(light),
        () => window.getStatusBarColor(),
        (color) => window.setStatusBarColor(color),
      );
      bar(
        style.navigationBar,
        types.navigationBars(),
        () => controller.isAppearanceLightNavigationBars(),
        (light) => controller.setAppearanceLightNavigationBars(light),
        () => window.getNavigationBarColor(),
        (color) => window.setNavigationBarColor(color),
      );
      return () => {
        for (const undo of restore.splice(0).reverse()) undo();
      };
    },
  };
}
