/**
 * The framework's icons, by name.
 *
 * They are authored as SVG under `assets/icons` and rasterised to PNG by
 * `scripts/icons.mjs`: PNG is the one format every backend decodes (WebGL
 * and Canvas through an image bitmap, the canvas polyfill on Android and
 * Apple, a poster on Roku), while SVG is drawn only where the host has a
 * browser's decoder. A build stages the files where its target serves
 * assets and tells the app where that is (`icons` in the app's settings, as
 * it does for fonts); an app's own `assets/icons/png` is staged with them.
 */
export const FRAMEWORK_ICONS = [
  'check',
  'chevron-down',
  'chevron-left',
  'chevron-right',
  'close',
] as const;

export type FrameworkIcon = (typeof FRAMEWORK_ICONS)[number];

/** Where a scene finds the icons when nothing says otherwise: beside the page. */
export const DEFAULT_ICON_BASE = './icons';

/** The URL of the icon `name` under `base`. Trailing slashes are dropped. */
export function iconUrl(base: string | undefined, name: string): string {
  return `${(base ?? DEFAULT_ICON_BASE).replace(/\/+$/, '')}/${name}.png`;
}
