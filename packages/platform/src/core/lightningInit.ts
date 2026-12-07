import type * as lng from '@solid-multiplatform/renderer';
import {
  createDefaultRenderer,
  prefetchFont,
  browserHost,
} from '#default-backend';
import type { SceneRenderer } from '@solid-multiplatform/renderer/contracts';
import { Config, DOM_RENDERING } from './config.js';
import type { DOMRendererMain } from '@solid-multiplatform/renderer/dom';
import { DomRendererMainSettings } from '@solid-multiplatform/renderer/dom';
import { FontLoadOptions } from './intrinsicTypes.js';

export type SdfFontType = 'ssdf' | 'msdf';
// Global renderer instance: can be either the Lightning or DOM implementation
export let renderer: lng.RendererMain | DOMRendererMain | SceneRenderer;

export const getRenderer = () => renderer;

/** Releases the active renderer and lets fonts queue for the next scene. */
export function releaseRenderer(instance: typeof renderer): void {
  if (instance === undefined || instance !== renderer) return;
  // Like before the first mount, there is no renderer between scenes. Keep
  // the exported binding's existing type for applications using it mounted.
  renderer = undefined!;
  instance.destroy();
}

/**
 * A host-provided renderer implementation (a native platform backend, for
 * example). When set, \`startLightningRenderer\` constructs it in place of the
 * bundled WebGL renderer. This is a public, supported seam: the host installs
 * the factory before the app calls \`createRenderer()\`; no module patching or
 * source rewriting is involved.
 */
export type RendererFactory = (
  settings: lng.RendererMainSettings | DomRendererMainSettings,
  rootId: string | object,
) => SceneRenderer;

let rendererFactory: RendererFactory | undefined;
type HostFontLoader = (fonts: FontLoadOptions[]) => Promise<void>;
let hostFontLoader: HostFontLoader | undefined;

/**
 * Install (or clear, with \`undefined\`) the renderer factory used by
 * \`createRenderer()\`. Call before the app creates its renderer.
 */
export function setRendererFactory(
  factory: RendererFactory | undefined,
  loadHostFonts?: HostFontLoader,
): void {
  rendererFactory = factory;
  hostFontLoader = loadHostFonts;
}

/** The installed renderer factory, or undefined for the bundled one. */
export function getRendererFactory(): RendererFactory | undefined {
  return rendererFactory;
}

// @solid-multiplatform/renderer 2.0 has one engine (WebGL) and one text engine (SDF), so
// these settings are gone; apps written for 1.x still pass them.
const REMOVED_SETTINGS = ['renderEngine', 'fontEngines'];

const warned: { [message: string]: true | undefined } = {};

/** `console.warn`, once per page, in every build (not only in dev). */
function warnOnce(message: string) {
  if (warned[message] !== true) {
    warned[message] = true;
    console.warn(message);
  }
}

/**
 * `options` without the settings 2.0 removed, each warned about once. The
 * app's own object is not touched: the same object is returned when it has
 * none of them, a copy when it does.
 */
function withoutRemovedSettings<T extends object>(options: T): T {
  const source = options as { [name: string]: unknown };
  let found = false;
  for (let i = 0; i < REMOVED_SETTINGS.length; i++) {
    const name = REMOVED_SETTINGS[i]!;
    if (source[name] !== undefined) {
      found = true;
      warnOnce(
        '[solid] Config.rendererOptions.' +
          name +
          ' was removed in @solid-multiplatform/renderer 2.0 and is ignored',
      );
    }
  }
  if (found === false) {
    return options;
  }

  const copy: { [name: string]: unknown } = {};
  const keys = Object.keys(source);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    if (REMOVED_SETTINGS.indexOf(key) === -1) {
      copy[key] = source[key];
    }
  }
  return copy as T;
}

/**
 * 1.10's `renderer.stage.shManager.registerShaderType(...)`: in 2.0 the stage
 * is the renderer and `registerShaderType` is on it. Defined once, here, as an
 * alias of the renderer; it warns the first time an app reads it.
 */
function aliasShManager(rendererMain: lng.RendererMain) {
  Object.defineProperty(rendererMain, 'shManager', {
    configurable: true,
    get() {
      warnOnce(
        '[solid] renderer.stage.shManager was removed in @solid-multiplatform/renderer 2.0: use renderer.registerShaderType',
      );
      return rendererMain;
    },
  });
}

export function startLightningRenderer(
  options: lng.RendererMainSettings | DomRendererMainSettings,
  rootId: string | object = 'app',
) {
  // Inlined (not isDomRendererActive()) so bundlers can fold DOM_RENDERING to
  // false and drop the DOMRendererMain branch + import in WebGL builds.
  const enableDomRenderer = DOM_RENDERING && Config.domRendererEnabled;
  const settings = withoutRemovedSettings(options);

  if (browserHost && enableDomRenderer && rendererFactory === undefined) {
    if (typeof rootId !== 'string' && !(rootId instanceof HTMLElement))
      throw new TypeError('DOM renderer requires an element');
    // The DOM backend reads font defaults from the live Config object.
    browserHost.configureDomRenderer(Config);
    // Its stage has its own (inert) shManager.
    renderer = new browserHost.DOMRendererMain(settings, rootId);
  } else if (rendererFactory !== undefined) {
    // A host backend (native platform, headless harness). It owns its own
    // frame/idle signalling and exposes the renderer contract the framework
    // reads; the bundled WebGL renderer is not constructed at all.
    renderer = rendererFactory(settings, rootId);
  } else {
    const rendererMain = createDefaultRenderer(
      settings as lng.RendererMainSettings,
      rootId,
    );
    aliasShManager(rendererMain);
    renderer = rendererMain;
  }

  // A stage now exists, so any fonts requested before this point can finish.
  flushPendingFonts();

  return renderer;
}

/**
 * A `loadFonts()` call made before the renderer existed. The download is
 * already in flight; only the stage-dependent half is still owed.
 */
interface PendingFontLoad {
  fonts: FontLoadOptions[];
  resolve: () => void;
  reject: (reason?: unknown) => void;
}

const pendingFontLoads: PendingFontLoad[] = [];

/**
 * Hand fonts to the stage. Requires a renderer.
 */
function attachFonts(fonts: FontLoadOptions[]) {
  if (hostFontLoader) return hostFontLoader(fonts);
  // Inlined so the loadFontToDom branch + import tree-shake in WebGL builds.
  const enableDomRenderer = DOM_RENDERING && Config.domRendererEnabled;
  return Promise.all(
    fonts.map((font) => {
      // WebGL — SDF (renderer 2.x renders SDF text only)
      if (
        !enableDomRenderer &&
        'type' in font &&
        (font.type === 'msdf' || font.type === 'ssdf')
      ) {
        return (renderer as lng.RendererMain).stage.loadFont(
          'sdf',
          font as lng.FontLoadOptions,
        );
      }
      // DOM — Web
      if ('fontUrl' in font && enableDomRenderer) {
        browserHost?.loadFontToDom(font);
      }
    }),
  );
}

function flushPendingFonts() {
  if (pendingFontLoads.length === 0) {
    return;
  }

  const queued = pendingFontLoads.splice(0, pendingFontLoads.length);
  for (let i = 0; i < queued.length; i++) {
    const pending = queued[i]!;
    attachFonts(pending.fonts).then(() => pending.resolve(), pending.reject);
  }
}

/**
 * Load fonts into the renderer.
 *
 * Can be called either side of `createRenderer()`. Calling it *first* is
 * preferred: the downloads start immediately and overlap the renderer's boot
 * (GL context, shaders, buffers) instead of queueing behind it. The fonts are
 * then attached to the stage as soon as it exists.
 *
 * The returned promise resolves when the fonts are attached to the stage — so
 * when called before `createRenderer()`, it cannot settle until
 * `createRenderer()` has run. Do not `await` it before creating the renderer.
 */
export async function loadFonts(fonts: FontLoadOptions[]) {
  if (renderer !== undefined) {
    await attachFonts(fonts);
    return;
  }

  // Inlined so the loadFontToDom branch + import tree-shake in WebGL builds.
  const enableDomRenderer = DOM_RENDERING && Config.domRendererEnabled;
  const deferred: FontLoadOptions[] = [];

  for (let i = 0; i < fonts.length; i++) {
    const font = fonts[i]!;

    // The DOM path registers fonts with the document, never with a stage —
    // there is nothing to wait for, so finish it here.
    if (enableDomRenderer) {
      if ('fontUrl' in font) {
        browserHost?.loadFontToDom(font);
      }
      continue;
    }

    // Starts the download now; the stage-dependent half is owed until
    // `createRenderer()` runs and `flushPendingFonts()` attaches it.
    if (rendererFactory === undefined)
      prefetchFont(font as lng.FontPrefetchOptions);
    deferred.push(font);
  }

  if (deferred.length === 0) {
    return;
  }

  await new Promise<void>((resolve, reject) => {
    pendingFontLoads.push({ fonts: deferred, resolve, reject });
  });
}
