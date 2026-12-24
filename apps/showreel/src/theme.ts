/**
 * Showreel's two themes. The chrome is monochrome: the catalogue supplies all
 * colour (each title's key colour tints the focus ring from app-u05), so
 * there is no brand accent hue. Until a title is focused the focus colour is
 * the text colour, Gate (design 5).
 *
 * Type sizes, spacing, radii and motion come from the framework's tokens;
 * only colours are set here. UI text uses two weights, 400 and 700: the
 * faces that exist as atlases and TTFs (solid-platform.config.json).
 */
import { defineTheme, type Theme } from '@solid-multiplatform/platform/app';
import { darkTheme, lightTheme } from '@solid-multiplatform/platform/theme';

/** Dark: a projection booth. */
export const booth: Theme = defineTheme(
  {
    colorScheme: 'dark',
    colors: {
      background: 0x0b0d10ff, // Booth
      surface: 0x15181dff, // Stock
      surfaceRaised: 0x232831ff, // Leader
      border: 0x232831ff,
      text: 0xece8e1ff, // Gate
      textMuted: 0x8e949eff, // Grey card
      focus: 0xece8e1ff,
      primary: 0xece8e1ff,
      onPrimary: 0x0b0d10ff,
      selection: 0xece8e155,
      overlay: 0x0b0d10cc,
    },
  },
  darkTheme,
);

/** Light: paper. */
export const daylight: Theme = defineTheme(
  {
    colorScheme: 'light',
    colors: {
      background: 0xeef0f3ff, // Paper
      surface: 0xffffffff, // Stock
      surfaceRaised: 0xd5dae1ff, // Leader
      border: 0xd5dae1ff,
      text: 0x111418ff, // Gate
      textMuted: 0x5d6470ff, // Grey card
      focus: 0x111418ff,
      primary: 0x111418ff,
      onPrimary: 0xeef0f3ff,
      selection: 0x11141855,
      overlay: 0x11141899,
    },
  },
  lightTheme,
);

export const themeFor = (scheme: 'dark' | 'light'): Theme =>
  scheme === 'dark' ? booth : daylight;
