import {
  batch,
  createComputed,
  createRoot,
  createSignal,
  on,
  untrack,
  type Accessor,
  type Setter,
} from 'solid-js';
import { Config } from '../core/config.js';
import { getRenderer } from '../core/lightningInit.js';
import { useCapabilities, type PlatformTarget } from './capabilities.js';

export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/**
 * One kind of window inset, in scene units. The names follow AndroidX
 * `WindowInsetsCompat.Type` and Compose `WindowInsets`.
 */
export type InsetKind =
  /** The status bar. */
  | 'statusBars'
  /** Android's navigation bar (three buttons or a gesture handle); the iOS home indicator. */
  | 'navigationBars'
  /** A title bar the scene draws (the desktop `TitleBar`, through `setChromeInset`). */
  | 'captionBar'
  /** A notch, punch hole or Dynamic Island, per edge; it follows rotation. */
  | 'displayCutout'
  /**
   * The part of a TV picture the set may crop: what the host measures, and
   * never less than the TV floor (`setOverscan`).
   */
  | 'overscan'
  /** Edges where a swipe is the system's (Back, Home). */
  | 'systemGestures'
  /** System gestures an app cannot exclude. */
  | 'mandatorySystemGestures'
  /** Bars that take taps (three-button navigation); 0 for a gesture handle. */
  | 'tappableElement'
  /** The software keyboard (bottom only): the end state of its animation. */
  | 'ime';

/** Per-edge maxima of their members. The keyboard is never part of a group. */
export type InsetGroup =
  /** `statusBars`, `navigationBars` and `captionBar`. */
  | 'systemBars'
  /** The host's safe area, `systemBars`, `displayCutout` and `overscan`. */
  | 'safeArea';

const insetKinds: readonly InsetKind[] = [
  'statusBars',
  'navigationBars',
  'captionBar',
  'displayCutout',
  'overscan',
  'systemGestures',
  'mandatorySystemGestures',
  'tappableElement',
  'ime',
];

export interface KeyboardAnimation {
  /** Milliseconds. 0 means the change is not animated. */
  duration: number;
  /** A renderer easing: a CSS timing function or a sampled curve. */
  easing: string | ((progress: number) => number);
}

export interface KeyboardState {
  /** The bottom inset the keyboard covers once its animation ends. */
  height: number;
  /** The host's animation of this change; `startedAt` is `performance.now()`. */
  animation?: KeyboardAnimation & { startedAt: number };
}

export interface WindowSize {
  width: number;
  height: number;
  /** Device pixels per scene unit. */
  scale: number;
}

/** Every kind and group, as `viewport().insets` carries them. */
export type ViewportInsets = Record<InsetKind | InsetGroup, Insets>;

/**
 * The window as one value. Kept for the readers that have not moved to the
 * narrow accessors (`windowSize`, `insets`, `keyboard`): it changes whenever
 * any of its parts does.
 */
export interface Viewport {
  width: number;
  height: number;
  scale: number;
  framebufferWidth: number;
  framebufferHeight: number;
  /** Equal to `insets.safeArea`. */
  safeArea: Insets;
  /** Equal to `keyboard().height` and `insets.ime.bottom`. */
  keyboardInset: number;
  insets: ViewportInsets;
  /**
   * @deprecated What the host published as `ViewportInput.reducedMotion`.
   * Read `wantsReducedMotion()` (`/preferences`), which the host's
   * `preferences` service sets and the framework's animations follow.
   */
  reducedMotion: boolean;
}

export const zeroInsets: Insets = Object.freeze({
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
});

/** What a host publishes, in scene units. */
export interface ViewportInput {
  width: number;
  height: number;
  /** Device pixels per scene unit. */
  scale: number;
  /**
   * @deprecated Only `viewport().reducedMotion` repeats it; nothing animates
   * by it. The user's setting reaches the framework through the host's
   * `preferences` service (`bindPreferences`).
   */
  reducedMotion?: boolean;
  /**
   * The safe area the host measured as one value (iOS `safeAreaInsets`, the
   * web's `env(safe-area-inset-*)`). The kinds widen it per edge.
   */
  safeArea: Insets;
  /** The kinds the host knows. A kind left out is zero. The keyboard is `keyboard`. */
  insets?: Partial<Record<Exclude<InsetKind, 'ime'>, Insets>>;
  /** The keyboard's end state, and the host's animation towards it when it has one. */
  keyboard?: { height: number; animation?: KeyboardAnimation };
  /**
   * The renderer settings fix the scene's size and scale (a TV's design
   * size), so the host only describes them: the settings are not written and
   * the scene is not resized.
   */
  fixedScene?: boolean;
  /** @deprecated Use `keyboard.height`. */
  keyboardInset?: number;
  /** @deprecated Use `insets.statusBars` (top) and `insets.navigationBars` (the other edges). */
  systemBars?: Insets;
  /** @deprecated Use `insets.displayCutout`. */
  displayCutout?: Insets;
  /** @deprecated Use `keyboard.height`. */
  ime?: Insets;
}

const sameInsets = (a: Insets, b: Insets) =>
  a.top === b.top &&
  a.right === b.right &&
  a.bottom === b.bottom &&
  a.left === b.left;

const largest = (...all: Insets[]): Insets => ({
  top: Math.max(...all.map((i) => i.top)),
  right: Math.max(...all.map((i) => i.right)),
  bottom: Math.max(...all.map((i) => i.bottom)),
  left: Math.max(...all.map((i) => i.left)),
});

const now = (): number =>
  typeof performance !== 'undefined' ? performance.now() : Date.now();

// One signal per piece, each written only when its value changed. They are
// signals rather than memos over one input so that every Solid build (the
// server build Node resolves included) sees the same values.
const [windowSize, setWindowSize] = createSignal<WindowSize>({
  width: 1920,
  height: 1080,
  scale: 1,
});
const pieces = {} as Record<
  InsetKind | InsetGroup,
  [Accessor<Insets>, Setter<Insets>]
>;
for (const name of [...insetKinds, 'systemBars', 'safeArea'] as const) {
  pieces[name] = createSignal<Insets>(zeroInsets);
}
const [keyboard, setKeyboard] = createSignal<KeyboardState>({ height: 0 });

const initialInsets = Object.fromEntries(
  Object.keys(pieces).map((name) => [name, zeroInsets]),
) as ViewportInsets;
const [viewport, setViewport] = createSignal<Viewport>({
  width: 1920,
  height: 1080,
  scale: 1,
  framebufferWidth: 1920,
  framebufferHeight: 1080,
  safeArea: zeroInsets,
  keyboardInset: 0,
  insets: initialInsets,
  reducedMotion: false,
});

/**
 * The window's size in scene units and its device pixels per unit. Changes
 * on a resize or rotation, never for insets or the keyboard.
 */
export { windowSize };

/**
 * The keyboard: the height it covers at the bottom of the window once its
 * animation ends, and the host's animation when it reported one. Changes only
 * when the height does.
 */
export { keyboard };

/**
 * The window as one value: size, every inset and the deprecated
 * `reducedMotion`. A reader runs again when any of them changes; read
 * `windowSize()`, `insets()` or `keyboard()` for one part.
 */
export { viewport };

/** One kind of inset, or a group of them, in scene units. */
export function insets(kind: InsetKind | InsetGroup): Insets {
  return pieces[kind][0]();
}

/**
 * The keyboard animation still running now, with what is left of its
 * duration, or `undefined` when there is none: move something with the
 * keyboard by animating it with these settings, or set it at once.
 */
export function keyboardAnimation(): KeyboardAnimation | undefined {
  const animation = keyboard().animation;
  if (animation === undefined) return undefined;
  const left = animation.duration - (now() - animation.startedAt);
  return left > 0 ? { duration: left, easing: animation.easing } : undefined;
}

/** A host's input with the deprecated fields resolved. */
interface HostInput {
  width: number;
  height: number;
  scale: number;
  reducedMotion: boolean;
  fixedScene: boolean;
  safeArea: Insets;
  kinds: Record<Exclude<InsetKind, 'ime'>, Insets>;
  keyboard: { height: number; animation?: KeyboardAnimation };
}

function readInput(next: ViewportInput): HostInput {
  const given = next.insets ?? {};
  const bars = next.systemBars;
  const copy = (value: Insets | undefined): Insets =>
    value === undefined ? zeroInsets : { ...value };
  const kinds = {} as HostInput['kinds'];
  for (const kind of insetKinds) {
    if (kind !== 'ime') kinds[kind] = copy(given[kind]);
  }
  // The deprecated `systemBars`: the status bar is the top edge, the
  // navigation bar the others (Android puts it at a side in landscape).
  if (bars !== undefined) {
    if (given.statusBars === undefined) {
      kinds.statusBars = { ...zeroInsets, top: bars.top };
    }
    if (given.navigationBars === undefined) {
      kinds.navigationBars = {
        top: 0,
        right: bars.right,
        bottom: bars.bottom,
        left: bars.left,
      };
    }
  }
  if (given.displayCutout === undefined && next.displayCutout !== undefined) {
    kinds.displayCutout = copy(next.displayCutout);
  }
  const animation = next.keyboard?.animation;
  return {
    width: next.width,
    height: next.height,
    scale: next.scale,
    reducedMotion: next.reducedMotion === true,
    fixedScene: next.fixedScene === true,
    safeArea: copy(next.safeArea),
    kinds,
    keyboard: {
      height:
        next.keyboard?.height ?? next.ime?.bottom ?? next.keyboardInset ?? 0,
      ...(animation !== undefined &&
        animation.duration > 0 && { animation: { ...animation } }),
    },
  };
}

/**
 * The title bar the scene draws, in scene units, above the host's own
 * insets. A mounted `<TitleBar>` publishes its height here, and removing it
 * (or entering fullscreen) sets it back to 0.
 */
let chromeTop = 0;
/**
 * The host's last input, so a chrome, overscan or target change republishes
 * with it.
 */
let hostInput: HostInput | undefined;

/**
 * Sets how much room the scene's title bar takes at the top, in scene units:
 * `insets('captionBar').top`, so also `systemBars` and `safeArea`. Called by
 * the title bar after layout and when fullscreen hides it; a target with
 * native chrome keeps 0.
 */
export function setChromeInset(top: number): void {
  const clean = Number.isFinite(top) && top > 0 ? top : 0;
  if (clean === chromeTop) return;
  chromeTop = clean;
  if (hostInput !== undefined) applyViewport(hostInput, getRenderer());
}

/**
 * The TV overscan floor: `'auto'` (the default), a fraction of the window
 * per edge, or exact insets in scene units.
 */
export type OverscanSetting = 'auto' | number | Insets;

/**
 * The targets drawn on a television, which may crop the edges of the
 * picture (overscan). Phones, browsers and desktop windows show all of it.
 */
const televisions: ReadonlySet<PlatformTarget> = new Set<PlatformTarget>([
  'roku',
  'tizen',
  'webos',
  'vizio',
  'ps4',
  'android-tv',
  'apple-tv',
]);

/** True on a target drawn on a television. Reads the capabilities signal. */
export const isTelevision = (
  target: PlatformTarget = useCapabilities().target,
): boolean => televisions.has(target);

let overscanSetting: OverscanSetting = 'auto';

/**
 * Sets the TV overscan floor: the room kept clear at each edge of a TV
 * picture that the set may crop, whatever the host measures. `'auto'` (the
 * default) is 5% of the window on each edge (96 by 54 at 1920 by 1080, the
 * action-safe zone Roku and Android TV ask for) on every TV but Apple TV,
 * whose own safe area (60 by 80 at 1080p) is measured. A number is that
 * fraction of the window on every TV, Apple TV included; insets are exact
 * scene units; `0` turns the floor off, leaving what the host measures.
 * Phones, browsers and desktop windows have no overscan and ignore it.
 *
 * The floor joins `insets('overscan')`, so `insets('safeArea')`, `Screen`
 * and the overlays keep their content inside it. Set it from the project's
 * `app.overscan` setting or the app's `options` export. A fraction is at
 * most 0.5 (two edges meet in the middle); a negative or non-finite amount
 * is 0.
 */
export function setOverscan(value: OverscanSetting): void {
  const amount = (n: number, most = Infinity) =>
    Number.isFinite(n) && n > 0 ? Math.min(n, most) : 0;
  overscanSetting =
    typeof value === 'number'
      ? amount(value, 0.5)
      : typeof value === 'object'
        ? {
            top: amount(value.top),
            right: amount(value.right),
            bottom: amount(value.bottom),
            left: amount(value.left),
          }
        : 'auto';
  republish();
}

/** The overscan floor of the current target for a window of this size. */
function overscanFloor(width: number, height: number): Insets {
  const target = untrackedTarget();
  if (!televisions.has(target)) return zeroInsets;
  const setting = overscanSetting;
  if (typeof setting === 'object') return setting;
  const fraction =
    setting === 'auto' ? (target === 'apple-tv' ? 0 : 0.05) : setting;
  const x = width * fraction;
  const y = height * fraction;
  return { top: y, right: x, bottom: y, left: x };
}

/** Called by host layout events, never from the frame loop. Sizes use scene units. */
export function updateViewport(
  next: ViewportInput,
  scene: ReturnType<typeof getRenderer> | null = getRenderer(),
) {
  const input = readInput(next);
  if (
    ![input.width, input.height, input.scale].every(
      (n) => Number.isFinite(n) && n > 0,
    )
  )
    return;
  hostInput = input;
  applyViewport(input, scene);
}

/**
 * Resolves the last input again, for a change that is not the host's (the
 * target, the overscan setting). Before any host has published (Roku never
 * does), the window as it is, with no insets, describes the scene without
 * configuring it.
 */
function republish(): void {
  // The size is the one last applied, so the scene is not resized.
  applyViewport(
    hostInput ??
      readInput({
        ...current.size,
        reducedMotion: current.reducedMotion,
        safeArea: zeroInsets,
        fixedScene: true,
      }),
    null,
  );
}

const untrackedTarget = (): PlatformTarget =>
  untrack(() => useCapabilities().target);

/** The values last written, so a publish compares without reading a signal. */
let current = {
  size: windowSize(),
  insets: initialInsets,
  reducedMotion: false,
};

function applyViewport(
  input: HostInput,
  scene: ReturnType<typeof getRenderer> | null,
) {
  const prev = current;
  const resized =
    prev.size.width !== input.width ||
    prev.size.height !== input.height ||
    prev.size.scale !== input.scale;
  if (!input.fixedScene) {
    const settings = (Config.rendererOptions ??= {});
    Object.assign(settings, {
      appWidth: input.width,
      appHeight: input.height,
      devicePhysicalPixelRatio: input.scale,
      deviceLogicalPixelRatio: 1,
      resizable: true,
    });
    if (resized) {
      if (scene && 'resize' in scene && typeof scene.resize === 'function')
        scene.resize(input.width, input.height, input.scale);
    }
  }

  const caption = input.kinds.captionBar;
  const resolved = {
    ...input.kinds,
    // The scene's title bar and a caption the host reports share the top
    // edge: the taller one is the inset.
    captionBar: { ...caption, top: Math.max(caption.top, chromeTop) },
    // What the TV measures, and never less than the floor.
    overscan: largest(
      input.kinds.overscan,
      overscanFloor(input.width, input.height),
    ),
    ime: { ...zeroInsets, bottom: input.keyboard.height },
  } as ViewportInsets;
  resolved.systemBars = largest(
    resolved.statusBars,
    resolved.navigationBars,
    resolved.captionBar,
  );
  resolved.safeArea = largest(
    input.safeArea,
    resolved.systemBars,
    resolved.displayCutout,
    resolved.overscan,
  );

  let changed = resized || prev.reducedMotion !== input.reducedMotion;
  const size = resized
    ? { width: input.width, height: input.height, scale: input.scale }
    : prev.size;
  // Unchanged pieces keep their objects, so the aggregate does too.
  const next = {} as ViewportInsets;
  for (const name of Object.keys(pieces) as (keyof ViewportInsets)[]) {
    const same = sameInsets(prev.insets[name], resolved[name]);
    next[name] = same ? prev.insets[name] : resolved[name];
    changed ||= !same;
  }
  current = { size, insets: next, reducedMotion: input.reducedMotion };
  if (!changed) return;
  batch(() => {
    if (resized) setWindowSize(size);
    for (const name of Object.keys(pieces) as (keyof ViewportInsets)[]) {
      if (next[name] !== prev.insets[name]) pieces[name][1](next[name]);
    }
    if (next.ime !== prev.insets.ime) {
      const { animation } = input.keyboard;
      setKeyboard({
        height: input.keyboard.height,
        ...(animation && { animation: { ...animation, startedAt: now() } }),
      });
    }
    setViewport({
      width: size.width,
      height: size.height,
      scale: size.scale,
      framebufferWidth: Math.round(size.width * size.scale),
      framebufferHeight: Math.round(size.height * size.scale),
      safeArea: next.safeArea,
      keyboardInset: next.ime.bottom,
      insets: next,
      reducedMotion: input.reducedMotion,
    });
  });
}

// The overscan floor is the target's: a host that declares itself a TV
// (Roku, which publishes no viewport, included) gets it without publishing,
// and one that leaves TV loses it. Runs when the target changes, never per
// frame.
createRoot(() =>
  createComputed(
    on(
      () => useCapabilities().target,
      () => republish(),
    ),
  ),
);
