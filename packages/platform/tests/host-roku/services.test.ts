// The Roku host's mediaCapabilities, request, connectivity, memory and
// lifecycle services (hosts/roku/services.ts). Capabilities come from one
// WorkerTask query per session, shared with the video adapter's features();
// the request service is boundedFetch (src/sdk/network.ts) over the
// firmware's fetch, which takes neither a signal nor a deadline. The common
// request rules are in tests/request-conformance.test.ts; these are the
// firmware's inputs. Connectivity asks the WorkerTask once for the internet
// status and the link (services-matrix-v03); the bridge itself, which leaves
// no timer once answered, is tests/host-roku/worker-task.test.ts's.
import * as v from 'vitest';
import { vi } from 'vitest';
import { createKeySource } from '../../hosts/roku/keys.js';
import {
  createRokuMediaQuery,
  memoryPressure,
  rokuServices,
  type RokuMediaQuery,
} from '../../hosts/roku/services.js';
import type { RokuMediaAnswers } from '../../hosts/roku/media-capabilities.js';
import type { MemoryPort, MemoryPressure } from '../../src/sdk/device.js';
import type {
  ConnectivityPort,
  LifecyclePort,
} from '../../src/sdk/services.js';

const { postRokuTask } = vi.hoisted(() => ({ postRokuTask: vi.fn() }));

vi.mock('../../hosts/roku/worker-task.js', () => ({ postRokuTask }));
vi.mock('@roku-sdk/rsg-ts/runtime', () => ({
  getAppInfo: () => ({ getManifestValue: () => '' }),
  getDeviceInfo: () => undefined,
  getRegistry: () => Promise.reject(new Error('no registry in this test')),
}));

type Capabilities = { drm: string[]; codecs: string[]; hdr: boolean };
type Fetch = (input: string, init?: object) => Promise<Response>;

function services(media?: RokuMediaQuery) {
  return rokuServices('app', createKeySource(), media) as unknown as {
    mediaCapabilities(): { get(): Promise<Capabilities> };
    request(): { fetch: Fetch };
  };
}

/** The WorkerTask's answer, settled by the test. */
function pendingTask() {
  let answer!: (value: RokuMediaAnswers | null) => void;
  let fail!: (error: Error) => void;
  const result = new Promise<RokuMediaAnswers | null>((resolve, reject) => {
    answer = resolve;
    fail = reject;
  });
  postRokuTask.mockReturnValueOnce({ result, cancel: () => {} });
  return { answer, fail };
}

const TV: RokuMediaAnswers = {
  hevc: true,
  aac: true,
  ac3: true,
  eac3: true,
  playready: true,
  widevine: true,
  hdr10: true,
  dolbyvision: false,
  hlg: true,
};

v.afterEach(() => {
  postRokuTask.mockReset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

v.describe('Roku mediaCapabilities', () => {
  v.it('asks the device once for every get() and features()', async () => {
    const task = pendingTask();
    const media = createRokuMediaQuery();
    const port = services(media).mediaCapabilities();
    v.expect(postRokuTask).not.toHaveBeenCalled();
    const first = port.get();
    const second = port.get();
    v.expect(media.videoFeatures()).toBeUndefined();
    v.expect(postRokuTask).toHaveBeenCalledTimes(1);
    v.expect(postRokuTask).toHaveBeenCalledWith(
      { op: 'media-capabilities' },
      { timeoutMs: 2500 },
    );
    task.answer(TV);
    const caps = await first;
    v.expect(await second).toEqual(caps);
    v.expect(caps.drm).toEqual([
      'com.microsoft.playready',
      'com.widevine.alpha',
    ]);
    v.expect(caps.codecs).toContain('video/mp4; codecs="hvc1.1.6.L93.B0"');
    v.expect(caps.hdr).toBe(true);
    v.expect(await port.get()).toEqual(caps);
    v.expect(postRokuTask).toHaveBeenCalledTimes(1);
  });

  v.it('falls back to the baseline when the query fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const task = pendingTask();
    const media = createRokuMediaQuery();
    const port = services(media).mediaCapabilities();
    const asked = port.get();
    task.fail(new Error('WorkerTask timed out after 2500ms'));
    const caps = await asked;
    v.expect(caps.drm).not.toContain('com.apple.fps');
    v.expect(caps.drm).toEqual([
      'com.microsoft.playready',
      'com.widevine.alpha',
    ]);
    v.expect(caps.codecs.some((codec) => codec.includes('hvc1'))).toBe(false);
    v.expect(caps.hdr).toBe(false);
    v.expect(error).toHaveBeenCalledWith(
      v.expect.stringContaining('ROKU_MEDIA_CAPABILITIES'),
    );
    // Not asked again this session.
    await port.get();
    v.expect(media.videoFeatures()).toMatchObject({
      hevc: false,
      fairplay: false,
    });
    v.expect(postRokuTask).toHaveBeenCalledTimes(1);
  });

  v.it('takes an empty answer as the baseline', async () => {
    pendingTask().answer(null);
    const caps = await services().mediaCapabilities().get();
    v.expect(caps.drm).toEqual([
      'com.microsoft.playready',
      'com.widevine.alpha',
    ]);
    v.expect(caps.hdr).toBe(false);
  });
});

v.describe('the video adapter features()', () => {
  v.it(
    'asks on the first call and states true and false once known',
    async () => {
      const task = pendingTask();
      const media = createRokuMediaQuery();
      v.expect(media.videoFeatures()).toBeUndefined();
      v.expect(postRokuTask).toHaveBeenCalledTimes(1);
      v.expect(media.videoFeatures()).toBeUndefined();
      task.answer({ hevc: false, widevine: true, playready: false });
      await media.answers();
      v.expect(media.videoFeatures()).toEqual({
        hevc: false,
        hdr10: false,
        dolby_vision: false,
        widevine: true,
        playready: false,
        fairplay: false,
        dash: true,
      });
      v.expect(postRokuTask).toHaveBeenCalledTimes(1);
    },
  );
});

v.describe('Roku request', () => {
  /**
   * The firmware's fetch: answers when the test says, with a firmware
   * Response holding the given text; takes a Request made without `new`.
   */
  function firmware() {
    const requests: unknown[] = [];
    let answer!: (value: unknown) => void;
    let fail!: (error: unknown) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn((request: unknown) => {
        requests.push(request);
        return new Promise((resolve, reject) => {
          answer = resolve;
          fail = reject;
        });
      }),
    );
    vi.stubGlobal('Request', (url: string, init: object) => ({ url, init }));
    return {
      requests,
      answer: (text: string) =>
        answer({
          status: 200,
          ok: true,
          headers: { keys: () => [], get: () => undefined },
          text: () => Promise.resolve(text),
        }),
      fail: (error: unknown) => fail(error),
    };
  }
  const outcome = (promise: Promise<Response>) =>
    promise.then(
      async (response) => ({ value: await response.text() }),
      (error: { name?: string }) => ({ error: error.name ?? error }),
    );

  v.it('passes a bare URL through', async () => {
    const device = firmware();
    const answered = services().request().fetch('https://x.test/a');
    device.answer('response');
    v.expect(await (await answered).text()).toBe('response');
    v.expect(device.requests).toEqual(['https://x.test/a']);
  });

  v.it('takes a null init as none', async () => {
    const device = firmware();
    const answered = services()
      .request()
      .fetch('https://x.test/a', null as unknown as undefined);
    device.answer('response');
    v.expect(await (await answered).text()).toBe('response');
    v.expect(device.requests).toEqual(['https://x.test/a']);
  });

  v.it('rejects at once when the signal is already aborted', async () => {
    const device = firmware();
    const controller = new AbortController();
    controller.abort();
    const result = await outcome(
      services()
        .request()
        .fetch('https://x.test/a', { signal: controller.signal }),
    );
    v.expect(result).toEqual({ error: 'AbortError' });
    v.expect(device.requests).toEqual([]);
  });

  v.it('rejects on abort and drops the late answer', async () => {
    const device = firmware();
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    const settled = outcome(
      services()
        .request()
        .fetch('https://x.test/a', { signal: controller.signal }),
    );
    controller.abort();
    v.expect(await settled).toEqual({ error: 'AbortError' });
    v.expect(remove).toHaveBeenCalledWith('abort', v.expect.any(Function));
    // The firmware answers later; nothing takes it.
    device.answer('late');
    await Promise.resolve();
    v.expect(await settled).toEqual({ error: 'AbortError' });
  });

  v.it('rejects with the reason the caller aborted with', async () => {
    firmware();
    const controller = new AbortController();
    const reason = new Error('Request deadline exceeded');
    const settled = services()
      .request()
      .fetch('https://x.test/a', { signal: controller.signal })
      .catch((error: unknown) => error);
    controller.abort(reason);
    v.expect(await settled).toBe(reason);
  });

  v.it('times out after timeoutMs and leaves no timer', async () => {
    vi.useFakeTimers();
    const device = firmware();
    let result: unknown;
    void outcome(
      services().request().fetch('https://x.test/a', { timeoutMs: 500 }),
    ).then((value) => (result = value));
    v.expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(499);
    v.expect(result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    v.expect(result).toEqual({ error: 'TimeoutError' });
    v.expect(vi.getTimerCount()).toBe(0);
    // The firmware answers later; nothing takes it.
    device.answer('late');
    await vi.advanceTimersByTimeAsync(0);
    v.expect(result).toEqual({ error: 'TimeoutError' });
  });

  v.it(
    'clears the deadline and the listener when the answer comes',
    async () => {
      vi.useFakeTimers();
      const device = firmware();
      const controller = new AbortController();
      const remove = vi.spyOn(controller.signal, 'removeEventListener');
      const answered = services().request().fetch('https://x.test/a', {
        signal: controller.signal,
        timeoutMs: 500,
      });
      device.answer('response');
      const response = await answered;
      v.expect(await response.text()).toBe('response');
      v.expect(vi.getTimerCount()).toBe(0);
      v.expect(remove).toHaveBeenCalledWith('abort', v.expect.any(Function));
      // An abort after the answer changes nothing.
      controller.abort();
      v.expect(await answered).toBe(response);
    },
  );

  v.it('clears the deadline when the signal aborts first', async () => {
    vi.useFakeTimers();
    firmware();
    const controller = new AbortController();
    const settled = outcome(
      services().request().fetch('https://x.test/a', {
        signal: controller.signal,
        timeoutMs: 500,
      }),
    );
    v.expect(vi.getTimerCount()).toBe(1);
    controller.abort();
    v.expect(await settled).toEqual({ error: 'AbortError' });
    v.expect(vi.getTimerCount()).toBe(0);
  });

  v.it('takes a deadline that is not finite as none', async () => {
    vi.useFakeTimers();
    const device = firmware();
    const answered = outcome(
      services().request().fetch('https://x.test/a', { timeoutMs: Infinity }),
    );
    v.expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10);
    device.answer('response');
    v.expect(await answered).toEqual({ value: 'response' });
  });

  v.it('sends a URL object as its address', async () => {
    const device = firmware();
    const answered = services()
      .request()
      .fetch(new URL('https://x.test/a?b=1') as unknown as string, {
        method: 'POST',
      });
    device.answer('ok');
    await answered;
    const bare = services()
      .request()
      .fetch(new URL('https://x.test/c') as unknown as string);
    device.answer('ok');
    await bare;
    v.expect(device.requests).toEqual([
      { url: 'https://x.test/a?b=1', init: { method: 'POST' } },
      'https://x.test/c',
    ]);
  });

  v.it('passes a firmware Request through when nothing is added', async () => {
    const device = firmware();
    const made = { url: 'https://x.test/a', method: 'POST', body: 'x' };
    const controller = new AbortController();
    const answered = services()
      .request()
      .fetch(made as unknown as string, { signal: controller.signal });
    device.answer('ok');
    await answered;
    v.expect(device.requests).toEqual([made]);
  });

  v.it(
    'rejects with a TypeError when the firmware throws, and leaves no listener',
    async () => {
      vi.useFakeTimers();
      const thrown = new Error('bad request');
      vi.stubGlobal('fetch', () => {
        throw thrown;
      });
      const controller = new AbortController();
      const remove = vi.spyOn(controller.signal, 'removeEventListener');
      const result = await services()
        .request()
        .fetch('https://x.test/a', {
          signal: controller.signal,
          timeoutMs: 500,
        })
        .catch((error: unknown) => error);
      v.expect(result).toBeInstanceOf(TypeError);
      v.expect((result as Error).cause).toBe(thrown);
      v.expect(remove).toHaveBeenCalledWith('abort', v.expect.any(Function));
      v.expect(vi.getTimerCount()).toBe(0);
    },
  );

  v.it(
    "rejects a firmware failure with a TypeError, the firmware's error its cause",
    async () => {
      const device = firmware();
      const failure = new Error('host not found');
      const settled = services()
        .request()
        .fetch('https://x.test/a', { signal: new AbortController().signal })
        .catch((error: unknown) => error);
      device.fail(failure);
      const error = await settled;
      v.expect(error).toBeInstanceOf(TypeError);
      v.expect((error as Error).cause).toBe(failure);
    },
  );

  v.it('sends headers as a plain record', async () => {
    const device = firmware();
    const send = (headers: unknown) => {
      const answered = services()
        .request()
        .fetch('https://x.test/a', { method: 'POST', headers, body: 'x' });
      device.answer('ok');
      return answered;
    };
    await send(new Headers({ Accept: 'text/html', 'X-Id': '1' }));
    await send([
      ['accept', 'text/html'],
      ['x-tag', 'a'],
      ['x-tag', 'b'],
    ]);
    await send({ accept: 'text/html' });
    // The firmware's own Headers: keys() is an array, get() of a missing
    // name is undefined (fetch-spec-deviations.md H5, H8, H9).
    await send({
      keys: () => ['accept', 'x-none'],
      get: (name: string) => (name === 'accept' ? 'text/html' : undefined),
    });
    v.expect(device.requests).toEqual([
      {
        url: 'https://x.test/a',
        init: {
          method: 'POST',
          headers: { accept: 'text/html', 'x-id': '1' },
          body: 'x',
        },
      },
      {
        url: 'https://x.test/a',
        init: {
          method: 'POST',
          headers: { accept: 'text/html', 'x-tag': 'a, b' },
          body: 'x',
        },
      },
      {
        url: 'https://x.test/a',
        init: { method: 'POST', headers: { accept: 'text/html' }, body: 'x' },
      },
      {
        url: 'https://x.test/a',
        init: { method: 'POST', headers: { accept: 'text/html' }, body: 'x' },
      },
    ]);
  });
});

v.describe('Roku connectivity, memory and lifecycle', () => {
  /** The firmware's DeviceInfo events, and the host's services over them. */
  function tv() {
    const handlers = {
      internet: [] as (((online: boolean) => void) | null)[],
      memory: [] as (((level: number) => void) | null)[],
    };
    const events = {
      setInternetStatusHandler: (handler: ((online: boolean) => void) | null) =>
        handlers.internet.push(handler),
      setLowGeneralMemoryHandler: (handler: ((level: number) => void) | null) =>
        handlers.memory.push(handler),
    };
    vi.stubGlobal('roku', {
      getRuntimeSingletonSync: (name: string) => {
        v.expect(name).toBe('DeviceInfo');
        return events;
      },
      MemoryLevel: { NORMAL: 0, LOW: 1, CRITICAL: 2 },
    });
    const services = rokuServices('app', createKeySource()) as unknown as {
      connectivity(): ConnectivityPort;
      memory(): MemoryPort;
      lifecycle?(): LifecyclePort | Promise<LifecyclePort>;
    };
    return { services, handlers };
  }
  /** The WorkerTask's `network-info` answer, settled by the test. */
  function networkTask() {
    let answer!: (value: unknown) => void;
    let fail!: (error: Error) => void;
    const result = new Promise((resolve, reject) => {
      answer = resolve;
      fail = reject;
    });
    postRokuTask.mockReturnValueOnce({ result, cancel: () => {} });
    return { answer, fail };
  }

  v.it(
    'asks the device once, so online() is its answer before anyone subscribes',
    async () => {
      vi.useFakeTimers();
      const task = networkTask();
      const device = tv();
      const port = device.services.connectivity();
      v.expect(postRokuTask).toHaveBeenCalledTimes(1);
      v.expect(postRokuTask).toHaveBeenCalledWith(
        { op: 'network-info' },
        { timeoutMs: 2500 },
      );
      // The provider schedules nothing of its own.
      v.expect(vi.getTimerCount()).toBe(0);
      v.expect(port.online()).toBe(true);
      v.expect(port.quality!()).toBeUndefined();
      task.answer({ online: false, connection: 'WiredConnection' });
      await vi.advanceTimersByTimeAsync(0);
      v.expect(port.online()).toBe(false);
      v.expect(port.quality!()).toEqual({ saveData: false, type: 'ethernet' });
      v.expect(vi.getTimerCount()).toBe(0);
      v.expect(device.handlers.internet).toEqual([]);
      // Read, not asked again.
      port.online();
      port.quality!();
      v.expect(postRokuTask).toHaveBeenCalledTimes(1);
    },
  );

  v.it('tells subscribers what the answer says', async () => {
    const task = networkTask();
    const device = tv();
    const port = device.services.connectivity();
    const seen: boolean[] = [];
    const stop = port.subscribe((online) => seen.push(online));
    task.answer({ online: false, connection: 'WiFiConnection' });
    await Promise.resolve();
    await Promise.resolve();
    v.expect(seen).toEqual([false]);
    v.expect(port.quality!()?.type).toBe('wifi');
    // The firmware's events while subscribed.
    device.handlers.internet.at(-1)!(true);
    v.expect(seen).toEqual([false, true]);
    stop();
    v.expect(device.handlers.internet.at(-1)).toBeNull();
  });

  v.it('keeps a firmware event that came before the answer', async () => {
    const task = networkTask();
    const device = tv();
    const port = device.services.connectivity();
    const seen: boolean[] = [];
    port.subscribe((online) => seen.push(online));
    device.handlers.internet.at(-1)!(false);
    task.answer({ online: true, connection: '' });
    await Promise.resolve();
    await Promise.resolve();
    v.expect(port.online()).toBe(false);
    v.expect(port.quality!()?.type).toBe('none');
    v.expect(seen).toEqual([false, false]);
  });

  v.it(
    'stays online with no quality when the device cannot answer',
    async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const task = networkTask();
      const port = tv().services.connectivity();
      task.fail(new Error('WorkerTask: no SceneGraph root'));
      await Promise.resolve();
      await Promise.resolve();
      v.expect(port.online()).toBe(true);
      v.expect(port.quality!()).toBeUndefined();
      v.expect(error).toHaveBeenCalledWith(
        v.expect.stringContaining('ROKU_NETWORK_INFO'),
      );
    },
  );

  v.it('passes a low or critical memory level on to subscribers', () => {
    const device = tv();
    const port = device.services.memory();
    const handler = device.handlers.memory.at(-1)!;
    const seen: MemoryPressure[] = [];
    const stop = port.subscribe!((pressure) => seen.push(pressure));
    handler(1);
    v.expect(port.get()).toEqual({ lowMemory: true });
    handler(2);
    handler(0);
    v.expect(port.get()).toEqual({ lowMemory: false });
    stop();
    handler(2);
    v.expect(seen).toEqual(['moderate', 'critical']);
    // get() still follows the level: the handler is the provider's own.
    v.expect(port.get()).toEqual({ lowMemory: true });
    v.expect(device.handlers.memory).toHaveLength(1);
  });

  v.it('names the levels as the firmware does, in any case', () => {
    const levels = { NORMAL: 0, Low: 1, critical: 2, UNKNOWN: 3 };
    v.expect(
      [0, 1, 2, 3, 4].map((level) => memoryPressure(levels, level)),
    ).toEqual([undefined, 'moderate', 'critical', undefined, undefined]);
  });

  v.it(
    'has a lifecycle without Instant Resume: active, with no events',
    async () => {
      const device = tv();
      v.expect(device.services.lifecycle).toBeTypeOf('function');
      const lifecycle = await device.services.lifecycle!();
      v.expect(lifecycle.active()).toBe(true);
      const listener = vi.fn();
      lifecycle.subscribe(listener)();
      v.expect(listener).not.toHaveBeenCalled();
    },
  );
});
