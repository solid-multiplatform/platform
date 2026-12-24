import { wantsReducedMotion } from './motionPreference.js';
import type { RendererMainSettings } from '@solid-multiplatform/renderer';
import type {
  TextProps,
  AnimationSettings,
  DollarString,
  StyleEffects,
} from './intrinsicTypes.js';
import {
  type ElementNode,
  convertToShader as defaultConvertToShader,
} from './elementNode.js';
import { setActiveElement as setActiveElementSignal } from './activeElement.js';
import type { SceneShader } from '@solid-multiplatform/renderer/contracts';
import type { DomRendererMainSettings } from '@solid-multiplatform/renderer/dom';

/**
  STATIC LIGHTNING CONFIGURATION \
  Replace the values below with in your build system, \
  or set them in the global scope before importing lightning-core.
  See `vite-env.d.ts` for environment variable type definitions.
*/

export { isDev, DOM_RENDERING, SHADERS_ENABLED } from './env.js';
import { DOM_RENDERING, isDev } from './env.js';

/**
 * True when the DOM renderer is both built in (`DOM_RENDERING`) and turned on
 * at runtime (`Config.domRendererEnabled`). `Config.domRendererEnabled` is
 * mutable up until the renderer starts, so this is a function rather than a
 * constant.
 *
 * NOTE: do not use this to gate code paths whose dead-code elimination matters
 * (e.g. branches that reference DOM-renderer-only modules). Bundlers don't
 * inline this call, so the gated branch — and its imports — stay live. In
 * those spots inline `DOM_RENDERING && Config.domRendererEnabled` so the
 * `DOM_RENDERING` build constant can collapse the branch.
 */
export const isDomRendererActive = () =>
  DOM_RENDERING && Config.domRendererEnabled;

/**
  RUNTIME LIGHTNING CONFIGURATION \
  This configuration can be set at runtime, but it is recommended to set it
  before running any Lightning modules to ensure consistent behavior across the application.
*/
export interface Config {
  debug: boolean;
  focusDebug: boolean;
  domRendererEnabled: boolean;
  keyDebug: boolean;
  focusHistoryDebug: number;
  animationSettings?: AnimationSettings;
  animationsEnabled: boolean;
  fontSettings: Partial<TextProps>;
  /**
   * Renderer settings. Typed as an intersection rather than a union so a single
   * config object can be authored without narrowing per renderer: which fields
   * are honored depends on the active renderer (WebGL/Canvas vs DOM), and every
   * field is optional.
   */
  rendererOptions?: Partial<RendererMainSettings> & DomRendererMainSettings;
  /**
   * Hook the focus manager calls to publish the active element. Defaults to
   * writing the {@link activeElement} signal directly; a custom focus manager
   * (or the built-in `useFocusManager`) may reassign this — e.g. to run the
   * write inside a captured Solid owner context. This is the seam that keeps
   * the `activeElement` signal decoupled from focus-manager logic.
   */
  setActiveElement: (elm: ElementNode) => void;
  focusStateKey: DollarString;
  lockStyles?: boolean;
  fontWeightAlias?: Record<string, number | string>;
  throttleInput?: number;
  /**
   * For devices that never set `KeyboardEvent.repeat`: while a key is held
   * they send a stream of `repeat=false` key-downs, and one key-up on release.
   * With this set (in ms), a key-down of a key that has had no key-up since
   * its previous key-down, arriving within this many ms of it, is marked as a
   * repeat (`repeat` reads `true`) before anything handles it. It must cover
   * the device's initial auto-repeat delay. A key-up that never arrives stops
   * mattering once the window passes. Off by default: on a key that swallows
   * key-up (webOS OK), a second tap inside the window would read as a repeat,
   * and a repeat of a key outside `repeatingKeys` is dropped.
   */
  inferKeyRepeat?: number;
  /**
   * The mapped key names whose auto-repeat key-downs reach handlers. Default
   * the four arrows. A repeat of any other mapped key (Enter, Back, Space,
   * Escape, a media key) is consumed by the focus manager, so one press is
   * one action whatever the host's repeat behaviour. Unmapped keys always
   * repeat.
   */
  repeatingKeys: readonly string[];
  /**
   * Whether the host delivers a key-up for every key-down. While it is true,
   * a key with no key-up yet counts as held (`isKeyHeld`), so a hold is
   * recognised on hosts that send no auto-repeat (Roku). Set it to false
   * where a key-up can go missing (LG webOS's OK): a key then counts as held
   * only once an auto-repeat has arrived. Default true.
   */
  keyUpReliable: boolean;
  /**
   * Call `preventDefault()` on every key event the app consumed: a handler
   * returned `true`, or the focus manager dropped the press itself (a
   * throttled press, a suppressed repeat). A host that hands the system
   * whatever the app leaves unhandled, such as the Menu button on tvOS,
   * reads it to tell the two apart. Off by default: in a browser it would
   * also stop the default action of every handled key.
   */
  preventDefaultOnHandledKeys: boolean;
  taskDelay?: number;
  /**
   * Development builds only: after each layout flush, report text, pointer
   * targets and images the layout put outside their clip or panel, and text
   * drawn past its box, once per finding. `'warn'` (the default in a
   * development build) logs with `console.warn`, `'error'` with
   * `console.error` (it never throws), `false` turns it off. Production
   * builds strip the audit. See `auditOverflow`.
   */
  overflowAudit: false | 'warn' | 'error';
  convertToShader: (_node: ElementNode, v: StyleEffects) => SceneShader;
  stateOrder?: DollarString[];
}

let applicationAnimations = true;
export const defaultFontSettings: Partial<TextProps> = {
  fontFamily: 'Ubuntu',
  fontSize: 100,
};

export const Config: Config = {
  debug: false,
  domRendererEnabled: false,
  focusDebug: false,
  keyDebug: false,
  focusHistoryDebug: 0,
  get animationsEnabled() {
    return applicationAnimations && !wantsReducedMotion();
  },
  set animationsEnabled(enabled: boolean) {
    applicationAnimations = enabled;
  },
  animationSettings: {
    duration: 250,
    easing: 'ease-in-out',
  },
  convertToShader: defaultConvertToShader,
  setActiveElement: (elm) => setActiveElementSignal(elm),
  fontSettings: defaultFontSettings,
  fontWeightAlias: {
    thin: 100,
    light: 300,
    regular: '',
    400: '',
    medium: 500,
    bold: 700,
    black: 900,
  },
  focusStateKey: '$focus',
  lockStyles: true,
  repeatingKeys: ['Up', 'Down', 'Left', 'Right'],
  keyUpReliable: true,
  preventDefaultOnHandledKeys: false,
  overflowAudit: isDev ? 'warn' : false,
  rendererOptions: {},
  stateOrder: [],
};
