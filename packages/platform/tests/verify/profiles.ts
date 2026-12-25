/**
 * THE viewport-profile table: every size a verification test or an app shell
 * test runs at. Select profiles from here by id; do not keep a second list.
 *
 * The owner's eight classes are CORE_PROFILES; the rest are the sizes the
 * reference app's design names. `safe` is the safe area the host publishes:
 * 0 on a TV but Apple TV, where the viewport's 5% overscan floor
 * (`safeAreaOf`) is where text and pointer targets must stay.
 *
 * `applyProfile` is the one seam that puts a profile on the scene. The
 * insets track updates it when the hosts publish per-type insets.
 */
import {
  setCapabilities,
  useCapabilities,
} from '../../src/sdk/capabilities.ts';
import type { PlatformTarget } from '../../src/sdk/capabilities.ts';
import { setTextScale, useTextScale } from '../../src/sdk/i18n.ts';
import {
  setChromeInset,
  updateViewport,
  viewport,
  type Insets,
  type ViewportInput,
} from '../../src/sdk/viewport.ts';

export type ProfileId =
  | 'phone-se'
  | 'android-phone'
  | 'phone'
  | 'android-phone-gesture'
  | 'phone-max'
  | 'phone-landscape'
  | 'tablet'
  | 'tablet-air'
  | 'tablet-landscape'
  | 'tv-720'
  | 'tv-1080'
  | 'tv-1080-android'
  | 'tv-1080-apple'
  | 'tv-4k'
  | 'desktop-small'
  | 'desktop-narrow'
  | 'desktop-odd'
  | 'desktop'
  | 'desktop-large';

export type Edges = Insets;

export interface Profile {
  id: ProfileId;
  /** Logical scene units. */
  width: number;
  height: number;
  /** The host's safe area (`ViewportInput.safeArea`). */
  safe: Edges;
  /** The inset kinds a host publishes for this device; a kind left out is 0. */
  insets?: ViewportInput['insets'];
  /** The scene's own title bar (setChromeInset). */
  chromeTop?: number;
  input: 'touch' | 'pointer' | 'remote';
  family: 'phone' | 'tablet' | 'tv' | 'desktop';
  /** setCapabilities(target). */
  target: PlatformTarget;
  /** One of the owner's eight classes. */
  core: boolean;
}

const edges = (top: number, right: number, bottom: number, left: number) =>
  Object.freeze({ top, right, bottom, left });
const NONE = edges(0, 0, 0, 0);

// prettier-ignore
export const PROFILES: readonly Profile[] = Object.freeze([
  { id: 'phone-se', width: 320, height: 568, safe: edges(20, 0, 0, 0), input: 'touch', family: 'phone', target: 'ios', core: true },
  { id: 'android-phone', width: 360, height: 800, safe: edges(24, 0, 48, 0), input: 'touch', family: 'phone', target: 'android', core: false },
  { id: 'phone', width: 390, height: 844, safe: edges(47, 0, 34, 0), input: 'touch', family: 'phone', target: 'ios', core: true },
  { id: 'android-phone-gesture', width: 412, height: 915, safe: edges(24, 0, 16, 0), input: 'touch', family: 'phone', target: 'android', core: false },
  { id: 'phone-max', width: 430, height: 932, safe: edges(59, 0, 34, 0), input: 'touch', family: 'phone', target: 'ios', core: false },
  { id: 'phone-landscape', width: 844, height: 390, safe: edges(0, 47, 21, 47), input: 'touch', family: 'phone', target: 'ios', core: true },
  // A home-button iPad: no home indicator.
  { id: 'tablet', width: 768, height: 1024, safe: edges(20, 0, 0, 0), input: 'touch', family: 'tablet', target: 'ios', core: true },
  { id: 'tablet-air', width: 820, height: 1180, safe: edges(24, 0, 20, 0), input: 'touch', family: 'tablet', target: 'ios', core: false },
  { id: 'tablet-landscape', width: 1180, height: 820, safe: edges(24, 0, 20, 0), input: 'touch', family: 'tablet', target: 'ios', core: false },
  { id: 'tv-720', width: 1280, height: 720, safe: NONE, input: 'remote', family: 'tv', target: 'android-tv', core: true },
  { id: 'tv-1080', width: 1920, height: 1080, safe: NONE, input: 'remote', family: 'tv', target: 'roku', core: true },
  { id: 'tv-1080-android', width: 1920, height: 1080, safe: NONE, input: 'remote', family: 'tv', target: 'android-tv', core: false },
  { id: 'tv-1080-apple', width: 1920, height: 1080, safe: NONE, input: 'remote', family: 'tv', target: 'apple-tv', core: false },
  { id: 'tv-4k', width: 3840, height: 2160, safe: NONE, input: 'remote', family: 'tv', target: 'tizen', core: true },
  { id: 'desktop-small', width: 800, height: 600, safe: NONE, chromeTop: 40, input: 'pointer', family: 'desktop', target: 'desktop', core: false },
  { id: 'desktop-narrow', width: 480, height: 900, safe: NONE, input: 'pointer', family: 'desktop', target: 'desktop', core: false },
  { id: 'desktop-odd', width: 1003, height: 631, safe: NONE, input: 'pointer', family: 'desktop', target: 'web', core: true },
  { id: 'desktop', width: 1280, height: 720, safe: NONE, input: 'pointer', family: 'desktop', target: 'desktop', core: false },
  { id: 'desktop-large', width: 2560, height: 1440, safe: NONE, input: 'pointer', family: 'desktop', target: 'web', core: false },
] satisfies Profile[]);

/** The eight classes the owner named. */
export const CORE_PROFILES: readonly Profile[] = Object.freeze(
  PROFILES.filter((p) => p.core),
);

export function profile(id: ProfileId): Profile {
  const found = PROFILES.find((p) => p.id === id);
  if (found === undefined) throw new Error(`no viewport profile '${id}'`);
  return found;
}

/** The TVs whose overscan the viewport floors at 5% of the screen per edge. */
const OVERSCAN_FLOOR: readonly PlatformTarget[] = [
  'roku',
  'tizen',
  'webos',
  'vizio',
  'ps4',
  'android-tv',
];

/**
 * The safe area the viewport publishes for `p` (`insets('safeArea')`): per
 * edge, the largest of its safe area, bars, title bar, cutout and overscan,
 * the overscan never less than the TV floor (5% of the screen per edge).
 */
export function safeAreaOf(p: Profile): Edges {
  const k = p.insets ?? {};
  const floor = OVERSCAN_FLOOR.includes(p.target) ? 0.05 : 0;
  const all = [
    p.safe,
    { ...NONE, top: p.chromeTop ?? 0 },
    ...[k.statusBars, k.navigationBars, k.captionBar, k.displayCutout],
    k.overscan,
    edges(p.height * floor, p.width * floor, p.height * floor, p.width * floor),
  ].filter((e): e is Edges => e !== undefined);
  const edge = (side: keyof Edges) => Math.max(...all.map((e) => e[side]));
  return {
    top: edge('top'),
    right: edge('right'),
    bottom: edge('bottom'),
    left: edge('left'),
  };
}

/**
 * Puts `p` on the scene: its target's capabilities, its title bar, its size
 * and insets (which resize the scene), and the text scale when asked.
 * `fixedScene` describes the size without resizing the scene, for a renderer
 * created at a fixed size (the WebGL tests' 1080p canvas): the content is
 * laid out at the profile's size in its top-left corner. Returns the
 * function that puts back what was there before.
 */
export function applyProfile(
  p: Profile,
  o: { textScale?: number; fixedScene?: boolean } = {},
): () => void {
  const capabilities = useCapabilities();
  const before = viewport();
  const textScale = useTextScale();
  setCapabilities(p.target);
  setChromeInset(p.chromeTop ?? 0);
  if (o.textScale !== undefined) setTextScale(o.textScale);
  updateViewport({
    width: p.width,
    height: p.height,
    scale: 1,
    safeArea: p.safe,
    insets: p.insets ?? {},
    keyboard: { height: 0 },
    reducedMotion: false,
    fixedScene: o.fixedScene,
  });
  return () => {
    setCapabilities(capabilities.target, {
      inputs: capabilities.inputs,
      colorScheme: capabilities.colorScheme,
      focusVisibility: capabilities.focusVisibility,
    });
    setChromeInset(0);
    setTextScale(textScale);
    // The groups are derived; the kinds and the safe area are what a host gives.
    const { ime, systemBars: _bars, safeArea, ...kinds } = before.insets;
    updateViewport({
      width: before.width,
      height: before.height,
      scale: before.scale,
      safeArea,
      insets: kinds,
      keyboard: { height: ime.bottom },
      reducedMotion: before.reducedMotion,
      fixedScene: o.fixedScene,
    });
  };
}
