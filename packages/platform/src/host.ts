/**
 * The host contract: what a platform supplies so that one Solid scene can run
 * on it. A host owns its process and surface lifecycle; `startApp` does the
 * rest the same way on every platform.
 *
 * Adding a platform means writing one `HostDefinition`. A new graphics model
 * also needs a backend in `@solid-multiplatform/renderer`.
 */
import { createComponent, type JSXElement } from 'solid-js';
import type { SceneRenderer } from '@solid-multiplatform/renderer/contracts';
import { HostScope } from './app/context.js';
import { Config } from './core/config.js';
import type { HistorySource } from './core/history.js';
import { isElementNode } from './core/utils.js';
import {
  getRenderer,
  loadFonts,
  setRendererFactory,
  type RendererFactory,
} from './core/lightningInit.js';
import type { FontLoadOptions } from './core/intrinsicTypes.js';
import {
  useFocusManager,
  type KeyEventTarget,
  type KeyMap,
} from './core/focusManager.js';
import { createRenderer, rootNode } from './render.js';
import {
  setCapabilities,
  type PlatformCapabilities,
  type PlatformTarget,
} from './sdk/capabilities.js';
import type { EditorHost } from './sdk/editor.js';
import type { KeyEventLike } from './core/focusManager.js';
import type { BackDispatcher } from './sdk/shortcuts.js';
import {
  createScenePointer,
  type PointerSource,
  type ScenePointerOptions,
} from './sdk/input.js';
import { attachSemantics, type SemanticsSink } from './sdk/semantics.js';
import { imageMemoryBudget, trimImageMemory } from './sdk/images.js';
import { peekService } from './sdk/registry.js';
import { bindPreferences } from './sdk/preferences.js';
import type {
  TitleBarMode,
  WindowChrome,
  WindowChromeState,
} from './sdk/chrome.js';

export type Disposer = () => void;
export type { TitleBarMode, WindowChrome, WindowChromeState };

export type { HistoryLocation, HistorySource } from './core/history.js';
export { createMemoryHistory } from './core/history.js';

/** Renderer settings an app passes; each backend reads the ones it knows. */
export type HostRendererSettings = Parameters<RendererFactory>[0];

/** What a host hands to the app once its drawing surface exists. */
export interface HostContext<Surface = unknown> {
  readonly target: PlatformTarget;
  /** The host's drawing surface: an element, a native view, a SceneGraph group. */
  readonly surface: Surface;
  /** Builds this host's scene backend on its surface. */
  createRenderer(settings: HostRendererSettings): SceneRenderer;
  /** Loads fonts when the backend does not take them through `loadFont`. */
  readonly loadFonts?: (fonts: FontLoadOptions[]) => Promise<void>;
  /** Remote, keyboard and gamepad keys, already in the platform's key names. */
  readonly keys: KeyEventTarget;
  /**
   * Pointer and touch input, where the platform has it. The host reports
   * where the pointer is; finding the node under it and telling a click from
   * a hold or a drag is the framework's part. A host without one pays
   * nothing for pointer support.
   */
  readonly pointer?: PointerSource;
  /**
   * Where the scene's accessibility semantics go, on a platform whose
   * assistive technology can read them. Without one the scene keeps none.
   */
  readonly semantics?: SemanticsSink;
  /** Native text entry: IME, on-screen keyboard, autofill. */
  readonly text?: EditorHost;
  /**
   * Where the router keeps its history. The web host supplies the browser's
   * `window.history`; a host with no browser supplies an in-memory stack that
   * its Back handling drives. The router reads `window` only when neither is
   * available, and only on the web.
   */
  readonly history?: HistorySource;
  /**
   * The window's title bar, where the host has one: its mode, state and
   * controls. A target without a window omits it.
   */
  readonly chrome?: WindowChrome;
  /**
   * The host's one Back dispatcher. Roku Back, Android hardware Back, the
   * Siri Remote's Menu, the iOS edge swipe, a browser TV's Back key and the
   * PS4 cancel button all deliver through it; a screen history registers its
   * navigation with it, and the focus path gets one synthetic mapped Back.
   * Omitted on a host with no Back.
   */
  readonly back?: BackDispatcher;
  /**
   * Leaves the app, where the target can: Roku `exitApp`, Android activity
   * finish, a browser TV's platform exit. Plain web and PS4 omit it rather
   * than pretend `window.close` worked.
   */
  exit?(): void;
  /** Whatever plugins on this target attach to (native root view, window). */
  readonly native?: unknown;
}

export interface HostDefinition<Surface = unknown> {
  readonly target: PlatformTarget;
  /** Departures from the target's default capabilities. */
  readonly capabilities?: Partial<Omit<PlatformCapabilities, 'target'>>;
  /**
   * Starts the platform and calls `run` once a surface exists. The host calls
   * the disposer `run` returns when the platform tears the app down (window
   * closed, activity destroyed, channel exited), and may call `run` again if
   * the platform recreates the surface. A host that can be stopped from code
   * returns a disposer of its own.
   */
  launch(run: (context: HostContext<Surface>) => Disposer): Disposer | void;
}

export interface AppOptions {
  /** Renderer settings; `Config.rendererOptions` when omitted. */
  renderer?: HostRendererSettings;
  /** Fonts to load; the download overlaps renderer start-up. */
  fonts?: FontLoadOptions[];
  /** Additions to the default key map. */
  keyMap?: Partial<KeyMap>;
  /**
   * How a pointer behaves, where the host has one: the hover and pressed
   * state names, focus on hover, hold time and drag slop.
   */
  pointer?: Omit<ScenePointerOptions, 'cursor'>;
}

/**
 * The input and output of a host that a scene is wired to, and what the app
 * reads with `useHost`: the target's name and the host's native root.
 */
export type HostWiring = Partial<
  Pick<
    HostContext,
    | 'keys'
    | 'pointer'
    | 'semantics'
    | 'target'
    | 'native'
    | 'text'
    | 'history'
    | 'chrome'
    | 'back'
    | 'exit'
  >
>;

/**
 * Renders `app` with the renderer already chosen and wires it to `host`:
 * the user's text size, contrast and motion settings to the framework's
 * signals (`bindPreferences`), keys to focus, the pointer to the nodes under
 * it, the scene's semantics to the host's sink. Interactive nodes need no
 * registration: see `sdk/input.ts` for which nodes a pointer reaches and
 * `sdk/semantics.ts` for what assistive technology is told. `startApp` calls
 * this; a host that has not moved to `startApp` and installs its renderer
 * itself calls it directly.
 */
export function mountApp(
  app: () => JSXElement,
  host: HostWiring = {},
  options: AppOptions = {},
): Disposer {
  const fonts = options.fonts ? loadFonts(options.fonts) : undefined;
  const settings = options.renderer ?? Config.rendererOptions;
  const { render, renderer } = createRenderer(settings);
  // A missing font must not stop the app; text falls back when it can.
  fonts?.catch((error: unknown) => console.error('Font load failed', error));
  const before = rootNode.children.slice();
  // Released by hand and not by the render's owner: an app that throws while
  // rendering leaves no owner to dispose.
  const release: Disposer[] = [];
  const releaseAll = () => {
    while (release.length > 0) release.pop()!();
  };
  // On a backend that takes them: the device's image budget, unless the app
  // chose its own (textureMemory.criticalThreshold; other textureMemory
  // fields leave the budget to the device), and image memory freed when the
  // system asks (an OS event: nothing while idle). Another backend never
  // loads the service.
  const scene = renderer as SceneRenderer;
  const memory = (
    settings as { textureMemory?: { criticalThreshold?: number } } | undefined
  )?.textureMemory;
  if (memory?.criticalThreshold === undefined) applyImageMemoryBudget(scene);
  if (scene.trimMemory !== undefined) {
    const stop = peekService('memory')?.subscribe?.((level) =>
      trimImageMemory(level),
    );
    if (stop !== undefined) release.push(stop);
  }
  let dispose: Disposer;
  try {
    // Before the first layout: text is measured at the user's size.
    release.push(bindPreferences());
    dispose = render(() => {
      useFocusManager(options.keyMap, host.keys);
      const source = host.pointer;
      if (source !== undefined) {
        const pointer = createScenePointer(
          rootNode,
          {
            ...options.pointer,
            cursor: source.setCursor && ((style) => source.setCursor!(style)),
          },
          host.keys,
        );
        release.push(() => pointer.dispose(), source.connect(pointer));
        // Tab moves focus among the scene's stops (Shift+Tab backwards).
        // The focus manager's key map has no Tab: it is a keyboard concept,
        // not a remote one, and `focusNext` already walks the tree and the
        // active focus trap.
        const keys = host.keys;
        if (keys !== undefined) {
          const onTab = (event: KeyEventLike) => {
            if (event.key !== 'Tab') return;
            if (pointer.focusNext(event.shiftKey === true))
              event.preventDefault?.();
          };
          keys.addEventListener('keydown', onTab);
          release.push(() => keys.removeEventListener('keydown', onTab));
        }
      }
      if (host.semantics !== undefined) {
        release.push(attachSemantics(rootNode, host.semantics));
      }
      return createComponent(HostScope.Provider, {
        value: host,
        get children() {
          return app();
        },
      });
    });
  } catch (error) {
    releaseAll();
    throw error;
  }
  return () => {
    dispose();
    releaseAll();
    // Disposing the render leaves its nodes in the root: take them out, so
    // that the next app on this root starts from an empty scene.
    for (const child of rootNode.children.slice()) {
      if (before.indexOf(child) !== -1) continue;
      rootNode.removeChild(child);
      if (isElementNode(child)) child.destroy();
    }
  };
}

/**
 * The device's texture budget (`imageMemoryBudget`), set once on a backend
 * that takes one, never above the budget it already has (a host may have set
 * a lower one; 0, thresholds off, stays off).
 */
function applyImageMemoryBudget(renderer: SceneRenderer): void {
  if (
    renderer.setImageMemoryBudget === undefined ||
    renderer.memoryInfo === undefined
  )
    return;
  const budget = imageMemoryBudget();
  if (budget === undefined) return;
  const current = renderer.memoryInfo().criticalThreshold;
  if (current > 0) renderer.setImageMemoryBudget(Math.min(current, budget));
}

/**
 * Runs `app` on `host`: declares the target's capabilities, builds the host's
 * renderer, loads fonts, wires keys, pointer and semantics and renders.
 * Nothing here runs per frame. Returns the host's own disposer when it has
 * one.
 */
export function startApp<Surface>(
  host: HostDefinition<Surface>,
  app: (context: HostContext<Surface>) => JSXElement,
  options: AppOptions = {},
): Disposer | void {
  return host.launch((context) => {
    setCapabilities(host.target, host.capabilities);
    setRendererFactory(
      (settings) => context.createRenderer(settings),
      context.loadFonts,
    );
    let unmount: Disposer;
    try {
      unmount = mountApp(() => app(context), context, options);
    } catch (error) {
      setRendererFactory(undefined);
      throw error;
    }
    return () => {
      try {
        unmount();
        (getRenderer() as SceneRenderer | undefined)?.destroy();
      } finally {
        setRendererFactory(undefined);
      }
    };
  });
}
