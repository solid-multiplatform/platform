/**
 * The image rules of the scene contract (`contracts.ts`, R1 to R11) that a
 * backend can show through events alone. They run where the harness names
 * image fixtures (`ConformanceHarness.images`): a backend that loads nothing
 * (the DOM test backend in jsdom, the Roku fake without a Poster load
 * status) has none. The capability check runs everywhere.
 */
import type {
  SceneFailedPayload,
  SceneImageCapabilities,
  SceneImageError,
  SceneLoadedPayload,
  SceneNode,
  SceneNodeProps,
  SceneRenderer,
} from '../contracts.js';
import type { ConformanceCase, ConformanceHarness } from './index.js';

/** How long a case waits for an image to load or fail, in ms. */
const PATIENCE = 3000;
/** How long a case goes on drawing after an event, to hear a second one. */
const LINGER = 300;

const IMAGE_FLAGS: (keyof SceneImageCapabilities)[] = [
  'placeholderSrc',
  'fallbackSrc',
  'placeholderHash',
  'fade',
  'decodeToSize',
  'cancel',
  'prefetch',
  'trim',
  'intrinsicSize',
];

function fail(message: string): never {
  throw new Error('scene conformance: ' + message);
}
function equal(actual: unknown, expected: unknown, what: string): void {
  if (actual !== expected)
    fail(`${what}: expected ${String(expected)}, got ${String(actual)}`);
}

/** What a node's image events said, in order. */
interface Heard {
  loaded: SceneLoadedPayload[];
  failed: SceneFailedPayload[];
}

export function imageConformance(h: ConformanceHarness): ConformanceCase[] {
  const cases: ConformanceCase[] = [];
  const add = (
    name: string,
    body: (renderer: SceneRenderer) => Promise<void> | void,
  ) =>
    cases.push({
      name,
      async run() {
        const renderer = h.create();
        try {
          await body(renderer);
        } finally {
          renderer.destroy();
        }
      },
    });

  add('capabilities.images, when given, declares every image flag', (r) => {
    const images = r.capabilities.images;
    if (images === undefined) return;
    for (const flag of IMAGE_FLAGS)
      if (typeof images[flag] !== 'boolean')
        fail(`capabilities.images.${flag} is not a boolean`);
    if (images.prefetch && typeof r.prefetchImage !== 'function')
      fail('capabilities.images.prefetch is true without prefetchImage()');
    if (
      images.trim &&
      (typeof r.trimMemory !== 'function' ||
        typeof r.setImageMemoryBudget !== 'function')
    )
      fail(
        'capabilities.images.trim is true without trimMemory() and setImageMemoryBudget()',
      );
  });

  const fixtures = h.images;
  if (fixtures === undefined) return cases;

  /** Frames until `done()` holds; fails when it never does. */
  const until = async (done: () => boolean, what: string) => {
    const started = Date.now();
    while (!done()) {
      if (Date.now() - started > PATIENCE)
        fail(`${what} did not happen in ${PATIENCE} ms`);
      await h.settle();
    }
  };
  /** Frames for LINGER ms: time for an event that should not come. */
  const linger = async () => {
    const started = Date.now();
    while (Date.now() - started < LINGER) await h.settle();
  };
  /**
   * A 100 x 100 node showing `src`, its listeners added before the src is
   * written.
   */
  const image = (
    r: SceneRenderer,
    src: string,
    props: Partial<SceneNodeProps> = {},
  ): { node: SceneNode; heard: Heard } => {
    const node = r.createNode({
      x: 0,
      y: 0,
      w: 100,
      h: 100,
      color: 0xffffffff,
      parent: r.root,
      ...props,
    });
    const heard: Heard = { loaded: [], failed: [] };
    node.on('loaded', (_target, payload: SceneLoadedPayload) => {
      heard.loaded.push(payload);
    });
    node.on('failed', (_target, payload: SceneFailedPayload) => {
      heard.failed.push(payload);
    });
    node.src = src;
    return { node, heard };
  };
  const loadedOnce = (heard: Heard, w: number, h: number, what: string) => {
    equal(heard.loaded.length, 1, `loaded events of ${what}`);
    equal(heard.failed.length, 0, `failed events of ${what}`);
    const payload = heard.loaded[0]!;
    equal(payload.type, 'texture', `loaded type of ${what}`);
    equal(payload.dimensions.w, w, `loaded dimensions.w of ${what}`);
    equal(payload.dimensions.h, h, `loaded dimensions.h of ${what}`);
  };
  const failedOnce = (heard: Heard, what: string): SceneImageError => {
    equal(heard.failed.length, 1, `failed events of ${what}`);
    equal(heard.loaded.length, 0, `loaded events of ${what}`);
    const payload = heard.failed[0]!;
    equal(payload.type, 'texture', `failed type of ${what}`);
    if (!(payload.error instanceof Error))
      fail(`the failed error of ${what} is not an Error`);
    return payload.error as SceneImageError;
  };

  // R4: once, with the source's pixels, whatever the node's size.
  add('an image reports loaded once with its source size', async (r) => {
    const { heard } = image(r, fixtures.wide);
    await until(() => heard.loaded.length > 0, 'loaded of a 64 x 32 image');
    await linger();
    loadedOnce(heard, 64, 32, 'a 64 x 32 image in a 100 x 100 node');
  });

  // R9: a node far smaller than the image (a box decode, where the backend
  // makes one) hears the source's pixels; the declared exception
  // (intrinsicSize false) hears a decoded size of the same aspect ratio.
  add(
    'an image drawn smaller than its source reports its source size',
    async (r) => {
      const { heard } = image(r, fixtures.wide, { w: 8, h: 4 });
      await until(() => heard.loaded.length > 0, 'loaded of a 64 x 32 image');
      await linger();
      if (r.capabilities.images?.intrinsicSize === false) {
        equal(heard.loaded.length, 1, 'loaded events of an 8 x 4 node');
        const { w, h } = heard.loaded[0]!.dimensions;
        if (Math.abs(w - 2 * h) > 1)
          fail(`loaded dimensions ${w} x ${h} lost the 2:1 aspect ratio`);
        return;
      }
      loadedOnce(heard, 64, 32, 'a 64 x 32 image in an 8 x 4 node');
    },
  );

  // R9: an autosize node takes the source size, even of an image another
  // node already draws small.
  add(
    'an autosize node takes the source size of an image a small node draws',
    async (r) => {
      const small = image(r, fixtures.wide, { w: 8, h: 4 });
      await until(() => small.heard.loaded.length > 0, 'the small node');
      const auto = image(r, fixtures.wide, {
        x: 200,
        w: 0,
        h: 0,
        autosize: true,
      });
      await until(() => auto.heard.loaded.length > 0, 'the autosize node');
      await linger();
      loadedOnce(auto.heard, 64, 32, 'an autosize node');
      equal(auto.node.w, 64, 'w of the autosize node');
      equal(auto.node.h, 32, 'h of the autosize node');
    },
  );

  // R4: any size, 1 px too.
  add('a 1 px image reports loaded', async (r) => {
    const { heard } = image(r, fixtures.pixel);
    await until(() => heard.loaded.length > 0, 'loaded of a 1 px image');
    await linger();
    loadedOnce(heard, 1, 1, 'a 1 px image');
  });

  // R5: once, when the backend has given up, with the reason and status.
  add('a missing image fails once, finally', async (r) => {
    const { heard } = image(r, fixtures.missing);
    await until(() => heard.failed.length > 0, 'failed of a missing image');
    await linger();
    const error = failedOnce(heard, 'a missing image');
    equal(error.reason, 'http', 'error.reason of a 404');
    equal(error.status, 404, 'error.status of a 404');
  });

  add('a corrupt image fails with reason decode', async (r) => {
    const { heard } = image(r, fixtures.corrupt);
    await until(() => heard.failed.length > 0, 'failed of a corrupt image');
    await linger();
    equal(
      failedOnce(heard, 'a corrupt image').reason,
      'decode',
      'error.reason',
    );
  });

  // R1, R4: a src replaced before it completed never reports.
  add('the last src wins', async (r) => {
    const { node, heard } = image(r, fixtures.wide);
    node.src = fixtures.pixel;
    await until(() => heard.loaded.length > 0, 'loaded of the last src');
    await linger();
    loadedOnce(heard, 1, 1, 'the second of two srcs written in one task');
  });

  // R1, R4: a new assignment reports again, from memory too.
  add('clearing src and setting it again reports loaded again', async (r) => {
    const { node, heard } = image(r, fixtures.wide);
    await until(() => heard.loaded.length > 0, 'the first loaded');
    node.src = null;
    await h.settle();
    node.src = fixtures.wide;
    await until(
      () => heard.loaded.length > 1,
      'loaded after src was set again',
    );
    await linger();
    equal(heard.loaded.length, 2, 'loaded events after two assignments');
    equal(heard.loaded[1]!.dimensions.w, 64, 'dimensions.w of the second');
    equal(heard.loaded[1]!.dimensions.h, 32, 'dimensions.h of the second');
  });

  // R2: alpha 0 loads nothing unless preload is set.
  add(
    'an image at alpha 0 loads only when shown, or with preload',
    async (r) => {
      const hidden = image(r, fixtures.wide, { alpha: 0 });
      const preloaded = image(r, fixtures.pixel, {
        alpha: 0,
        textureOptions: { preload: true },
      });
      await until(
        () => preloaded.heard.loaded.length > 0,
        'loaded of a preloading image at alpha 0',
      );
      await linger();
      equal(
        hidden.heard.loaded.length,
        0,
        'loaded events of an image at alpha 0',
      );
      hidden.node.alpha = 1;
      await until(
        () => hidden.heard.loaded.length > 0,
        'loaded of the image once shown',
      );
    },
  );

  // R2: far outside the viewport (and any band) loads nothing.
  add(
    'an image far outside the viewport loads only when it comes near',
    async (r) => {
      const far = image(r, fixtures.wide, { x: 100000 });
      const near = image(r, fixtures.pixel);
      await until(
        () => near.heard.loaded.length > 0,
        'loaded of an image in view',
      );
      await linger();
      equal(far.heard.loaded.length, 0, 'loaded events of an image far away');
      far.node.x = 0;
      await until(
        () => far.heard.loaded.length > 0,
        'loaded of the image once in view',
      );
    },
  );

  // R4, R6: the alt images report nothing, and the node's own src reports
  // once. Run whether or not the backend draws them (the flags say that).
  add('fallbackSrc and placeholderSrc emit no events', async (r) => {
    const { heard } = image(r, fixtures.missing, {
      placeholderSrc: fixtures.pixel,
      fallbackSrc: fixtures.wide,
    });
    await until(() => heard.failed.length > 0, 'failed of a missing image');
    // The fallback loads after the failure: wait for it where the backend
    // counts what is on its way.
    await until(
      () => (r.memoryInfo?.().pending ?? 0) === 0,
      'the fallback loading',
    );
    await linger();
    const error = failedOnce(heard, 'a missing image with a fallback');
    equal(error.reason, 'http', 'error.reason of a 404');
  });

  // R3: a placeholder is drawn while src loads, never instead of it.
  add('placeholderSrc does not delay src', async (r) => {
    const { heard } = image(r, fixtures.pixel, {
      placeholderSrc: fixtures.wide,
    });
    await until(() => heard.loaded.length > 0, 'loaded of src');
    await linger();
    loadedOnce(heard, 1, 1, 'an image with a placeholder');
  });

  return cases;
}
