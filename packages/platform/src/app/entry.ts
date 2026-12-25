/**
 * What a target's generated entry calls for an app whose `src/app.tsx`
 * default-exports a component: it turns the project's settings into the
 * options `startApp`/`mountApp` take and wraps the component in what the
 * `/app` hooks and components read. App code never imports this.
 */
import {
  createComponent,
  onCleanup,
  useContext,
  type Component,
  type JSXElement,
} from 'solid-js';
import { applySystemBarStyle } from '../sdk/device.js';
import { setOverscan, type OverscanSetting } from '../sdk/viewport.js';
import { Config } from '../core/config.js';
import type { AppOptions } from '../host.js';
import {
  ThemeProvider,
  bindColorScheme,
  themeFor,
  type Theme,
} from '../sdk/theme.jsx';
import { AppScope, HostScope, type DesignSize } from './context.js';
import { AppShell } from './ExitConfirm.jsx';

export { AppShell } from './ExitConfirm.jsx';

/** The `app` settings of the project config, and the `options` export of `src/app.tsx`. */
export interface AppSettings extends AppOptions {
  /** The coordinate space `Screen` scales to the viewport. */
  designSize?: DesignSize;
  /** `system` (the default) follows the device; or a theme from `defineTheme`. */
  theme?: 'system' | 'light' | 'dark' | Theme;
  /**
   * The TV overscan floor (`setOverscan`): `'auto'` (the default, 5% of the
   * screen per edge), a fraction, exact insets, or `0` for none.
   */
  overscan?: OverscanSetting;
  /**
   * Where the target serves the icons its build staged. The generated entry
   * sets it; an app started by hand that serves them elsewhere than
   * `./icons` sets it itself.
   */
  icons?: string;
  /**
   * Where the target serves the app's media (its assets/media folder, staged
   * by the build): `./media`, `file:///app/media`, `pkg:/media`. The
   * generated entry sets it when the app has media.
   */
  media?: string;
}

export function appEntry(
  App: Component,
  plugins: Record<string, unknown>,
  settings: AppSettings = {},
  overrides: AppSettings = {},
): { root: () => JSXElement; options: AppOptions } {
  const {
    designSize,
    theme = 'system',
    icons,
    overscan,
    media,
    ...options
  } = { ...settings, ...overrides };
  // Text without a family draws in the project's first font.
  const fontFamily = options.fonts?.[0]?.fontFamily;
  if (typeof fontFamily === 'string')
    Config.fontSettings = { ...Config.fontSettings, fontFamily };
  const root = () => {
    if (theme === 'system') onCleanup(bindColorScheme());
    if (overscan !== undefined) {
      setOverscan(overscan);
      onCleanup(() => setOverscan('auto'));
    }
    // `/app` fields take the host's editor from here, so an app never has to
    // wrap them in `Controls`.
    const host = useContext(HostScope);
    const text = host?.text;
    // Apply the app preference before mounting screens so a screen can
    // override either bar. A system-themed app already follows the OS.
    if (
      theme !== 'system' &&
      (host?.target === 'android' || host?.target === 'ios')
    ) {
      const scheme = typeof theme === 'string' ? theme : theme.colorScheme;
      const content = scheme === 'dark' ? 'light' : 'dark';
      onCleanup(
        applySystemBarStyle({
          statusBar: { content },
          navigationBar: { content },
        }),
      );
    }
    return createComponent(AppScope.Provider, {
      value: { plugins, designSize, text, icons, media },
      get children() {
        return createComponent(ThemeProvider, {
          // A named scheme still follows the high-contrast and text-scale
          // settings; `system` leaves the choice to the provider.
          theme:
            theme === 'system'
              ? undefined
              : typeof theme === 'string'
                ? () => themeFor(theme)
                : theme,
          get children() {
            return createComponent(AppShell, {
              get children() {
                return createComponent(App, {});
              },
            });
          },
        });
      },
    });
  };
  return { root, options };
}
