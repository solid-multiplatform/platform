/**
 * The platforms' own layout numbers, each with where it comes from: the
 * least touch target, the bars a screen keeps clear of, a TV's safe insets.
 * The fidelity tests (tests/verify/fidelity.test.tsx) judge the framework
 * corpus against them. Plain ESM: Node and vitest read it.
 *
 * Every metric has a provenance (reference/provenance.mjs). `primary` is
 * transcribed from the platform's documentation; `provisional` is the value
 * the platform is commonly measured at, with no document in the sources we
 * hold: it wants a trace (a screenshot measured on a device or simulator),
 * and scripts/lab/README-verify.md lists it.
 *
 * Units are the platform's: points on Apple platforms, dp on Android, pixels
 * of a 1920x1080 UI on Roku; fractions are of the screen's width and height.
 */
import { validateProvenance } from './provenance.mjs';

/** @typedef {import('./provenance.mjs').Provenance} Provenance */
/** @typedef {{ top: number, right: number, bottom: number, left: number }} Edges */
/** @typedef {{ x: number, y: number, width: number, height: number }} Rect */
/**
 * @template T
 * @typedef {Provenance & { value: T, unit: string }} Metric
 */

const HIG = 'Apple Human Interface Guidelines';
const ANDROID = 'Android Developers';
const ROKU =
  'Roku Developer, Streaming Store graphics (developer.roku.com/dev/docs/graphics)';
const ROKU_NOTE =
  "the page refused a direct fetch (403) on 2026-12-24: read through a search index's copy of it; the HD action-safe zone, 1150x646 at (64, 35), is quoted from the same docs on forum.developer.roku.com t/7680 and agrees (5%)";

/** @type {Readonly<Record<string, Readonly<Record<string, Metric<any>>>>>} */
export const metrics = Object.freeze({
  ios: Object.freeze({
    minTarget: {
      value: 44,
      unit: 'pt',
      grade: 'primary',
      cite: [
        {
          source: `${HIG}, Buttons`,
          at: 'Best practices',
          note: '"a button needs a hit region of at least 44x44 pt — in visionOS, 60x60 pt"',
        },
        {
          source: `${HIG}, Designing for games`,
          note: '"buttons in iOS must be at least 44x44 pt to accommodate touch interaction"',
        },
      ],
    },
    navigationBar: {
      value: 44,
      unit: 'pt',
      grade: 'provisional',
      cite: [
        {
          source: `${HIG}, Navigation and search`,
          note: 'the standard bar height is not in the guidelines or the UIKit pages we hold: 44 pt is the measured value, it wants a trace',
        },
      ],
    },
    largeTitleBar: {
      value: 96,
      unit: 'pt',
      grade: 'provisional',
      cite: [
        {
          source: 'UIKit documentation, UINavigationBar',
          at: 'prefersLargeTitles',
          note: 'the expanded large-title bar (44 pt bar and 52 pt title) is undocumented: it wants a trace',
        },
      ],
    },
    tabBar: {
      value: 49,
      unit: 'pt',
      grade: 'provisional',
      cite: [
        {
          source: `${HIG}, Tab bars`,
          at: 'Platform considerations: iOS',
          note: 'the iPhone tab bar height (above the home indicator) is undocumented: 49 pt is the measured value, it wants a trace',
        },
      ],
    },
    homeIndicator: {
      value: 34,
      unit: 'pt',
      grade: 'provisional',
      cite: [
        {
          source: `${HIG}, Layout`,
          at: 'Guides and safe areas',
          note: 'the safe area keeps content clear of the Home indicator (primary); its 34 pt bottom inset on a Face ID iPhone in portrait is a measurement, it wants a trace',
        },
      ],
    },
  }),
  tvos: Object.freeze({
    safeInsets: {
      value: Object.freeze({ top: 60, right: 80, bottom: 60, left: 80 }),
      unit: 'pt',
      grade: 'primary',
      cite: [
        {
          source: `${HIG}, Layout`,
          at: 'Platform considerations: tvOS',
          note: '"Inset primary content 60 points from the top and bottom of the screen, and 80 points from the sides"',
        },
      ],
    },
    tabBar: {
      value: Object.freeze({ height: 68, top: 46 }),
      unit: 'pt',
      grade: 'primary',
      cite: [
        {
          source: `${HIG}, Tab bars`,
          at: 'Platform considerations: tvOS',
          note: '"The height of a tab bar is 68 points, and its top edge is 46 points from the top of the screen"',
        },
      ],
    },
  }),
  android: Object.freeze({
    minTarget: {
      value: 48,
      unit: 'dp',
      grade: 'primary',
      cite: [
        {
          source: `${ANDROID}, Make apps more accessible (developer.android.com/guide/topics/ui/accessibility/apps)`,
          at: 'Use large, simple controls',
          note: '"each interactive UI element have a focusable area, or touch target size, of at least 48dpx48dp"',
        },
      ],
    },
  }),
  androidTv: Object.freeze({
    overscan: {
      value: 0.05,
      unit: 'fraction',
      grade: 'primary',
      cite: [
        {
          source: `${ANDROID}, Design for TV: Layouts (developer.android.com/design/ui/tv/guides/styles/layouts)`,
          at: 'Overscan margins',
          note: '"position the elements with a 5% margin of 48dp on the left and right sides, and 27dp on the top and bottom" of a 960x540 dp layout',
        },
      ],
    },
  }),
  roku: Object.freeze({
    titleSafe: {
      value: Object.freeze({ x: 192, y: 106, width: 1534, height: 866 }),
      unit: 'px at 1920x1080',
      grade: 'primary',
      cite: [
        {
          source: ROKU,
          at: 'Safe zones: FHD title safe',
          note: `1534x866 offset (192, 106) from the top left: 80% of the UI. Text belongs inside it. ${ROKU_NOTE}`,
        },
      ],
    },
    actionSafe: {
      value: Object.freeze({ x: 96, y: 53, width: 1726, height: 970 }),
      unit: 'px at 1920x1080',
      grade: 'primary',
      cite: [
        {
          source: ROKU,
          at: 'Safe zones: FHD action safe',
          note: `1726x970 offset (96, 53) from the top left: 90% of the UI. ${ROKU_NOTE}`,
        },
      ],
    },
  }),
});

/**
 * A metric's value.
 * @param {string} platform @param {string} name
 */
export function metric(platform, name) {
  const m = metrics[platform]?.[name];
  if (m === undefined)
    throw new Error(`platform-metrics: no metric ${platform}.${name}`);
  return m.value;
}

/**
 * The insets a zone of a 1920x1080 UI leaves on each edge, scaled to a
 * screen `width` x `height`.
 * @param {Rect} zone @param {number} width @param {number} height
 * @returns {Edges}
 */
export function zoneInsets(zone, width, height) {
  const sx = width / 1920;
  const sy = height / 1080;
  return {
    top: zone.y * sy,
    right: (1920 - zone.x - zone.width) * sx,
    bottom: (1080 - zone.y - zone.height) * sy,
    left: zone.x * sx,
  };
}

/** Every problem with the table: each metric has a value, a unit and a valid provenance. */
export function validateMetrics() {
  /** @type {string[]} */
  const errors = [];
  for (const [platform, table] of Object.entries(metrics))
    for (const [name, m] of Object.entries(table)) {
      const where = `metric ${platform}.${name}`;
      if (m.value === undefined || m.value === null)
        errors.push(`${where}: no value`);
      if (typeof m.unit !== 'string' || m.unit === '')
        errors.push(`${where}: no unit`);
      errors.push(...validateProvenance(m, where));
    }
  return errors;
}

/**
 * The provisional metrics, `platform.name`: what wants a trace.
 * @returns {string[]}
 */
export function provisionalMetrics() {
  return Object.entries(metrics).flatMap(([platform, table]) =>
    Object.entries(table)
      .filter(([, m]) => m.grade === 'provisional')
      .map(([name]) => `${platform}.${name}`),
  );
}
