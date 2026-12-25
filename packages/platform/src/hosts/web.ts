/**
 * The browser host: WebGL on a page element, DOM key events, pointer and
 * touch input, an ARIA mirror of the scene for screen readers, native text
 * fields, and the browser viewport (size, safe area, on-screen keyboard,
 * colour scheme). Browser TVs use it with their own `target`, wrapped by
 * `tvHost` for the fixed TV stage and the remote.
 */
import {
  RendererMain,
  type RendererMainSettings,
} from '@solid-multiplatform/renderer';
import type { SceneRenderer } from '@solid-multiplatform/renderer/contracts';
import { Cutout } from '@solid-multiplatform/renderer/webgl/shaders';
import { registerDefaultShaders } from './webgl-shaders.js';
import type {
  HostContext,
  HostDefinition,
  HostRendererSettings,
} from '../host.js';
import { bindBrowserViewport } from './web-services/viewport.js';
import type { PlatformTarget } from '../sdk/capabilities.js';
import { resetCursor, setCursor } from '../sdk/cursor.js';
import { tvLaunchLinks } from './tv-launch-links.js';
import { createBrowserHistory } from './web-history.js';
import { bindBackKey, createBackDispatcher } from '../sdk/shortcuts.js';
import {
  browserEditorHost,
  type ScenePageTransform,
} from './web-services/editor.js';
import { bindPointerEvents, type PointerSource } from '../sdk/input.js';
import { installServices } from '../sdk/registry.js';
import { browserSemantics } from './web-services/semantics.js';
import { browserDeviceServices } from './web-services/device.manifest.js';
import { webAppServices, webServices } from './web-services/index.js';

export interface WebHostOptions {
  /** The element to draw in, or its id. Defaults to `app`. */
  root?: string | HTMLElement;
  target?: Extract<PlatformTarget, 'web' | 'tizen' | 'webos' | 'vizio' | 'ps4'>;
  /**
   * Keeps this app's settings apart from other apps on the same origin.
   * Defaults to `app`.
   */
  namespace?: string;
  /**
   * Mouse, touch and pen input. On unless `false`; a remote-only build that
   * turns it off listens for no pointer events and never searches the scene
   * for one.
   */
  pointer?: boolean;
  /**
   * The ARIA mirror of the scene that screen readers read. On for `web` and
   * off for browser TVs unless set.
   */
  semantics?: boolean;
  /**
   * Replaces the browser viewport binding. A browser TV fits a fixed stage in
   * the window instead of following the element's size.
   */
  viewport?: (surface: HTMLElement) => WebViewport;
}

export interface WebViewport {
  /** Called once the renderer exists. */
  attach?(): void;
  /**
   * Where the scene is drawn in the surface, for what the host places over
   * it (a text editor). Left out, a scene unit is a CSS pixel of the
   * surface. A browser TV's stage is scaled to the window and centred.
   */
  sceneToPage?(): ScenePageTransform;
  dispose(): void;
}

/**
 * Leaving a browser TV. A plain page and the PS4 browser have no exit the
 * framework can perform, so they report it unavailable instead of pretending
 * `window.close` worked.
 *
 * Vizio reports it unavailable too. Its exit is a call into the SmartCast
 * companion library, whose reference only registered partners can read;
 * third-party porting guides name `window.VIZIO.exitApplication()`, which is
 * not confirmed, and the generated page loads no vendor script that would
 * define it.
 */
function browserExit(
  target: Extract<PlatformTarget, 'web' | 'tizen' | 'webos' | 'vizio' | 'ps4'>,
): (() => void) | undefined {
  if (target === 'tizen') {
    const tizen = (
      globalThis as {
        tizen?: {
          application?: { getCurrentApplication?(): { exit?(): void } };
        };
      }
    ).tizen;
    const app = tizen?.application?.getCurrentApplication;
    if (app !== undefined) {
      return () => {
        try {
          app().exit?.();
        } catch {
          // The platform refused; nothing else can leave the app.
        }
      };
    }
  }
  if (target === 'webos') {
    const webos = (globalThis as { webOS?: { platformBack?(): void } }).webOS;
    if (webos?.platformBack !== undefined) {
      return () => {
        try {
          webos.platformBack?.();
        } catch {
          // Same: the launcher decides.
        }
      };
    }
  }
  return undefined;
}

/** The page element a web host draws in. */
export function webSurface(root: string | HTMLElement = 'app'): HTMLElement {
  const element =
    typeof root === 'string' ? document.getElementById(root) : root;
  if (!element) throw new Error(`No element with id "${String(root)}"`);
  return element;
}

/**
 * A web host around any backend that draws in a page element. `webHost` uses
 * WebGL; the legacy Canvas 2D host passes its own renderer.
 */
export function createWebHost(
  options: WebHostOptions,
  createRenderer: (
    settings: HostRendererSettings,
    surface: HTMLElement,
  ) => SceneRenderer,
  loadFonts?: HostContext['loadFonts'],
  /**
   * Registers the backend's `cutout` shader with the scene. With it the host
   * offers `videoSurface`; it is called with the first surface, so an app
   * that shows no video compiles nothing for it.
   */
  registerCutout?: () => void,
): HostDefinition<HTMLElement> {
  const target = options.target ?? 'web';
  return {
    target,
    launch(run) {
      const surface = webSurface(options.root);
      // First: binding the viewport reads the colour scheme service.
      const launchLinks =
        target === 'webos' || target === 'tizen'
          ? tvLaunchLinks(target)
          : undefined;
      // What this browser can back is read now: a TV's browser has no
      // vibration motor, rotation or system bars, and haptics and keepAwake
      // need their APIs. Those it lacks report `unavailable`.
      const removeServices = installServices({
        ...webServices,
        ...browserDeviceServices(target),
        ...(launchLinks && { links: launchLinks.port }),
        ...webAppServices(options.namespace ?? 'app'),
        ...(registerCutout && {
          videoSurface: () =>
            import('./web-video.js').then((m) =>
              m.webVideoSurface(surface, registerCutout),
            ),
        }),
      });
      const viewport = options.viewport?.(surface) ?? {
        dispose: bindBrowserViewport(surface),
      };
      const semantics =
        (options.semantics ?? target === 'web')
          ? browserSemantics(surface)
          : undefined;
      // One point for every event: the scene reads it and keeps nothing.
      const point = { x: 0, y: 0 };
      const pointer: PointerSource | undefined =
        options.pointer === false
          ? undefined
          : {
              connect: (sink) =>
                bindPointerEvents(surface, sink, (x, y) => {
                  const box = surface.getBoundingClientRect();
                  point.x = x - box.left;
                  point.y = y - box.top;
                  return point;
                }),
              setCursor: (style) =>
                style === undefined ? resetCursor() : setCursor(style),
            };
      // One dispatcher beside the one history. Roku, Android, browser-TV and
      // PS4 all deliver Back here; the browser toolbar goes through the
      // router's traversal flag.
      const exit = browserExit(target);
      const back = createBackDispatcher(
        exit === undefined ? {} : { onExit: exit },
      );
      const releaseBack = bindBackKey(document, back);
      const release = () => {
        releaseBack();
        semantics?.dispose();
        viewport.dispose();
        removeServices();
        launchLinks?.dispose();
      };
      let stop: () => void;
      try {
        stop = run({
          target,
          surface,
          native: surface,
          keys: document,
          pointer,
          semantics,
          text: browserEditorHost(surface, {
            sceneToPage: viewport.sceneToPage?.bind(viewport),
          }),
          history: createBrowserHistory(),
          back,
          exit,
          loadFonts,
          createRenderer: (settings) => createRenderer(settings, surface),
        });
        viewport.attach?.();
      } catch (error) {
        release();
        throw error;
      }
      return () => {
        try {
          stop();
        } finally {
          release();
        }
      };
    },
  };
}

export function webHost(
  options: WebHostOptions = {},
): HostDefinition<HTMLElement> {
  let renderer: RendererMain;
  return createWebHost(
    options,
    (settings, surface) => {
      renderer = new RendererMain(settings as RendererMainSettings, surface);
      // Rounded corners, borders, shadows and gradients are shaders of the
      // WebGL backend: an app started on this host draws them without asking.
      // Only `webHost` reaches this module's shader import; `createWebHost`
      // with another backend leaves it to the bundler to drop.
      registerDefaultShaders(renderer);
      return renderer;
    },
    undefined,
    () => renderer.registerShaderType('cutout', Cutout),
  );
}
