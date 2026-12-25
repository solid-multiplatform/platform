import { Config } from '@solid-multiplatform/platform';
import { createInputScope } from '@solid-multiplatform/platform/input';
import { pressKey } from '@solid-multiplatform/platform/focusManager';
import { bindTVViewport } from './viewport.mjs';
import { standardKeys, tizenMediaKeys, vendorKeys } from './keys.mjs';

export { bindTVViewport };

/**
 * Mouse events as scene points, written into one object: the scene reads a
 * point during the call and keeps nothing, so a move allocates nothing.
 * Without `toScene` the root is a 1920×1080 stage.
 */
function scenePoints(root, toScene) {
  const point = { x: 0, y: 0 };
  return (e) => {
    if (toScene) {
      const p = toScene(e);
      point.x = p.x;
      point.y = p.y;
    } else {
      const box = root.getBoundingClientRect();
      point.x = ((e.clientX - box.left) * 1920) / box.width;
      point.y = ((e.clientY - box.top) * 1080) / box.height;
    }
    return point;
  };
}

/**
 * Gives a remote key event its W3C name. Engines before Chromium 51 (webOS 3,
 * Tizen 3.0) send a keyCode and no `key`, and every engine names a vendor
 * button its own way.
 */
function nameKey(e) {
  const code = e.keyCode;
  const key = e.key;
  const name =
    vendorKeys[code] ??
    (key && key !== 'Unidentified' ? undefined : standardKeys[code]);
  if (!name || key === name) return;
  try {
    Object.defineProperty(e, 'key', { configurable: true, value: name });
  } catch {
    /* Firmware keyCode remains available. */
  }
}

/**
 * Registers the Tizen keys the app takes from the system: the media keys and
 * `extra`, each only where the TV lists it. A key the TV refuses stays the
 * system's. Runs once, at launch; `release` unregisters them.
 */
function registerTizenKeys(extra, release) {
  const device = globalThis.tizen?.tvinputdevice;
  if (!device) return;
  let supported;
  try {
    supported = device.getSupportedKeys().map((k) => k.name);
  } catch {
    return;
  }
  for (const key of new Set([...tizenMediaKeys, ...extra])) {
    if (!supported.includes(key)) continue;
    try {
      device.registerKey(key);
    } catch {
      continue;
    }
    release.push(() => {
      try {
        device.unregisterKey(key);
      } catch {
        /* The app is closing: the TV takes its keys back. */
      }
    });
  }
}

/**
 * The remote of a browser TV: W3C names for its keys (see {@link nameKey}),
 * the Tizen keys the app registers, and, unless `pointer` is false, the mouse
 * events of a pointer remote as the host's pointer source (`input`). A
 * remote-only build passes `pointer: false` and listens for no mouse.
 *
 * On webOS the pointer is LG's Magic Remote, which has two modes
 * (https://webostv.developer.lge.com/develop/guides/magic-remote): with the
 * cursor shown, what the pointer is over takes focus; an arrow key hides the
 * cursor and the keys move focus from there. webOS reports the switch as
 * `cursorStateChange` on the document, with `event.detail.visibility`
 * (https://webostv.developer.lge.com/develop/guides/system-ui-visibility).
 * Focus already sits where the pointer left it, so a hidden cursor only
 * takes its hover state away; the next move after it shows focuses again.
 *
 * Nothing here runs while the remote is still: the Tizen keys are registered
 * once, and the listeners act only on input.
 */
export function bindBrowserTV(target, root, toScene, options = {}) {
  const webos = target === 'webos';
  const scope =
    options.pointer === false
      ? undefined
      : createInputScope({ hoverFocus: webos });
  const release = [];
  const on = (el, type, fn, opts) => {
    el.addEventListener(type, fn, opts);
    release.push(() => el.removeEventListener(type, fn, opts));
  };
  if (scope) {
    const at = scenePoints(root, toScene);
    on(root, 'mousedown', (e) => {
      if (e.button === 0) scope.down(1, at(e));
    });
    on(window, 'mousemove', (e) => scope.move(1, at(e)));
    on(window, 'mouseup', (e) => {
      if (e.button === 0) scope.up(1, at(e));
    });
    on(
      root,
      'wheel',
      (e) => {
        if (scope.wheel(at(e), e.deltaX, e.deltaY)) e.preventDefault();
      },
      { passive: false },
    );
    on(window, 'blur', scope.cancelAll);
    if (webos)
      on(document, 'cursorStateChange', (e) => {
        if (e.detail?.visibility === false) scope.leave();
      });
  }
  on(document, 'keydown', nameKey, true);
  on(document, 'keyup', nameKey, true);
  if (webos) {
    // LG's OK button can swallow its key-up: a key with no key-up yet is not
    // known to be held until it repeats (useHold resolves such a press as a
    // tap).
    const keyUpReliable = Config.keyUpReliable;
    Config.keyUpReliable = false;
    release.push(() => (Config.keyUpReliable = keyUpReliable));
  }
  if (target === 'tizen') registerTizenKeys(options.remoteKeys ?? [], release);
  return {
    input: scope,
    dispose() {
      for (const f of release.reverse()) f();
      scope?.dispose();
    },
  };
}

/**
 * The PS4 browser's input: a mouse pointer and left click, and nothing else
 * the host declares. The pointer moves focus (the scene's hover focus), a
 * click activates what is under it, and a click on empty space presses Enter
 * on the focused node, which is the console's Select. A browser Back key is
 * cancelled and delivered as Escape; the browser never navigates away.
 *
 * Nothing here runs while the pointer is still: no timers, no frame work.
 * A move reuses one point object and allocates nothing beyond the hit test.
 */
export function bindPS4(root, toScene) {
  const scope = createInputScope({ hoverFocus: true });
  const release = [];
  const on = (el, type, fn, opts) => {
    el.addEventListener(type, fn, opts);
    release.push(() => el.removeEventListener(type, fn, opts));
  };
  const at = scenePoints(root, toScene);
  // A press that missed every target: on release, Enter goes to the focus.
  let missed = false;
  on(root, 'mousedown', (e) => {
    if (e.button !== 0) return;
    missed = !scope.down(1, at(e));
  });
  on(window, 'mousemove', (e) => scope.move(1, at(e)));
  on(window, 'mouseup', (e) => {
    if (e.button !== 0) return;
    scope.up(1, at(e));
    if (missed) pressKey('Enter', ENTER);
    missed = false;
  });
  on(
    root,
    'wheel',
    (e) => {
      if (scope.wheel(at(e), e.deltaX, e.deltaY)) e.preventDefault();
    },
    { passive: false },
  );
  on(window, 'blur', () => {
    missed = false;
    scope.cancelAll();
  });
  // The console's Back button arrives as a browser Back key. Cancel its
  // default (the webview must not navigate); the host's Back dispatcher,
  // listening on the same document, sees the key next and gives it to the
  // focus path, screen history and the root policy. This is a key fallback,
  // not a declared input kind: capabilities still say mouse only.
  on(
    document,
    'keydown',
    (e) => {
      if (
        e.key === 'BrowserBack' ||
        e.key === 'GoBack' ||
        e.keyCode === 166 ||
        e.keyCode === 461 ||
        e.key === 'Backspace' ||
        e.key === 'Escape'
      ) {
        e.preventDefault();
      }
    },
    true,
  );
  return {
    input: scope,
    dispose() {
      for (const f of release.reverse()) f();
      scope.dispose();
    },
  };
}

const ENTER = Object.freeze({
  key: 'Enter',
  keyCode: 13,
  which: 13,
  repeat: false,
  preventDefault() {},
  stopPropagation() {},
});

/**
 * A browser TV's host. `create` is the web host of the build's backend
 * (`webHost`, or `canvasHost` for Canvas 2D); around it this fits
 * the fixed TV stage in the window and binds the remote. `options` are the
 * web host's; `pointer: false` leaves the pointer remote out, and
 * `remoteKeys` names the Tizen keys the app takes besides the media keys
 * (see {@link bindBrowserTV}). `ps4: true` binds the PS4's pointer-only input
 * instead (see {@link bindPS4}).
 */
export function tvHost(create, options = {}) {
  let display;
  const host = create({
    ...options,
    // The TV's pointer is bound here: mouse events, which every TV browser
    // has, in stage coordinates.
    pointer: false,
    viewport: (surface) => (display = bindTVViewport(surface)),
  });
  return {
    target: host.target,
    capabilities: host.capabilities,
    launch(run) {
      return host.launch((context) => {
        const tv = options.ps4
          ? bindPS4(context.surface, display.point)
          : bindBrowserTV(context.target, context.surface, display.point, {
              pointer: options.pointer,
              remoteKeys: options.remoteKeys,
            });
        let stop;
        try {
          stop = run({ ...context, pointer: tv.input });
        } catch (error) {
          tv.dispose();
          throw error;
        }
        return () => {
          try {
            stop();
          } finally {
            tv.dispose();
          }
        };
      });
    },
  };
}

/**
 * The PlayStation 4 host: the browser TV host with the pointer-only input
 * (focus follows the pointer, left click is Select, Back is Escape). `create`
 * is `webHost`, or `canvasHost` for a Canvas 2D build.
 */
export function ps4Host(create, options = {}) {
  return tvHost(create, { ...options, target: 'ps4', ps4: true });
}
