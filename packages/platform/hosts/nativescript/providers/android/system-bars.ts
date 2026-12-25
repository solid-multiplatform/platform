import type {
  SystemBarAppearance,
  SystemBarsPort,
} from '../../../../src/sdk/device.js';
import { activityOf, sdk, type AndroidApp } from './runtime.js';

/** A scene colour (`0xRRGGBBAA`) as Android's ARGB int. */
const argb = (color: number): number => ((color & 0xff) << 24) | (color >>> 8);
const TRANSPARENT = 0;

type Controller = androidx.core.view.WindowInsetsControllerCompat;

/**
 * Status and navigation bar glyph colour, visibility, background and
 * navigation bar scrim. Synchronous. Phone only: a TV window has no system
 * bars.
 *
 * Glyphs and visibility go through AndroidX's `WindowInsetsControllerCompat`,
 * which is `WindowInsetsController` from Android 11 and the window's system
 * UI flags before it. Android's "light bar" appearance means dark glyphs, so
 * `content: 'dark'` sets it and `content: 'light'` clears it.
 *
 * From Android 15 an app is drawn edge to edge and the bars are transparent:
 * the bar colours cannot be set there and are left alone, so the scene's own
 * background shows behind the bars. From Android 10 the system draws a scrim
 * behind three-button navigation; `navigationBar.scrim: false` turns its
 * contrast enforcement off (and makes the bar transparent below Android 15,
 * where the edge-to-edge setup may have painted the scrim as its colour).
 *
 * Fullscreen (`fullscreen.ts`) is a style applied through this port, so the
 * bars' visibility has one writer.
 */
export function systemBars(app: AndroidApp): SystemBarsPort {
  // What this port last asked of each bar's visibility. The window's insets
  // say what a bar was before the port touched it, but they follow a show or
  // a hide a moment later: read straight after a restore, they would give
  // the style being replaced, not the bar's own state.
  const asked = new Map<number, boolean>();
  // Inside `batch`: per bar, what it was before the batch and what it ends
  // with. Sent once at the end, and only when the two differ.
  let held:
    | Map<
        number,
        {
          before: boolean | undefined;
          visible: boolean;
          controller: Controller;
        }
      >
    | undefined;
  const send = (controller: Controller, type: number, visible: boolean) => {
    asked.set(type, visible);
    if (visible) return controller.show(type);
    controller.setSystemBarsBehavior(
      androidx.core.view.WindowInsetsControllerCompat
        .BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE,
    );
    controller.hide(type);
  };
  const setVisible = (
    controller: Controller,
    type: number,
    visible: boolean,
    before: boolean | undefined = asked.get(type),
  ) => {
    if (held === undefined) return send(controller, type, visible);
    held.set(type, {
      before: held.has(type) ? held.get(type)!.before : before,
      visible,
      controller,
    });
  };
  return {
    batch(change) {
      if (held !== undefined) return change();
      held = new Map();
      try {
        change();
      } finally {
        const changes = held;
        held = undefined;
        for (const [type, { before, visible, controller }] of changes) {
          if (before === visible) asked.set(type, visible);
          else send(controller, type, visible);
        }
      }
    },
    apply(style) {
      const window = activityOf(app).getWindow();
      const decor = window.getDecorView();
      const controller = androidx.core.view.WindowCompat.getInsetsController(
        window,
        decor,
      );
      const types = androidx.core.view.WindowInsetsCompat.Type;
      const navigation = types.navigationBars();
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
        // Without its scrim the navigation bar is transparent where the
        // window still paints it, unless a colour is asked for.
        const color =
          wanted.color !== undefined
            ? argb(wanted.color)
            : wanted.scrim === false && type === navigation
              ? TRANSPARENT
              : undefined;
        if (color !== undefined && sdk() < 35) {
          const previous = getColor();
          setColor(color);
          restore.push(() => setColor(previous));
        }
        if (wanted.content !== undefined) {
          const previous = isLight();
          setLight(wanted.content === 'dark');
          restore.push(() => setLight(previous));
        }
        if (wanted.hidden !== undefined) {
          // Not attached yet: a window starts with its bars shown.
          const before = asked.get(type) ?? insets?.isVisible(type);
          const shown = held?.get(type)?.visible ?? before ?? true;
          setVisible(controller, type, !wanted.hidden, before);
          restore.push(() => setVisible(controller, type, shown));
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
        navigation,
        () => controller.isAppearanceLightNavigationBars(),
        (light) => controller.setAppearanceLightNavigationBars(light),
        () => window.getNavigationBarColor(),
        (color) => window.setNavigationBarColor(color),
      );
      const scrim = style.navigationBar?.scrim;
      if (scrim !== undefined && sdk() >= 29) {
        const previous = window.isNavigationBarContrastEnforced();
        window.setNavigationBarContrastEnforced(scrim);
        restore.push(() => window.setNavigationBarContrastEnforced(previous));
      }
      return () => {
        for (const undo of restore.splice(0).reverse()) undo();
      };
    },
  };
}
