// The request rules at their edges (src/sdk/network.ts), beside the per-host
// table of tests/request-conformance.test.ts: one signal for two requests,
// a Request's own signal, a deadline past setTimeout's range, a runtime
// without AbortController (the Roku firmware), a transport that throws, the
// deadline and the answer in one turn, and on the web a body that stalls
// after its headers and a binary body.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { request as webRequest } from '../src/hosts/web-services/device.js';
import { boundedFetch } from '../src/sdk/network.js';

const URL_ = 'https://api.example/items';
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

function counted(signal: AbortSignal) {
  let count = 0;
  const add = signal.addEventListener.bind(signal);
  const remove = signal.removeEventListener.bind(signal);
  signal.addEventListener = ((t: string, l: EventListener, o?: unknown) => {
    if (t === 'abort') count++;
    add(t, l, o as AddEventListenerOptions);
  }) as typeof signal.addEventListener;
  signal.removeEventListener = ((t: string, l: EventListener) => {
    if (t === 'abort') count--;
    remove(t, l);
  }) as typeof signal.removeEventListener;
  return () => count;
}

describe('boundedFetch, adversarial', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  test('two requests on one signal both reject; no listener remains', async () => {
    const answers: ((r: Response) => void)[] = [];
    const send = boundedFetch(
      () => new Promise<Response>((resolve) => answers.push(resolve)),
    );
    const controller = new AbortController();
    const listeners = counted(controller.signal);
    const a = send(URL_, { signal: controller.signal });
    const b = send(URL_, { signal: controller.signal });
    expect(listeners()).toBe(2);
    controller.abort();
    await expect(a).rejects.toMatchObject({ name: 'AbortError' });
    await expect(b).rejects.toMatchObject({ name: 'AbortError' });
    expect(listeners()).toBe(0);
    for (const answer of answers) answer(new Response('late'));
    await flush();
  });

  test('an abort after the response changes nothing', async () => {
    const send = boundedFetch(async () => new Response('ok'));
    const controller = new AbortController();
    const listeners = counted(controller.signal);
    const response = await send(URL_, { signal: controller.signal });
    controller.abort();
    expect(await response.text()).toBe('ok');
    expect(listeners()).toBe(0);
  });

  test("a Request's own aborted signal rejects without sending", async () => {
    const transport = vi.fn(async () => new Response('x'));
    const send = boundedFetch(transport);
    const controller = new AbortController();
    controller.abort();
    await expect(
      send(new Request(URL_, { signal: controller.signal })),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(transport).not.toHaveBeenCalled();
  });

  test("a Request's own signal aborts it in flight", async () => {
    const send = boundedFetch(() => new Promise<Response>(() => {}));
    const controller = new AbortController();
    const pending = send(new Request(URL_, { signal: controller.signal }));
    await flush();
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  test('a huge timeoutMs does not fire at once', async () => {
    let answer!: (r: Response) => void;
    const send = boundedFetch(
      () => new Promise<Response>((resolve) => (answer = resolve)),
    );
    let outcome: unknown;
    const pending = send(URL_, { timeoutMs: 1e12 });
    pending.then(
      () => (outcome = 'resolved'),
      (error) => (outcome = error),
    );
    vi.advanceTimersByTime(10_000);
    await flush();
    expect(outcome).toBeUndefined();
    answer(new Response('fine'));
    await flush();
    expect(outcome).toBe('resolved');
  });

  test('without AbortController (Roku firmware), an abort still rejects at once', async () => {
    vi.stubGlobal('AbortController', undefined);
    const signals: unknown[] = [];
    let answer!: (r: Response) => void;
    const send = boundedFetch((_input, init) => {
      signals.push(init.signal);
      return new Promise<Response>((resolve) => (answer = resolve));
    });
    vi.unstubAllGlobals();
    const controller = new AbortController();
    const listeners = counted(controller.signal);
    vi.stubGlobal('AbortController', undefined);
    const pending = send(URL_, { signal: controller.signal });
    await flush();
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(signals).toEqual([null]);
    expect(listeners()).toBe(0);
    answer(new Response('late'));
    await flush();
  });

  test('a transport that throws at once rejects with a TypeError', async () => {
    const send = boundedFetch(() => {
      throw new Error('boom');
    });
    await expect(send(URL_)).rejects.toBeInstanceOf(TypeError);
  });

  test('a transport rejecting with a string becomes a TypeError', async () => {
    const send = boundedFetch(() => Promise.reject('nope'));
    await expect(send(URL_)).rejects.toMatchObject({
      name: 'TypeError',
      message: 'The request failed: nope',
    });
  });

  test('the deadline and the answer in one turn: one outcome', async () => {
    let answer!: (r: Response) => void;
    const send = boundedFetch(
      () => new Promise<Response>((resolve) => (answer = resolve)),
    );
    const pending = send(URL_, { timeoutMs: 100 });
    const outcomes: unknown[] = [];
    pending.then(
      (r) => outcomes.push(r.status),
      (e: Error) => outcomes.push(e.name),
    );
    vi.advanceTimersByTime(100);
    answer(new Response('', { status: 200 }));
    await flush();
    expect(outcomes).toEqual(['TimeoutError']);
  });
});

describe('the web request, adversarial', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  test('a body that stalls after its headers rejects at the deadline', async () => {
    vi.stubGlobal(
      'fetch',
      async (_input: unknown, init: RequestInit) =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array([1, 2]));
              init.signal?.addEventListener('abort', () =>
                controller.error(init.signal!.reason),
              );
            },
          }),
        ),
    );
    const pending = webRequest.fetch(URL_, { timeoutMs: 500 });
    let outcome: unknown;
    pending.catch((error) => (outcome = error));
    await flush();
    vi.advanceTimersByTime(499);
    await flush();
    expect(outcome).toBeUndefined();
    vi.advanceTimersByTime(1);
    await flush();
    expect(outcome).toMatchObject({ name: 'TimeoutError' });
  });

  test('a binary body arrives whole and unchanged', async () => {
    const bytes = new Uint8Array(70_000).map((_, i) => (i * 31) & 255);
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response(bytes, { headers: { 'Content-Type': 'image/png' } }),
    );
    const response = await webRequest.fetch(URL_);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    expect(response.headers.get('content-type')).toBe('image/png');
  });
});
