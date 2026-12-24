// The idle probe, launched with SOLID_IDLE_PROBE set by tests/cli/apple-smoke.sh.
// A static scene: text and one bundled image. Once the font and the image
// are on screen it writes Documents/idle-probe.json with what the renderer
// draws at, and from then on nothing should run: the script measures the
// app's CPU time and samples its main thread while the scene stays idle.
//
// The image is asked for with a cache query (`?v=2`), so it loads only when
// the platform's fetch strips it from the bundled file's URL.
import { onCleanup, onMount } from 'solid-js';
import { getRenderer, loadFonts } from '@solid-multiplatform/platform';
import { startApp } from '@solid-multiplatform/platform/host';
import { nativeHost } from '@solid-multiplatform/platform/nativescript/host';
import { viewport } from '@solid-multiplatform/platform/viewport';

const NSDocumentDirectory = 9;
const NSUserDomainMask = 1;

/** The part of the native host the probe reads: the scene's Canvas view. */
export type IdleProbeHost = {
  target: string;
  canvas: {
    width: number;
    height: number;
    drawingBufferWidth: number;
    drawingBufferHeight: number;
    ios: UIView;
  };
};

/** What the probe reads of the renderer it measures. */
type MeasuredRenderer = {
  settings: { devicePhysicalPixelRatio: number };
  platform: { framePeriod(): number };
};

export function idleProbe(fontRoot: unknown, host: IdleProbeHost): () => void {
  const file =
    NSSearchPathForDirectoriesInDomains(
      NSDocumentDirectory,
      NSUserDomainMask,
      true,
    ).firstObject + '/idle-probe.json';
  const write = (report: object) =>
    NSString.stringWithString(
      JSON.stringify(report),
    ).writeToFileAtomicallyEncodingError(file, true, NSUTF8StringEncoding);
  const lato = {
    type: 'msdf' as const,
    fontFamily: 'Lato',
    atlasUrl: String(fontRoot) + '/Lato-Regular.msdf.png',
    atlasDataUrl: String(fontRoot) + '/Lato-Regular.msdf.json',
  };

  // What the renderer draws at, for apple-hosts-18: the polyfill's
  // devicePixelRatio is the screen's scale, and the renderer's default.
  const measure = () => {
    const screen = UIScreen.mainScreen;
    const renderer = getRenderer() as unknown as MeasuredRenderer;
    const canvas = host.canvas;
    return {
      done: true,
      target: host.target,
      devicePixelRatio: window.devicePixelRatio,
      screen: {
        scale: screen.scale,
        nativeScale: screen.nativeScale,
        maximumFramesPerSecond: screen.maximumFramesPerSecond,
        nativeBounds: {
          width: screen.nativeBounds.size.width,
          height: screen.nativeBounds.size.height,
        },
      },
      renderer: {
        devicePhysicalPixelRatio: renderer.settings.devicePhysicalPixelRatio,
        // 0 on the bare TvPlatform: the Apple platform is in use.
        framePeriod: renderer.platform.framePeriod(),
      },
      canvas: { width: canvas.width, height: canvas.height },
      drawingBuffer: {
        width: canvas.drawingBufferWidth,
        height: canvas.drawingBufferHeight,
      },
      contentScaleFactor: canvas.ios.contentScaleFactor,
      viewportScale: viewport().scale,
    };
  };

  function Probe() {
    // Settled by the image's own events: the probe arms no timer.
    let loaded!: () => void;
    let failed!: () => void;
    const image = new Promise<void>((resolve, reject) => {
      loaded = resolve;
      failed = () => reject(new Error('The bundled image did not load'));
    });
    // A failure before the fonts are in is reported once they are.
    image.catch(() => {});
    let live = true;
    onCleanup(() => {
      live = false;
    });
    onMount(async () => {
      try {
        await loadFonts([lato]);
        await image;
        // The frame that draws the uploaded image, then one more.
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
        if (!live) return;
        write(measure());
      } catch (error) {
        write({ done: true, error: String(error) });
      }
    });
    return (
      <view
        width={viewport().width}
        height={viewport().height}
        color={0x101820ff}
      >
        <text x={40} y={40} fontFamily="Lato" fontSize={32} color={0xffffffff}>
          Idle
        </text>
        <view
          x={40}
          y={100}
          width={185}
          height={278}
          src="file:///app/idle-poster.png?v=2"
          onEvent={{ loaded: () => loaded(), failed: () => failed() }}
        />
      </view>
    );
  }

  const stop = startApp(
    nativeHost({ form: host.target === 'ios' ? 'ios' : 'tvOS', host }),
    () => <Probe />,
    { fonts: [lato] },
  );
  return () => stop?.();
}
