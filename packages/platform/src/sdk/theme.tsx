import {
  createMemo,
  createRoot,
  createSignal,
  useContext,
  type Accessor,
  type JSX,
} from 'solid-js';
import { AppScope, type DesignSize } from '../app/context.js';
import type { NodeStyles } from '../core/intrinsicTypes.js';
import {
  useCapabilities,
  type PlatformCapabilities,
  type PlatformTarget,
} from './capabilities.js';
import {
  useHighContrast as highContrast,
  useTextScale as textScale,
} from './i18n.js';
import { peekService } from './registry.js';
import { ThemeContext, ownSizes, type ThemeScope } from './themeScope.js';
import { windowSize } from './viewport.js';

/** The platform-reported appearance. `system` is resolved by the host. */
export type ColorScheme = 'light' | 'dark';

export interface ThemeColors {
  background: number;
  surface: number;
  surfaceRaised: number;
  text: number;
  textMuted: number;
  primary: number;
  onPrimary: number;
  border: number;
  focus: number;
  /** Behind selected text. */
  selection: number;
  danger: number;
  success: number;
  warning: number;
  overlay: number;
}

/**
 * Who the interface is laid out for, which decides its type and control
 * sizes: a phone or a tablet in the hand, a TV across the room, a window
 * under a pointer.
 */
export type UiFamily = 'phone' | 'tablet' | 'tv' | 'desktop';

/** Font sizes, in scene units. */
export interface ThemeTypography {
  body: number;
  label: number;
  title: number;
  headline: number;
}

/** Control and layout sizes, in scene units. */
export interface ThemeMetrics {
  /**
   * The smallest side of a tap target: 44 on iOS, 48 on Android, 0 where a
   * pointer or focus does the choosing (TV, desktop).
   */
  minTarget: number;
  /**
   * A button, a select trigger, a checkbox or radio row: a line of body text
   * and the family's padding, never under `minTarget`.
   */
  controlHeight: number;
  /** A menu or list row; the same line and padding as a control. */
  rowHeight: number;
  /** The widest a menu grows before its labels are cut. Grows with the text. */
  menuWidth: number;
  /** An alert's width. Grows with the text. */
  dialogWidth: number;
  /** The ring `focusRing` draws around a focused control. */
  focusRing: { width: number };
  /** Space between the screen's safe edges and its content. */
  gutter: number;
}

export interface Theme {
  colorScheme: ColorScheme;
  /** The UI family the sizes are for. */
  family: UiFamily;
  colors: ThemeColors;
  /** 4-point spacing scale: spacing(2) === 8. */
  spacing(step: number): number;
  radius: { small: number; medium: number; large: number };
  /** The family's type sizes, scaled by the OS text scale. */
  typography: ThemeTypography;
  /** The family's control sizes, derived from the type. */
  metrics: ThemeMetrics;
  motion: { fast: number; normal: number; slow: number };
}

/** What a UI family's sizes are made of, at the default text size. */
interface FamilyStyle {
  typography: ThemeTypography;
  minTarget: number;
  /** Above and below a line of body text in a control or a row. */
  padding: number;
  menuWidth: number;
  dialogWidth: number;
  ring: number;
  gutter: number;
}

// iOS and iPadOS: Dynamic Type at the default (Large) size, Body 17,
// Subheadline 15, Title 2 22, Large Title 34; 44-point hit targets and
// rows; an alert 270 points wide and a context menu 250.
const apple: FamilyStyle = {
  typography: { body: 17, label: 15, title: 22, headline: 34 },
  minTarget: 44,
  padding: 11,
  menuWidth: 250,
  dialogWidth: 270,
  ring: 2,
  gutter: 16,
};

// Android (Material 3): Body Large 16, Label Large 14, Title Large 22,
// Headline Medium 28; 48-dp touch targets and menu rows; menus at most
// 280 wide; a basic dialog 312 (Material allows 280 to 560).
const material: FamilyStyle = {
  typography: { body: 16, label: 14, title: 22, headline: 28 },
  minTarget: 48,
  padding: 12,
  menuWidth: 280,
  dialogWidth: 312,
  ring: 2,
  gutter: 16,
};

// Desktop windows on Windows, Linux and macOS, after the Fluent (WinUI)
// type ramp: Body 14, Caption 12, Subtitle 20, Title 28; 32-high controls
// for a pointer, which needs no touch minimum.
const desktop: FamilyStyle = {
  typography: { body: 14, label: 12, title: 20, headline: 28 },
  minTarget: 0,
  padding: 7,
  menuWidth: 280,
  dialogWidth: 360,
  ring: 2,
  gutter: 24,
};

// Ten feet away, in a 1920x1080 space, after tvOS's text styles: Body 29,
// Caption 1 25, Headline 38, Title 2 57. 72-high rows and controls, a
// 4-unit focus ring (2 is a hairline from the couch), and side margins of
// 80 (tvOS's safe area).
const tv: FamilyStyle = {
  typography: { body: 29, label: 25, title: 38, headline: 57 },
  minTarget: 0,
  padding: 17,
  menuWidth: 420,
  dialogWidth: 760,
  ring: 4,
  gutter: 80,
};

function styleOf(family: UiFamily, target: PlatformTarget): FamilyStyle {
  if (family === 'tv') return tv;
  if (family === 'desktop') return desktop;
  return target === 'ios' ? apple : material;
}

/** The height of a line of text at `size`, as the metrics count it. */
const lineOf = (size: number) => Math.round(size * 1.3);

function metricsFor(
  style: FamilyStyle,
  family: UiFamily,
  typography: ThemeTypography,
  scale: number,
): ThemeMetrics {
  const row = Math.max(
    style.minTarget,
    lineOf(typography.body) + 2 * style.padding,
  );
  return {
    minTarget: style.minTarget,
    controlHeight: row,
    rowHeight: row,
    menuWidth: Math.round(style.menuWidth * scale),
    dialogWidth: Math.round(style.dialogWidth * scale),
    focusRing: { width: style.ring },
    // A tablet's margins are wider than a phone's on both platforms.
    gutter: family === 'tablet' ? 24 : style.gutter,
  };
}

const mapSizes = <T extends object>(
  sizes: T,
  size: (value: number) => number,
) => {
  const next = {} as Record<string, number>;
  for (const key in sizes) next[key] = size(sizes[key] as number);
  return next as T;
};

const sameSizes = <T extends object>(a: T, b: T) => {
  for (const key in a) if (a[key] !== b[key]) return false;
  for (const key in b) if (!(key in a)) return false;
  return true;
};

const sameMetrics = (a: ThemeMetrics, b: ThemeMetrics) =>
  a.minTarget === b.minTarget &&
  a.controlHeight === b.controlHeight &&
  a.rowHeight === b.rowHeight &&
  a.menuWidth === b.menuWidth &&
  a.dialogWidth === b.dialogWidth &&
  a.focusRing.width === b.focusRing.width &&
  a.gutter === b.gutter;

function familyFor(
  capabilities: PlatformCapabilities,
  size: { width: number; height: number },
): UiFamily {
  // A remote, or the PS4's pointer, which is its remote: the UI is read
  // from across the room.
  if (capabilities.inputs.includes('remote') || capabilities.target === 'ps4')
    return 'tv';
  if (capabilities.target === 'ios' || capabilities.target === 'android')
    return Math.min(size.width, size.height) >= 600 ? 'tablet' : 'phone';
  return 'desktop';
}

// One memo for the app: a theme is resolved again when the family changes,
// not on every resize.
const hostFamily = createRoot(() =>
  createMemo(() => familyFor(useCapabilities(), windowSize())),
);

const defaultTypography: ThemeTypography = { ...desktop.typography };
ownSizes.set(defaultTypography, {});

// The built-in themes are sized for a desktop window at the default text
// size; a provider sizes them for the family it runs in.
const shared = {
  family: 'desktop' as UiFamily,
  spacing: (step: number) => step * 4,
  radius: { small: 4, medium: 8, large: 16 },
  typography: defaultTypography,
  metrics: metricsFor(desktop, 'desktop', defaultTypography, 1),
  motion: { fast: 120, normal: 220, slow: 400 },
};

/** Light palette. Colours are 0xRRGGBBAA, matching Solid node props. */
export const lightTheme: Theme = {
  colorScheme: 'light',
  colors: {
    background: 0xf5f7faff,
    surface: 0xffffffff,
    surfaceRaised: 0xffffffff,
    text: 0x16202aff,
    textMuted: 0x5b6b7cff,
    primary: 0x2563ebff,
    onPrimary: 0xffffffff,
    border: 0xd6dee8ff,
    focus: 0x2563ebff,
    selection: 0x2563eb55,
    danger: 0xdc2626ff,
    success: 0x15803dff,
    warning: 0xb45309ff,
    overlay: 0x00000080,
  },
  ...shared,
};

/** Dark palette. */
export const darkTheme: Theme = {
  colorScheme: 'dark',
  colors: {
    background: 0x0b1118ff,
    surface: 0x151e28ff,
    surfaceRaised: 0x1d2937ff,
    text: 0xf2f6faff,
    textMuted: 0xa6b4c4ff,
    primary: 0x60a5faff,
    onPrimary: 0x06121fff,
    border: 0x2f3d4eff,
    focus: 0x60a5faff,
    selection: 0x60a5fa66,
    danger: 0xf87171ff,
    success: 0x4ade80ff,
    warning: 0xfbbf24ff,
    overlay: 0x000000b3,
  },
  ...shared,
};

const [colorScheme, setColorSchemeSignal] = createSignal<ColorScheme>('light');

/** Reactive, platform-reported colour scheme. */
export const useColorScheme: Accessor<ColorScheme> = colorScheme;

/** Hosts call this when the system appearance changes. */
export function setColorScheme(scheme: ColorScheme): void {
  setColorSchemeSignal(scheme);
}

/** The system's light/dark appearance, where the host can report it. */
export interface ColorSchemePort {
  current(): ColorScheme;
  /** Calls `listener` on every change until the returned function is called. */
  subscribe(listener: (scheme: ColorScheme) => void): () => void;
}

declare module './registry.js' {
  interface ServiceProviders {
    colorScheme: ColorSchemePort;
  }
}

/**
 * Follow the system appearance: `useColorScheme` takes the value of the host's
 * `colorScheme` service (the browser's `prefers-color-scheme` on the web) now
 * and on every change, until the returned function is called. A media query
 * list can be passed instead. Does nothing on a host without the service;
 * such hosts call `setColorScheme` from their own listeners.
 */
export function bindColorScheme(match?: MediaQueryList): () => void {
  if (match) {
    const update = () => setColorScheme(match.matches ? 'dark' : 'light');
    update();
    match.addEventListener?.('change', update);
    return () => match.removeEventListener?.('change', update);
  }
  const source = peekService('colorScheme');
  if (!source) return () => {};
  setColorScheme(source.current());
  return source.subscribe(setColorScheme);
}

/** High-contrast light palette (WCAG AAA on body text). */
export const highContrastLightTheme: Theme = {
  ...lightTheme,
  colors: {
    background: 0xffffffff,
    surface: 0xffffffff,
    surfaceRaised: 0xf2f2f2ff,
    text: 0x000000ff,
    textMuted: 0x1a1a1aff,
    primary: 0x0000ccff,
    onPrimary: 0xffffffff,
    border: 0x000000ff,
    focus: 0x0000ccff,
    selection: 0x0000cc55,
    danger: 0xa8001aff,
    success: 0x005a00ff,
    warning: 0x6b4200ff,
    overlay: 0x000000cc,
  },
};

/** High-contrast dark palette (white/yellow on black). */
export const highContrastDarkTheme: Theme = {
  ...darkTheme,
  colors: {
    background: 0x000000ff,
    surface: 0x000000ff,
    surfaceRaised: 0x141414ff,
    text: 0xffffffff,
    textMuted: 0xf0f0f0ff,
    primary: 0xffff00ff,
    onPrimary: 0x000000ff,
    border: 0xffffffff,
    focus: 0xffff00ff,
    selection: 0xffff0055,
    danger: 0xff9a9aff,
    success: 0x7dff7dff,
    warning: 0xffd84dff,
    overlay: 0x000000e6,
  },
};

// The last theme resolved from each theme, for its family, style and text
// scale: a reader that resolves again gets the same object.
const resolved = new WeakMap<
  Theme,
  { family: UiFamily; style: FamilyStyle; scale: number; theme: Theme }
>();

/**
 * `theme` sized for `family` and the OS text scale: the family's type sizes
 * with the ones the theme sets itself on top, every size times the text
 * scale, and the control sizes derived from the type.
 */
function resolveTheme(theme: Theme, family: UiFamily): Theme {
  const style = styleOf(family, useCapabilities().target);
  const scale = textScale();
  const last = resolved.get(theme);
  if (
    last &&
    last.family === family &&
    last.style === style &&
    last.scale === scale
  )
    return last.theme;
  const own = ownSizes.get(theme.typography) ?? theme.typography;
  const typography = mapSizes({ ...style.typography, ...own }, (size) =>
    Math.round(size * scale),
  );
  const metrics = metricsFor(style, family, typography, scale);
  let result = theme;
  if (
    theme.family !== family ||
    !sameSizes(typography, theme.typography) ||
    !sameMetrics(metrics, theme.metrics)
  ) {
    ownSizes.set(typography, own);
    result = { ...theme, family, typography, metrics };
  }
  resolved.set(theme, { family, style, scale, theme: result });
  return result;
}

/**
 * Resolve the theme for the platform scheme, the host high-contrast
 * preference, the UI family (the host's unless given) and the accessibility
 * font scale. Reading the signals here keeps `ThemeProvider` and `useTheme`
 * reactive.
 */
export function themeFor(
  scheme: ColorScheme,
  contrast: boolean = highContrast(),
  family: UiFamily = hostFamily(),
): Theme {
  const base = contrast
    ? scheme === 'dark'
      ? highContrastDarkTheme
      : highContrastLightTheme
    : scheme === 'dark'
      ? darkTheme
      : lightTheme;
  return resolveTheme(base, family);
}

/**
 * Window units per app unit: the scale a `Screen` draws the app's design
 * size at (1 without one). A surface drawn at the window's origin is
 * outside that scale.
 */
function designFactor(design: DesignSize | undefined): number {
  if (design === undefined || !(design.width > 0 && design.height > 0))
    return 1;
  const { width, height } = windowSize();
  if (!(width > 0 && height > 0)) return 1;
  return Math.min(width / design.width, height / design.height);
}

const windowed = new WeakMap<Theme, { factor: number; theme: Theme }>();

/** `theme` with every size times `factor`. */
function inWindowUnits(theme: Theme, factor: number): Theme {
  if (factor === 1) return theme;
  const last = windowed.get(theme);
  if (last && last.factor === factor) return last.theme;
  const size = (value: number) => Math.round(value * factor);
  const typography = mapSizes(theme.typography, size);
  ownSizes.set(typography, ownSizes.get(theme.typography) ?? theme.typography);
  const metrics = theme.metrics;
  const result: Theme = {
    ...theme,
    spacing: (step) => size(theme.spacing(step)),
    radius: mapSizes(theme.radius, size),
    typography,
    metrics: {
      minTarget: size(metrics.minTarget),
      controlHeight: size(metrics.controlHeight),
      rowHeight: size(metrics.rowHeight),
      menuWidth: size(metrics.menuWidth),
      dialogWidth: size(metrics.dialogWidth),
      focusRing: { width: Math.max(1, size(metrics.focusRing.width)) },
      gutter: size(metrics.gutter),
    },
  };
  windowed.set(theme, { factor, theme: result });
  return result;
}

function readTheme(
  scope: ThemeScope,
  design: DesignSize | undefined,
  inWindow: boolean,
): Theme {
  const theme = scope.theme ? scope.theme() : themeFor(colorScheme());
  return inWindow || scope.window
    ? inWindowUnits(theme, designFactor(design))
    : theme;
}

/**
 * Supplies design tokens to the scene. The theme follows the host colour
 * scheme unless an explicit theme is passed; a nested provider without one
 * keeps its parent's. Every theme is sized for the UI family (`family`, the
 * parent provider's, or the host's) and the OS text scale.
 */
export function ThemeProvider(props: {
  theme?: Theme | Accessor<Theme>;
  /**
   * The UI family to size for, instead of the host's. Nested providers keep
   * it.
   */
  family?: UiFamily;
  children?: JSX.Element;
}): JSX.Element {
  const parent = useContext(ThemeContext);
  const value = createMemo<Theme>(() => {
    const family =
      props.family ?? (parent.theme ? parent.theme().family : hostFamily());
    const given = props.theme;
    const theme = typeof given === 'function' ? given() : given;
    if (theme) return resolveTheme(theme, family);
    return parent.theme
      ? resolveTheme(parent.theme(), family)
      : themeFor(colorScheme(), highContrast(), family);
  });
  return (
    <ThemeContext.Provider value={{ theme: value, window: parent.window }}>
      {props.children}
    </ThemeContext.Provider>
  );
}

/**
 * Design tokens for the current provider, or the platform default theme.
 * Read in JSX or a memo, it follows the theme; a component that keeps the
 * theme to read later takes {@link useThemeAccessor} instead.
 */
export function useTheme(): Theme {
  return readTheme(
    useContext(ThemeContext),
    useContext(AppScope)?.designSize,
    false,
  );
}

/**
 * The current theme as an accessor, for a component to keep. Call it where
 * the component is created; what reads it in JSX or a memo follows a change
 * of theme, colour scheme, UI family or text scale.
 *
 * `units: 'window'` is for a surface drawn at the window's origin wherever
 * it is declared (an overlay a portal draws): its sizes are then in window
 * units. Under an app design size a `Screen` scales its content to the
 * window, and the overlay is outside that scale; the accessor applies it to
 * every size, so the overlay reads as large as the screen it covers. Inside
 * a portal every theme read is in window units already.
 */
export function useThemeAccessor(
  units: 'local' | 'window' = 'local',
): Accessor<Theme> {
  const scope = useContext(ThemeContext);
  const design = useContext(AppScope)?.designSize;
  const inWindow = units === 'window';
  return () => readTheme(scope, design, inWindow);
}

/**
 * The UI family the current theme is sized for: a `ThemeProvider`'s
 * `family`, or the host's. A target with a remote (and the PS4, whose
 * pointer is its remote) is `tv`; iOS and Android are `phone`, or `tablet`
 * when the window's short side is 600 or more; everything else is
 * `desktop`. Reactive. For the window's width class, see `useBreakpoint`.
 */
export function useUiFamily(): UiFamily {
  const scope = useContext(ThemeContext);
  return scope.theme ? scope.theme().family : hostFamily();
}

/**
 * A control's focus, hover and pressed looks, as a fragment of its `style`.
 *
 * Focus is a ring in `color` (the theme's focus colour unless the control is
 * filled with it), `metrics.focusRing.width` wide. Core adds `$focus` only
 * while focus is visible under the host's policy, so a tap on a phone draws
 * no ring and a remote always does.
 * Hover and press dim the control a little, whatever it is filled with.
 *
 * Spread it into the `style` that also holds the control's resting values
 * (fill, border): a state goes back to the `style` value when it ends.
 */
export function focusRing(
  theme: Theme,
  color: number = theme.colors.focus,
): NodeStyles {
  return {
    alpha: 1,
    border: { width: 0, color },
    $focus: { border: { width: theme.metrics.focusRing.width, color } },
    $hover: { alpha: 0.85 },
    $pressed: { alpha: 0.7 },
  };
}
