import { tvBackingScale } from './scale.mjs';
import { Application, File, knownFolders, Http } from '@nativescript/core';
import type { Canvas } from '@nativescript/canvas';
import { TvPlatform } from '@solid-multiplatform/platform/nativescript';
import { setDefaultPlatform } from '@solid-multiplatform/renderer/platform';
import type { RendererMainSettings } from '@solid-multiplatform/renderer';
import { createNativeContext } from './gl-context.mjs';
import { httpArrayBuffer } from './http-buffer.android';
import { bindFrameRateVote } from './refresh-rate.mjs';
import {
  createPresentation,
  offscreenCanvas,
  presentationSettings,
} from './presentation.mjs';
import {
  currentDisplayRefreshRate,
  display,
} from '../nativescript/providers/android/display.ts';
import { ensureHttpCache } from '../nativescript/providers/android/http-cache.ts';
import type { AndroidApp } from '../nativescript/providers/android/runtime.ts';

let surface: Canvas;
let tvSurface = false;
let webgl2 = true;
const glOptions = { threaded: true, desynchronized: false };
/** The bound scene context's presentation (see presentation.mjs). */
let presentation: ReturnType<typeof createPresentation> | undefined;

/**
 * Runs the latest `tick` on the main thread's next vsync, through one
 * reused frame callback: the runtime's `__postFrameCallback` posts it to
 * the thread's native choreographer, the one the plugin's chain is on, so a
 * tick posted while that choreographer runs a vsync's callbacks (where the
 * loop's frames run) comes on the next vsync, after the chain's callback
 * posted before it. The Java `Choreographer` is a separate queue that may
 * still run that vsync after the native one: it is the fallback for a
 * runtime without the function, as in core's FPSCallback.
 */
function vsyncPoster(): (tick: () => void) => void {
  let run = () => {};
  const native = (
    globalThis as { __postFrameCallback?: (callback: () => void) => void }
  ).__postFrameCallback;
  if (typeof native === 'function') {
    const callback = () => run();
    return (tick) => {
      run = tick;
      native(callback);
    };
  }
  let callback: android.view.Choreographer.FrameCallback | undefined;
  return (tick) => {
    run = tick;
    callback ??= new android.view.Choreographer.FrameCallback({
      doFrame: () => run(),
    });
    android.view.Choreographer.getInstance().postFrameCallback(callback);
  };
}

/** NativeScript's application object, as the Android providers read it. */
const androidApp = (): AndroidApp | undefined =>
  Application.android as unknown as AndroidApp | undefined;

/** The default display's current refresh rate, or 0 when there is none yet. */
const refreshRate = (): number => {
  const app = androidApp();
  if (app === undefined) return 0;
  try {
    return currentDisplayRefreshRate(app);
  } catch {
    return 0;
  }
};

/** The root uses the native view; probes and SVG rasterization get private canvases. */
export class AndroidPlatform extends TvPlatform {
  /**
   * The loop's next frame, through the global `requestAnimationFrame` (the
   * canvas plugin's hold-back wrapper over NativeScript's); a request also
   * starts the plugin's presentation if the scene was idle.
   */
  override requestAnimationFrame(callback: (time: number) => void): number {
    presentation?.frameRequested();
    return super.requestAnimationFrame(callback);
  }

  /** The renderer went idle or paused: presentation stops once its last frame is swapped. */
  override present(): void {
    presentation?.idle();
  }

  /**
   * The panel's frame period (1000 / refresh rate): the uncapped loop's
   * nominal step after a wake, so a 120 Hz panel steps 8.33 ms there, not
   * the web's 16.67. 0 while there is no activity to ask.
   */
  override framePeriod(): number {
    const rate = refreshRate();
    return rate > 0 ? 1000 / rate : 0;
  }

  /** The display service's mode-change listener, for the nominal period. */
  override onFramePeriodChange(listener: (period: number) => void): () => void {
    const app = androidApp();
    if (app === undefined) return () => {};
    try {
      return (
        display(app).subscribe?.((info) => {
          if (info.refreshRate > 0) listener(1000 / info.refreshRate);
        }) ?? (() => {})
      );
    } catch {
      return () => {};
    }
  }
  override async fetch(url: string, type: any): Promise<unknown> {
    // Query strings distinguish renderer cache entries, not files in the APK.
    if (!/^https?:/.test(url))
      return super.fetch(
        url.startsWith('file:') ? url.split(/[?#]/)[0]! : url,
        type,
      );
    ensureHttpCache(Application.android.context);
    const response = await Http.request({ url, method: 'GET', timeout: 20000 });
    if (response.statusCode < 200 || response.statusCode >= 300)
      throw new Error(
        `Image/data request failed (HTTP ${response.statusCode})`,
      );
    if (!response.content) throw new Error('Image/data response has no body');
    if (type === 'json') return response.content.toJSON();
    const bytes = httpArrayBuffer(response.content);
    if (type === 'arraybuffer') return bytes;
    return new Blob([bytes], {
      type: String(
        response.headers['Content-Type'] ||
          response.headers['content-type'] ||
          'application/octet-stream',
      ),
    });
  }
  override resolveSettings(
    settings: Partial<RendererMainSettings>,
  ): Partial<RendererMainSettings> {
    return {
      ...super.resolveSettings(settings),
      ...(tvSurface && settings.devicePhysicalPixelRatio === undefined
        ? {
            devicePhysicalPixelRatio: tvBackingScale(
              surface.android?.getWidth(),
              surface.android?.getHeight(),
              settings.appWidth,
              settings.appHeight,
              settings.deviceLogicalPixelRatio,
            ),
          }
        : {}),
      canvas: surface as any,
      forceWebGL2: webgl2,
      // present() and a loop error tell the presentation that drawing stopped.
      ...presentationSettings(settings, () => presentation?.idle()),
    };
  }

  /** A private canvas, never shown: its context presents nothing. */
  override createCanvas(): HTMLCanvasElement {
    return offscreenCanvas(document.createElement('canvas'));
  }

  override createImage(): HTMLImageElement {
    const image = super.createImage();
    const descriptor = Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(image),
      'src',
    )!;
    let objectURL: string | undefined;
    Object.defineProperty(image, 'src', {
      configurable: true,
      get() {
        return descriptor.get!.call(image);
      },
      set(value: string) {
        if (objectURL) URL.revokeObjectURL(objectURL);
        if (value.startsWith('file:')) value = value.split(/[?#]/)[0]!;
        const local = value.startsWith('file:///app/')
          ? knownFolders.currentApp().path + value.slice('file:///app'.length)
          : value.startsWith('file://')
            ? value.slice(7)
            : value;
        if (local.startsWith('/') && /\.svg$/i.test(local)) {
          let xml = File.fromPath(local).readTextSync();
          // The native decoder rasterizes at intrinsic size, before the renderer scales it.
          if (!/<svg[^>]*\bwidth=/.test(xml))
            xml = xml.replace(/<svg\b/, '<svg width="512" height="512"');
          objectURL = URL.createObjectURL(
            new Blob([xml], { type: 'image/svg+xml' }),
          );
          descriptor.set!.call(image, objectURL);
        } else {
          descriptor.set!.call(image, local);
        }
      },
    });
    image.addEventListener('load', () => {
      if (objectURL) URL.revokeObjectURL(objectURL);
      objectURL = undefined;
    });
    image.addEventListener('error', () => {
      if (objectURL) URL.revokeObjectURL(objectURL);
      objectURL = undefined;
    });
    return image;
  }
}

/**
 * Calls `exit` when the activity leaves picture-in-picture for its full
 * window, with `visible()`, which says whether the activity is still at
 * least started. Closing the small window stops the activity first and
 * leaves the mode after: that is no return. Returns the unsubscribe; a
 * no-op where the activity has no such listener (below AndroidX Activity
 * 1.5, or no activity).
 */
function onPictureInPictureExit(
  exit: (visible: () => boolean) => void,
): () => void {
  const app = Application.android as any;
  const activity = app?.foregroundActivity ?? app?.startActivity;
  if (typeof activity?.addOnPictureInPictureModeChangedListener !== 'function')
    return () => {};
  const androidx = (globalThis as any).androidx;
  const visible = (): boolean =>
    activity
      .getLifecycle()
      .getCurrentState()
      .isAtLeast(androidx.lifecycle.Lifecycle.State.STARTED);
  const consumer = new androidx.core.util.Consumer({
    accept(info: { isInPictureInPictureMode(): boolean }) {
      if (!info.isInPictureInPictureMode() && visible()) exit(visible);
    },
  });
  activity.addOnPictureInPictureModeChangedListener(consumer);
  return () => activity.removeOnPictureInPictureModeChangedListener(consumer);
}

/**
 * Binds the scene canvas: its GL context, the presentation of its frames,
 * the frame-rate vote, and the platform the renderer is made with.
 * `renderer` returns the app's renderer once it exists.
 */
export function bindAndroidCanvas(
  canvas: Canvas,
  isTV = false,
  renderer: () => { resume(): void } | undefined = () => undefined,
) {
  tvSurface = isTV;
  surface = canvas;
  // A canvas keeps its first context: this is the one the renderer gets.
  const selected = createNativeContext(canvas, glOptions);
  webgl2 = selected.webgl2;
  const context: { continuousRenderMode: boolean } = selected.gl.native;
  // The scene surface asks for the display's highest rate only while it
  // draws (refresh-rate.mjs).
  const frameRate = bindFrameRateVote(canvas);
  const own = createPresentation({
    setContinuous: (on: boolean) => {
      context.continuousRenderMode = on;
    },
    vote: frameRate.vote,
    postVsync: vsyncPoster(),
  });
  presentation = own;
  // The renderer's pause has no platform hook: stop with the app instead.
  const suspend = () => own.suspend();
  const resume = () => own.resume();
  Application.on('suspend', suspend);
  Application.on('resume', resume);
  // Leaving picture-in-picture gives the window back at full size about
  // half a second before the activity resumes (API 36 phone emulator), and
  // the scene has been paused since the activity paused on the way in. It
  // draws again now, as the lifecycle's resume does (a frame after the
  // window settles), so the scene comes back with the window; the
  // activity's resume then finds it running.
  const stopPip = onPictureInPictureExit((visible) => {
    const raf = globalThis.requestAnimationFrame;
    raf(() =>
      raf(() => {
        if (!visible()) return;
        own.resume();
        renderer()?.resume();
      }),
    );
  });
  setDefaultPlatform(AndroidPlatform);
  return () => {
    stopPip();
    Application.off('suspend', suspend);
    Application.off('resume', resume);
    own.dispose();
    frameRate.dispose();
    if (presentation === own) presentation = undefined;
  };
}
