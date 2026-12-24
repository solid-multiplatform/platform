import { darkTheme, type Theme } from '../sdk/theme.jsx';
import { ownSizes } from '../sdk/themeScope.js';

/** The tokens an app changes; everything left out comes from the base theme. */
export interface ThemeOverrides {
  colorScheme?: Theme['colorScheme'];
  colors?: Partial<Theme['colors']>;
  radius?: Partial<Theme['radius']>;
  /**
   * Type sizes the app sets on every UI family. The ones left out follow
   * the family (`body` 17 on an iPhone, 29 on a TV); all of them follow the
   * OS text scale.
   */
  typography?: Partial<Theme['typography']>;
  motion?: Partial<Theme['motion']>;
  spacing?: Theme['spacing'];
}

/**
 * A theme made of `base` (the dark theme unless given) with `overrides` on
 * top. Pass it as `options.theme` from `src/app.tsx`, or to `ThemeProvider`.
 */
export function defineTheme(
  overrides: ThemeOverrides,
  base: Theme = darkTheme,
): Theme {
  const typography = { ...base.typography, ...overrides.typography };
  ownSizes.set(typography, {
    ...(ownSizes.get(base.typography) ?? base.typography),
    ...overrides.typography,
  });
  return {
    ...base,
    colorScheme: overrides.colorScheme ?? base.colorScheme,
    colors: { ...base.colors, ...overrides.colors },
    radius: { ...base.radius, ...overrides.radius },
    typography,
    motion: { ...base.motion, ...overrides.motion },
    spacing: (step) =>
      overrides.spacing ? overrides.spacing(step) : base.spacing(step),
  };
}
