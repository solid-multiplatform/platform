import { applySystemBarStyle } from '@solid-multiplatform/platform/device';

/**
 * @deprecated Use `applySystemBarStyle` from
 * `@solid-multiplatform/platform/device`, which this now calls. Here
 * `lightStatusIcons: true` means light glyphs (`content: 'light'`), and a
 * field left out is its default below, not "leave as it is".
 */
export function setSystemBars({
  statusVisible = true,
  navigationVisible = true,
  lightStatusIcons = false,
  lightNavigationIcons = false,
} = {}) {
  return applySystemBarStyle({
    statusBar: {
      content: lightStatusIcons ? 'light' : 'dark',
      hidden: !statusVisible,
    },
    navigationBar: {
      content: lightNavigationIcons ? 'light' : 'dark',
      hidden: !navigationVisible,
    },
  });
}
