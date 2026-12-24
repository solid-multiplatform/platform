// The render platform of the iOS and tvOS hosts. Type-checked against the
// iOS typings by `pnpm typecheck:apple`; compiled by the app's webpack build.
import { TvPlatform } from '@solid-multiplatform/platform/nativescript';
import {
  setDefaultPlatform,
  type FetchResponseType,
} from '@solid-multiplatform/renderer/platform';
import type { RendererMainSettings } from '@solid-multiplatform/renderer';

/** What {@link bindAppleCanvas} takes besides the scene's view. */
export interface AppleCanvasOptions {
  /**
   * A new canvas that no view shows: the canvas plugin's
   * `Canvas.createCustomView()`. The host passes it in, so this module needs
   * no import of the plugin.
   */
  createCanvas(): unknown;
}

let surface: HTMLCanvasElement | undefined;
let privateCanvas: (() => HTMLCanvasElement) | undefined;

// One display link drives every renderer's frames, as one vsync drives a
// page's: requests made before a vsync run together at it. It is paused
// whenever nothing is requested, so an idle scene costs no wakeup.

interface FrameTarget {
  onFrame?: (link: CADisplayLink) => void;
}

/** The Objective-C class of the link's target, defined on first use. */
let FrameTargetClass: (new () => FrameTarget) | undefined;
let link: CADisplayLink | undefined;
let target: FrameTarget | undefined;
/** The link is unpaused: a JS copy, so a request costs no native call. */
let running = false;
/** performance.now() minus CACurrentMediaTime() in ms, read once per link. */
let offset = 0;
let lastHandle = 0;
/** Callbacks for the next vsync. Two maps swap, so a frame allocates none. */
let pending = new Map<number, (time: number) => void>();
let spare = new Map<number, (time: number) => void>();
/** The vsync's callbacks while they run; a cancel removes from it too. */
let due: Map<number, (time: number) => void> | undefined;
let frameTime = 0;

function runCallback(callback: (time: number) => void): void {
  try {
    callback(frameTime);
  } catch (error) {
    // The other callbacks of the frame still run; the link still pauses.
    console.error('ApplePlatform: animation frame callback failed', error);
  }
}

function onFrame(sender: CADisplayLink): void {
  // The vsync's own time on the performance.now() clock, so the renderer
  // keeps one clock for frames and for now().
  frameTime = sender.timestamp * 1000 + offset;
  const batch = pending;
  pending = spare;
  due = batch;
  batch.forEach(runCallback);
  batch.clear();
  due = undefined;
  spare = batch;
  if (pending.size === 0) pause();
}

function makeLink(): CADisplayLink {
  FrameTargetClass ??= NSObject.extend<
    FrameTarget & { frame(sender: CADisplayLink): void }
  >(
    {
      frame(sender) {
        this.onFrame?.(sender);
      },
    },
    {
      name: 'SolidAppleFrameTarget',
      exposedMethods: {
        frame: { returns: interop.types.void, params: [CADisplayLink] },
      },
    },
  );
  const created = new FrameTargetClass();
  created.onFrame = onFrame;
  const made = CADisplayLink.displayLinkWithTargetSelector(created, 'frame');
  made.paused = true;
  // ProMotion (iOS 15 and later): without a range a third-party link stays
  // at 60 Hz. Apple's range for full-rate animation. A TV has no ProMotion:
  // its maximum is the mode's rate and the default already follows it.
  const max = UIScreen.mainScreen.maximumFramesPerSecond;
  if (max > 60 && made.respondsToSelector('setPreferredFrameRateRange:'))
    made.preferredFrameRateRange = CAFrameRateRangeMake(80, max, max);
  // The common modes include UIKit's tracking mode, so frames keep coming
  // while a native scroll view or control tracks a touch.
  made.addToRunLoopForMode(NSRunLoop.mainRunLoop, NSRunLoopCommonModes);
  offset = performance.now() - CACurrentMediaTime() * 1000;
  target = created;
  link = made;
  return made;
}

function resume(): void {
  if (running) return;
  running = true;
  (link ?? makeLink()).paused = false;
}

function pause(): void {
  if (!running) return;
  running = false;
  link!.paused = true;
}

/** Invalidates the link, dropping what was requested: the host is going. */
function releaseLink(): void {
  pending.clear();
  running = false;
  if (link === undefined) return;
  link.invalidate();
  link = undefined;
  target!.onFrame = undefined;
  target = undefined;
}

/**
 * Platform for the NativeScript runtime on iOS and tvOS.
 *
 * @remarks
 * What {@link TvPlatform} leaves to the runtime or gets wrong here:
 *
 * - Frames come from the platform's own display link, paused whenever no
 *   frame is requested, at the display's full rate on ProMotion, stamped on
 *   the `performance.now()` clock.
 * - {@link ApplePlatform.createCanvas} gives a private canvas (SVG
 *   rasterizing, probes), never the scene's view, which the renderer would
 *   otherwise resize and then zero.
 * - A bundled file is fetched without the query or fragment that tells
 *   renderer cache entries apart.
 */
export class ApplePlatform extends TvPlatform {
  /** The host's settings, and the scene's view when the app names none. */
  override resolveSettings(
    settings: Partial<RendererMainSettings>,
  ): Partial<RendererMainSettings> {
    const resolved = super.resolveSettings(settings);
    if (resolved.canvas === undefined && surface !== undefined)
      resolved.canvas = surface;
    return resolved;
  }

  /** A new canvas no view shows. */
  override createCanvas(): HTMLCanvasElement {
    if (privateCanvas === undefined) {
      throw new Error(
        'ApplePlatform: no private canvas to draw into. Call bindAppleCanvas(view, { createCanvas }) first.',
      );
    }
    return privateCanvas();
  }

  override fetch(url: string, type: FetchResponseType): Promise<unknown> {
    // A query string or fragment tells renderer cache entries apart; the
    // file in the app bundle has neither.
    return super.fetch(
      url.startsWith('file:') ? url.split(/[?#]/)[0]! : url,
      type,
    );
  }

  override requestAnimationFrame(callback: (time: number) => void): number {
    const handle = ++lastHandle;
    pending.set(handle, callback);
    resume();
    return handle;
  }

  override cancelAnimationFrame(handle: number): void {
    pending.delete(handle);
    due?.delete(handle);
    // In a frame, its end decides.
    if (due === undefined && pending.size === 0) pause();
  }

  /**
   * The display's frame period at its maximum rate: 8.33 ms on ProMotion,
   * 16.67 ms at 60 Hz. No change is reported: the rate is fixed on iPhone
   * and iPad, and a tvOS display-mode switch for video (match frame rate)
   * is not followed. It only sets the step of the first frame after a wake.
   */
  override framePeriod(): number {
    const rate = UIScreen.mainScreen.maximumFramesPerSecond;
    return rate > 0 ? 1000 / rate : 0;
  }
}

/**
 * Makes {@link ApplePlatform} the platform of a renderer whose settings name
 * none, drawing into `canvas`. Call it after `bindCanvas`, before the app
 * creates its renderer. Returns the unbind, which releases the display link.
 */
export function bindAppleCanvas(
  canvas: unknown,
  options: AppleCanvasOptions,
): () => void {
  surface = canvas as HTMLCanvasElement;
  privateCanvas = options.createCanvas as () => HTMLCanvasElement;
  setDefaultPlatform(ApplePlatform);
  return () => {
    releaseLink();
    if (surface === canvas) {
      surface = undefined;
      privateCanvas = undefined;
    }
  };
}
