import '@nativescript/canvas-polyfill';
import { Application, Color, GridLayout } from '@nativescript/core';
import { Canvas } from '@nativescript/canvas';
import {
  bindCanvas,
  bindLifecycle,
  installShims,
  KeyBridge,
  releaseRenderer,
} from '@solid-multiplatform/platform/nativescript';
import { createMemoryHistory } from './history.mjs';
import { nativeEditorHost } from './editors.mjs';

/** The saved-state key of the history's stack (history.mjs `save`). */
const SAVED_HISTORY = 'solidMultiplatform.history';

/**
 * Reports a start-up failure where a release build can see it. Android release
 * bundling strips `console.*`, so an app that failed to start used to be a
 * black screen with nothing in logcat.
 */
function reportStartupFailure(message, error) {
  const detail = String(error?.stack ?? error?.message ?? error);
  const log = globalThis.android?.util?.Log;
  if (typeof log?.e === 'function')
    log.e('SolidMultiplatform', message + ': ' + detail);
  else if (typeof globalThis.NSLog === 'function')
    globalThis.NSLog('%@', 'SolidMultiplatform ' + message + ': ' + detail);
  else console.error(message, error);
}

// Android may restore the GridLayout object after destroying its native view.
// The canvas plugin releases the GL context at that point and cannot attach
// the same Canvas to the replacement activity.
class AndroidSceneCanvas extends Canvas {
  disposeNativeView() {
    try {
      this.stopScene?.();
    } catch (error) {
      reportStartupFailure('Native scene cleanup failed', error);
    } finally {
      super.disposeNativeView();
    }
  }
}

class AndroidSceneRoot extends GridLayout {
  constructor(makeScene) {
    super();
    this.makeScene = makeScene;
  }

  initNativeView() {
    super.initNativeView();
    this.scene = this.makeScene(this, AndroidSceneCanvas);
    this.addChild(this.scene);
  }

  disposeNativeView() {
    try {
      this.scene.stopScene?.();
    } finally {
      this.removeChild(this.scene);
      this.scene = undefined;
      super.disposeNativeView();
    }
  }
}

export function runNativeApp(
  target,
  loadApp,
  bindDevice,
  {
    createCanvas = (CanvasView) => new CanvasView(),
    createRoot = () => new GridLayout(),
    history: suppliedHistory,
  } = {},
) {
  installShims();
  const android = target === 'android' || target === 'android-tv';

  // One history for the task's life, so a scene that an activity recreation
  // remounts opens on the route the last one showed. Android also keeps its
  // stack in the activity's saved state: a relaunch from recents after the
  // system killed the process in the background starts from that stack
  // (the first activity's 'launch' carries the saved state). When the user
  // leaves the app (its last activity finished: Back at the root, or
  // `exit`), NativeScript raises 'exit' and the stack goes with the task: a
  // launch in the same process starts a new one. An app's own history is
  // the app's.
  let history = suppliedHistory;
  const launched = ({ savedInstanceState }) => {
    Application.off('launch', launched);
    history ??= createMemoryHistory(
      '',
      savedInstanceState?.getString(SAVED_HISTORY) ?? undefined,
    );
  };
  const save = ({ bundle }) => {
    if (typeof history?.save === 'function')
      bundle.putString(SAVED_HISTORY, history.save());
  };
  const left = () => {
    history = suppliedHistory;
  };
  if (android) {
    Application.on('launch', launched);
    Application.on('exit', left);
    Application.android.on('saveActivityState', save);
  }

  let stopped = false;
  let disposeCurrent;
  const makeScene = (root, CanvasView) => {
    const canvas = createCanvas(CanvasView);
    canvas.width = '100%';
    canvas.height = '100%';
    canvas.iosOverflowSafeArea = true;
    let active = !stopped;
    let binding;
    let lifecycle;
    let dispose;
    let renderer;
    let disposeRenderer;
    // The plugin sends surfaceResize after reattaching EGL to a new Surface
    // and after any change of the canvas's size. Either way the buffers are
    // new and hold nothing: an idle renderer owes them one frame (a paused
    // one draws it when it resumes). A resize the renderer made has asked
    // for that frame already; asking again is the same frame.
    const resized = () => renderer?.requestRender?.();
    const stop = () => {
      if (!active) return;
      active = false;
      if (disposeCurrent === stop) disposeCurrent = undefined;
      Application.off('exit', stop);
      canvas.off('ready', ready);
      lifecycle?.unbind();
      if (android) canvas.off('surfaceResize', resized);
      try {
        dispose?.();
      } finally {
        try {
          // Component apps destroy their renderer in startApp. Legacy apps
          // can return a Solid disposer that releases the scene owner only.
          disposeRenderer?.();
        } finally {
          if (typeof binding === 'function') binding();
          else binding?.dispose();
        }
      }
    };
    const start = async () => {
      const platform = await import('@solid-multiplatform/platform');
      if (!active) return;
      bindCanvas(canvas);
      platform.Config.preventDefaultOnHandledKeys = true;
      platform.setCapabilities(target);
      // Android repeats a held key itself: the host raises those repeats
      // (input.mjs), and the bridge runs no repeat timer of its own.
      const bridge = new KeyBridge(android ? { repeatDelay: 0 } : undefined);
      history ??= createMemoryHistory();
      const exit = android
        ? () => {
            try {
              Application.android.foregroundActivity?.finish?.();
            } catch {
              // The activity is already gone.
            }
          }
        : undefined;
      const back = platform.createBackDispatcher(
        exit === undefined ? {} : { onExit: exit },
      );
      binding = bindDevice(canvas, bridge, platform, root, history, back);
      lifecycle = bindLifecycle(() => renderer, bridge, Application);
      if (android) canvas.on('surfaceResize', resized);
      const app = await loadApp({
        target,
        root,
        canvas,
        keys: bridge,
        history,
        back,
        exit,
        text: nativeEditorHost(root, target, platform.getRenderer),
        input: binding.input,
      });
      if (!active) return;
      const previous = platform.getRenderer();
      try {
        dispose = app.mount();
      } finally {
        const mounted = platform.getRenderer();
        if (mounted !== previous) {
          renderer = mounted;
          if (android) {
            disposeRenderer = () => {
              if (platform.getRenderer() !== mounted) return;
              const { rootNode } = platform;
              for (const child of rootNode.children.slice())
                rootNode.removeChild(child);
              releaseRenderer(mounted);
            };
          }
        }
      }
    };
    const ready = () => {
      start().catch((error) => {
        try {
          stop();
        } finally {
          reportStartupFailure('Native app startup failed', error);
        }
      });
    };
    if (!active) return canvas;
    disposeCurrent = stop;
    Application.on('exit', stop);
    canvas.once('ready', ready);
    if (android) canvas.stopScene = stop;
    return canvas;
  };

  Application.run({
    create() {
      const root = android ? new AndroidSceneRoot(makeScene) : createRoot();
      // iOS screen bounds already include the viewport's UIKit safe insets.
      // Keep GridLayout from adding the same offset to its native children.
      if (target === 'ios') root.iosIgnoreSafeArea = true;
      root.backgroundColor = new Color('#000000');
      if (!android) root.addChild(makeScene(root, Canvas));
      return root;
    },
  });
  return () => {
    stopped = true;
    if (android) {
      Application.off('launch', launched);
      Application.off('exit', left);
      Application.android.off('saveActivityState', save);
    }
    disposeCurrent?.();
  };
}
