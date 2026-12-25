// Image fixtures for the browser tests, served by the test server, and a
// web platform whose image requests a test holds and releases.
import { WebPlatform } from '@solid-multiplatform/renderer/platform';
import type { RendererMainSettings } from '@solid-multiplatform/renderer';

const fixture = (name: string) =>
  new URL(`./fixtures/images/${name}`, import.meta.url).href;

/** The conformance image fixtures (`ConformanceHarness.images`). */
export const imageFixtures = {
  /** 64 x 32, solid red. */
  wide: fixture('wide.png'),
  /** 1 x 1, blue. */
  pixel: fixture('pixel.png'),
  /** A .png the server answers with 404 (no file). */
  missing: fixture('missing.png'),
  /** A .png of random bytes: no image. */
  corrupt: fixture('corrupt.png'),
};

/** 64 x 32: the left half red, the right half blue (crop tests). */
export const halvesFixture = fixture('halves.png');

/** 32 x 32, solid green (a placeholder fitted by its own size). */
export const squareFixture = fixture('square.png');

/**
 * 256 x 384 (98304 pixels), solid orange: a poster. `poster(i)` is the
 * same file under a URL of its own, so each is a texture of its own.
 */
export const posterFixture = (i: number) => `${fixture('poster.png')}?i=${i}`;

/** A gate: closed until opened, then open for good. */
class Gate {
  open = false;
  private waiters: (() => void)[] = [];
  wait(): Promise<void> {
    if (this.open) return Promise.resolve();
    return new Promise((resolve) => this.waiters.push(resolve));
  }
  release(): void {
    this.open = true;
    const waiters = this.waiters;
    this.waiters = [];
    for (const resolve of waiters) resolve();
  }
}

/**
 * The web platform with every image decoded on the main thread (no worker:
 * the worker's own requests could not be held), each request counted, and
 * a request for a URL the test holds waiting until it is released.
 * `createImageBitmap` can be held too, once `holdDecodes()` is called (the
 * startup probes decode before that).
 *
 *   const renderer = new RendererMain({ platform: GatedPlatform, ... });
 *   const platform = renderer.platform as GatedPlatform;
 *   platform.hold(url); ... platform.release(url);
 */
export class GatedPlatform extends WebPlatform {
  /** Requests per URL, held or not. */
  readonly fetches = new Map<string, number>();
  private readonly gates = new Map<string, Gate>();
  private decodeGate: Gate | null = null;
  /** createImageBitmap calls since holdDecodes(). */
  decodes = 0;

  override resolveSettings(
    settings: Partial<RendererMainSettings>,
  ): Partial<RendererMainSettings> {
    return { ...settings, numImageWorkers: 0 };
  }

  /** Requests for `url` wait until `release(url)`. */
  hold(url: string): void {
    if (!this.gates.has(url)) this.gates.set(url, new Gate());
  }

  /** Held requests for `url` go on, and later ones are not held. */
  release(url: string): void {
    this.gates.get(url)?.release();
  }

  /** Requests made for `url`. */
  fetched(url: string): number {
    return this.fetches.get(url) ?? 0;
  }

  /** Decodes from now on wait until `releaseDecodes()`. */
  holdDecodes(): void {
    this.decodes = 0;
    this.decodeGate = new Gate();
  }

  releaseDecodes(): void {
    this.decodeGate?.release();
  }

  override fetch(...args: Parameters<WebPlatform['fetch']>): Promise<unknown> {
    const url = args[0];
    this.fetches.set(url, this.fetched(url) + 1);
    const gate = this.gates.get(url);
    if (gate === undefined) return super.fetch(...args);
    return gate.wait().then(() => super.fetch(...args));
  }

  override createImageBitmap(
    ...args: Parameters<WebPlatform['createImageBitmap']>
  ): Promise<ImageBitmap> {
    const gate = this.decodeGate;
    if (gate === null) return super.createImageBitmap(...args);
    this.decodes++;
    return gate.wait().then(() => super.createImageBitmap(...args));
  }
}
