// The `request` service behaves the same on every host. One table of cases
// runs against `boundedFetch` over a fake transport and against each host's
// provider with its platform faked: the browser's fetch (web), NativeScript's
// Async.Http with the Java classes it uses (Android), the firmware's fetch
// and Request (Roku), and the runtime's HTTP client under `createFetch`
// (desktop). Each fake records the requests it was given and answers them
// when the case says.
//
// After every case no timer is left and the caller's signal has no listener.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { desktopServices } from '../../host-desktop/src/services/manifest.js';
import { request as androidRequest } from '../hosts/nativescript/providers/android/request.js';
import { rokuServices } from '../hosts/roku/services.js';
import { request as webRequest } from '../src/hosts/web-services/device.js';
import { boundedFetch, request } from '../src/sdk/network.js';
import { installServices, type RequestPort } from '../src/sdk/services.js';

vi.mock('@roku-sdk/rsg-ts/runtime', () => ({
  getAppInfo: () => ({ getManifestValue: () => '' }),
  getDeviceInfo: () => undefined,
  getRegistry: () => Promise.reject(new Error('no registry in this test')),
}));

type Answer =
  | { status: number; headers?: Record<string, string>; body?: string }
  | 'fail';

/** One request a fake platform was given. */
interface Sent {
  url: string;
  method: string;
  /** Names as the platform got them. */
  headers: Record<string, string>;
  /** The platform cancelled it. */
  cancelled: boolean;
  answer(answer: Answer): void;
  /** What the platform's own API was given (Android's RequestOptions). */
  native?: Record<string, unknown>;
  /** Whether the body was copied out of the platform (Android). */
  copied?: boolean;
}

interface Host {
  /** The host's `request` port, over its faked platform. */
  port(): RequestPort;
  sent: Sent[];
  /** Whether the platform can cancel a request in flight. */
  cancels: boolean;
  /** Redirect modes the platform cannot honour: they reject at once. */
  refuses?: RequestRedirect[];
}

const URL_ = 'https://api.example/items';
const encode = (text = '') => new TextEncoder().encode(text);
const lower = (headers: Iterable<[string, string]>) =>
  Object.fromEntries(
    [...headers].map(([name, value]) => [name.toLowerCase(), value]),
  );

/** The NativeScript runtime's ArrayBuffer.from: it copies a Java buffer. */
function defineArrayBufferFrom(): void {
  Object.defineProperty(ArrayBuffer, 'from', {
    value: ({ bytes }: { bytes: Uint8Array }) =>
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    configurable: true,
  });
}

/** A transport in `fetch`'s shape that honours its signal. */
function fetchLike(sent: Sent[]) {
  return (input: RequestInfo | URL, init: RequestInit = {}) =>
    new Promise<Response>((resolve, reject) => {
      const entry: Sent = {
        url: String(input),
        method: init.method ?? 'GET',
        headers: lower(new Headers(init.headers)),
        cancelled: false,
        answer(answer) {
          if (answer === 'fail') reject(new Error('connection refused'));
          else
            resolve(
              new Response(answer.body ?? null, {
                status: answer.status,
                headers: answer.headers ?? {},
              }),
            );
        },
      };
      sent.push(entry);
      init.signal?.addEventListener('abort', () => {
        entry.cancelled = true;
        reject(init.signal!.reason);
      });
    });
}

function wrapperHost(): Host {
  const sent: Sent[] = [];
  return {
    sent,
    cancels: true,
    port: () => ({ fetch: boundedFetch(fetchLike(sent)) }),
  };
}

function webHost(): Host {
  const sent: Sent[] = [];
  vi.stubGlobal('fetch', fetchLike(sent));
  return { sent, cancels: true, port: () => webRequest };
}

/** NativeScript's Async.Http and the few Java classes the provider uses. */
function androidHost(): Host {
  const sent: Sent[] = [];
  class ArrayList<T> extends Array<T> {
    add(value: T) {
      this.push(value);
    }
    size() {
      return this.length;
    }
    get(index: number) {
      return this[index];
    }
  }
  class KeyValuePair {
    constructor(
      public key: string | null,
      public value: string,
    ) {}
  }
  vi.stubGlobal('org', {
    nativescript: {
      widgets: {
        Async: {
          CompleteCallback: class {
            constructor(implementation: object) {
              Object.assign(this, implementation);
            }
          },
          Http: {
            RequestOptions: class {},
            KeyValuePair,
            MakeRequest(
              options: {
                url: string;
                method: string;
                headers: ArrayList<KeyValuePair>;
              },
              callback: { onComplete(result: unknown): void },
            ) {
              const entry: Sent = {
                native: options as unknown as Record<string, unknown>,
                copied: false,
                url: options.url,
                method: options.method,
                headers: Object.fromEntries(
                  options.headers.map((pair) => [pair.key!, pair.value]),
                ),
                cancelled: false,
                answer(answer) {
                  if (answer === 'fail') {
                    callback.onComplete({
                      error: 'java.net.ConnectException: refused',
                    });
                    return;
                  }
                  const headers = new ArrayList<KeyValuePair>();
                  // HttpURLConnection lists the status line under no name.
                  headers.add(
                    new KeyValuePair(null, `HTTP/1.1 ${answer.status}`),
                  );
                  for (const [name, value] of Object.entries(
                    answer.headers ?? {},
                  ))
                    headers.add(new KeyValuePair(name, value));
                  callback.onComplete({
                    error: null,
                    statusCode: answer.status,
                    statusText: 'Status',
                    headers,
                    raw: {
                      toByteArray: () => {
                        entry.copied = true;
                        return encode(answer.body);
                      },
                    },
                  });
                },
              };
              sent.push(entry);
            },
          },
        },
      },
    },
  });
  vi.stubGlobal('java', {
    util: { ArrayList },
    nio: { ByteBuffer: { wrap: (bytes: unknown) => ({ bytes }) } },
    lang: {
      String: class {
        constructor(private text: string) {}
        getBytes() {
          return encode(this.text);
        }
      },
    },
    net: { ResponseCache: { getDefault: () => null } },
    io: { File: class {} },
  });
  vi.stubGlobal('android', {
    net: { http: { HttpResponseCache: { install: () => {} } } },
  });
  defineArrayBufferFrom();
  return {
    sent,
    cancels: false,
    port: () =>
      androidRequest({
        context: { getCacheDir: () => '/cache' },
      } as never),
  };
}

/** The firmware's fetch and Request (rsg-sdk fetch-spec-deviations.md). */
function rokuHost(): Host {
  const sent: Sent[] = [];
  vi.stubGlobal(
    'Request',
    (
      url: string,
      init: { method?: string; headers?: Record<string, string> },
    ) => ({
      url,
      ...init,
    }),
  );
  vi.stubGlobal(
    'fetch',
    (request: {
      url: string;
      method?: string;
      headers?: Record<string, string>;
    }) =>
      new Promise((resolve, reject) => {
        sent.push({
          url: request.url,
          method: request.method ?? 'GET',
          headers: request.headers ?? {},
          cancelled: false,
          answer(answer) {
            if (answer === 'fail') {
              // F1: the firmware's rejection is no TypeError.
              reject(new Error('Network failure'));
              return;
            }
            const headers = answer.headers ?? {};
            resolve({
              status: answer.status,
              ok: answer.status >= 200 && answer.status < 300,
              // H3: names match by case.
              headers: {
                keys: () => Object.keys(headers),
                get: (name: string) => headers[name],
              },
              text: async () => answer.body ?? '',
            });
          },
        });
      }),
  );
  return {
    sent,
    cancels: false,
    refuses: ['manual', 'error'],
    port: () =>
      (rokuServices('app', {} as never).request as () => RequestPort)(),
  };
}

/** The desktop runtime's `__solid.http` under the host's createFetch. */
function desktopHost(): Host {
  const sent: Sent[] = [];
  const byId = new Map<number, Sent>();
  vi.stubGlobal('__solid', {
    http: {
      send(
        method: string,
        url: string,
        headers: string[],
        _body: unknown,
        _follow: boolean,
        _cache: string,
        done: (error: Error | null, ...rest: unknown[]) => void,
      ) {
        const id = sent.length + 1;
        const pairs: [string, string][] = [];
        for (let i = 0; i < headers.length; i += 2)
          pairs.push([headers[i]!, headers[i + 1]!]);
        const entry: Sent = {
          url,
          method,
          headers: lower(pairs),
          cancelled: false,
          answer(answer) {
            if (entry.cancelled) return;
            if (answer === 'fail') done(new Error('connection refused'));
            else
              done(
                null,
                answer.status,
                'Status',
                url,
                false,
                Object.entries(answer.headers ?? {}).flat(),
                encode(answer.body).buffer,
              );
          },
        };
        sent.push(entry);
        byId.set(id, entry);
        return id;
      },
      abort(id: number) {
        byId.get(id)!.cancelled = true;
      },
    },
  });
  return {
    sent,
    cancels: true,
    port: () => (desktopServices({ id: 'app' }).request as () => RequestPort)(),
  };
}

/** An AbortController whose signal counts its `abort` listeners. */
function watched() {
  const controller = new AbortController();
  const listeners = new Set<unknown>();
  const { signal } = controller;
  const add = signal.addEventListener.bind(signal);
  const remove = signal.removeEventListener.bind(signal);
  signal.addEventListener = ((
    type: string,
    listener: unknown,
    options?: unknown,
  ) => {
    if (type === 'abort') listeners.add(listener);
    add(type, listener as EventListener, options as AddEventListenerOptions);
  }) as typeof signal.addEventListener;
  signal.removeEventListener = ((type: string, listener: unknown) => {
    if (type === 'abort') listeners.delete(listener);
    remove(type, listener as EventListener);
  }) as typeof signal.removeEventListener;
  return { controller, signal, listeners: () => listeners.size };
}

/** Lets the transport's promise chains run. */
const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

const hosts: [string, () => Host][] = [
  ['the wrapper', wrapperHost],
  ['web', webHost],
  ['android', androidHost],
  ['roku', rokuHost],
  ['desktop', desktopHost],
];

describe.each(hosts)('request on %s', (_name, make) => {
  let host: Host;
  let port: RequestPort;
  let caller: ReturnType<typeof watched>;

  beforeEach(() => {
    vi.useFakeTimers();
    host = make();
    port = host.port();
    caller = watched();
  });

  afterEach(() => {
    // Nothing of a settled request remains.
    expect(vi.getTimerCount()).toBe(0);
    expect(caller.listeners()).toBe(0);
    vi.useRealTimers();
    vi.unstubAllGlobals();
    delete (ArrayBuffer as { from?: unknown }).from;
  });

  test('the late answer to an aborted request is not read', async () => {
    const pending = port.fetch(URL_, { signal: caller.signal });
    await settle();
    caller.controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    host.sent[0]!.answer({ status: 200, body: 'late' });
    await settle();
    expect(host.sent[0]!.copied ?? false).toBe(false);
  });

  test('a 200 gives its status, headers and body; header names match in any case', async () => {
    const pending = port.fetch(URL_, {
      headers: { 'X-Token': 'secret' },
      signal: caller.signal,
    });
    await settle();
    expect(host.sent).toHaveLength(1);
    expect(lower(Object.entries(host.sent[0]!.headers))['x-token']).toBe(
      'secret',
    );
    host.sent[0]!.answer({
      status: 200,
      headers: { 'Content-Type': 'text/plain', 'X-Probe': 'answered' },
      body: 'the body',
    });
    const response = await pending;
    expect([response.status, response.ok]).toEqual([200, true]);
    expect(response.headers.get('x-probe')).toBe('answered');
    expect(response.headers.get('CONTENT-TYPE')).toBe('text/plain');
    expect(await response.text()).toBe('the body');
  });

  test('a 404 resolves', async () => {
    const pending = port.fetch(URL_, { signal: caller.signal });
    await settle();
    host.sent[0]!.answer({ status: 404, body: 'missing' });
    const response = await pending;
    expect([response.status, response.ok]).toEqual([404, false]);
    expect(await response.text()).toBe('missing');
  });

  test('a network failure rejects with a TypeError', async () => {
    const pending = port.fetch(URL_, { signal: caller.signal });
    await settle();
    host.sent[0]!.answer('fail');
    await expect(pending).rejects.toBeInstanceOf(TypeError);
  });

  test('the deadline rejects with TimeoutError at timeoutMs; the late answer is ignored', async () => {
    const pending = port.fetch(URL_, {
      timeoutMs: 1000,
      signal: caller.signal,
    });
    let outcome: unknown;
    pending.catch((error) => (outcome = error));
    await settle();
    vi.advanceTimersByTime(999);
    await settle();
    expect(outcome).toBeUndefined();
    vi.advanceTimersByTime(1);
    await settle();
    expect(outcome).toMatchObject({ name: 'TimeoutError' });
    expect(host.sent[0]!.cancelled).toBe(host.cancels);
    host.sent[0]!.answer({ status: 200, body: 'late' });
    await settle();
    await expect(pending).rejects.toBe(outcome);
  });

  test('the default deadline is 30 s', async () => {
    const pending = port.fetch(URL_, { signal: caller.signal });
    const failed = expect(pending).rejects.toMatchObject({
      name: 'TimeoutError',
    });
    await settle();
    vi.advanceTimersByTime(29_999);
    vi.advanceTimersByTime(1);
    await failed;
  });

  test('an abort before the call rejects with AbortError and starts nothing', async () => {
    caller.controller.abort();
    await expect(
      port.fetch(URL_, { signal: caller.signal }),
    ).rejects.toMatchObject({
      name: 'AbortError',
    });
    await settle();
    expect(host.sent).toHaveLength(0);
  });

  test('an abort in flight rejects at once; the late answer is ignored', async () => {
    const pending = port.fetch(URL_, { signal: caller.signal });
    await settle();
    caller.controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(host.sent[0]!.cancelled).toBe(host.cancels);
    host.sent[0]!.answer({ status: 200, body: 'late' });
    await settle();
  });

  test("an abort's own reason is the rejection, as fetch gives it", async () => {
    const pending = port.fetch(URL_, { signal: caller.signal });
    await settle();
    const reason = new Error('left the screen');
    caller.controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
  });

  test("redirect 'error': a redirect rejects with a TypeError", async () => {
    const pending = port.fetch(URL_, {
      redirect: 'error',
      signal: caller.signal,
    });
    await settle();
    if (host.refuses?.includes('error')) {
      expect(host.sent).toHaveLength(0);
    } else {
      host.sent[0]!.answer({
        status: 302,
        headers: { Location: '/elsewhere' },
      });
    }
    await expect(pending).rejects.toBeInstanceOf(TypeError);
  });

  test("redirect 'manual': the redirect itself resolves", async () => {
    const pending = port.fetch(URL_, {
      redirect: 'manual',
      signal: caller.signal,
    });
    await settle();
    if (host.refuses?.includes('manual')) {
      expect(host.sent).toHaveLength(0);
      await expect(pending).rejects.toBeInstanceOf(TypeError);
      return;
    }
    host.sent[0]!.answer({ status: 302, headers: { Location: '/elsewhere' } });
    const response = await pending;
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/elsewhere');
  });

  test('an infinite deadline arms no timer; a null init is none', async () => {
    const pending = port.fetch(URL_, {
      timeoutMs: Infinity,
      signal: caller.signal,
    });
    await settle();
    expect(vi.getTimerCount()).toBe(0);
    host.sent[0]!.answer({ status: 200, body: 'in time' });
    expect(await (await pending).text()).toBe('in time');
    const bare = port.fetch(URL_, null as unknown as undefined);
    await settle();
    host.sent[1]!.answer({ status: 204 });
    expect((await bare).status).toBe(204);
  });

  test('a timeoutMs that is not a positive number is refused', async () => {
    await expect(port.fetch(URL_, { timeoutMs: 0 })).rejects.toBeInstanceOf(
      TypeError,
    );
    await expect(
      port.fetch(URL_, { timeoutMs: Number.NaN }),
    ).rejects.toBeInstanceOf(TypeError);
    expect(host.sent).toHaveLength(0);
  });
});

describe('the SDK function', () => {
  test("request() sends through the host's request service", async () => {
    const seen: unknown[] = [];
    const remove = installServices({
      request: {
        fetch: async (input, init) => {
          seen.push([input, init]);
          return new Response('from the port');
        },
      },
    });
    try {
      const response = await request(URL_, { timeoutMs: 5 });
      expect(await response.text()).toBe('from the port');
      expect(seen).toEqual([[URL_, { timeoutMs: 5 }]]);
    } finally {
      remove();
    }
  });
});

describe('the Android request', () => {
  let host: Host;
  let port: RequestPort;
  beforeEach(() => {
    host = androidHost();
    port = host.port();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    delete (ArrayBuffer as { from?: unknown }).from;
  });
  /** Answers the latest request once it has been sent. */
  const answerNext = async (answer: Answer) => {
    const count = host.sent.length;
    for (let i = 0; i < 50 && host.sent.length === count; i++)
      await Promise.resolve();
    host.sent.at(-1)!.answer(answer);
  };

  test('follows redirects hop by hop, between schemes, as fetch does', async () => {
    const pending = port.fetch(URL_, {
      method: 'POST',
      body: 'form',
      headers: { Authorization: 'Bearer t', 'X-Kept': 'yes' },
    });
    await answerNext({
      status: 303,
      headers: { Location: 'http://cdn.example/next' },
    });
    await answerNext({ status: 307, headers: { Location: '/final?a=1' } });
    await answerNext({ status: 200, body: 'arrived' });
    const response = await pending;
    expect(host.sent.map((hop) => [hop.method, hop.url])).toEqual([
      ['POST', URL_],
      // A 303 turns into a GET without the body.
      ['GET', 'http://cdn.example/next'],
      ['GET', 'http://cdn.example/final?a=1'],
    ]);
    expect(host.sent[0]!.headers).toMatchObject({
      authorization: 'Bearer t',
      'content-type': 'text/plain;charset=UTF-8',
    });
    // To another origin: no Authorization; with the body: no content type.
    expect(host.sent[1]!.headers).toEqual({ 'x-kept': 'yes' });
    expect(host.sent[1]!.native!.content).toBeUndefined();
    for (const hop of host.sent)
      expect(hop.native!.dontFollowRedirects).toBe(true);
    expect([response.status, response.redirected, response.url]).toEqual([
      200,
      true,
      'http://cdn.example/final?a=1',
    ]);
    expect(await response.text()).toBe('arrived');
  });

  test('a 307 keeps the method and body; the same origin keeps Authorization', async () => {
    const pending = port.fetch(URL_, {
      method: 'PUT',
      body: new Uint8Array([1, 255]),
      headers: { Authorization: 'Bearer t' },
    });
    await answerNext({ status: 307, headers: { Location: '/moved' } });
    await answerNext({ status: 204 });
    const response = await pending;
    expect(host.sent[1]!.method).toBe('PUT');
    expect(host.sent[1]!.headers.authorization).toBe('Bearer t');
    expect(host.sent[1]!.native!.content).toEqual({
      bytes: [1, -1],
    });
    expect([response.status, await response.text()]).toEqual([204, '']);
  });

  test('more than 20 redirects reject with a TypeError', async () => {
    const pending = port.fetch(URL_);
    const failed = expect(pending).rejects.toBeInstanceOf(TypeError);
    for (let hop = 0; hop <= 20; hop++)
      await answerNext({ status: 302, headers: { Location: URL_ } });
    await failed;
    expect(host.sent).toHaveLength(21);
  });

  test("the connection's timeouts are the request's deadline", async () => {
    const bounded = port.fetch(URL_, { timeoutMs: 1234 });
    await answerNext({ status: 200 });
    await bounded;
    const unbounded = port.fetch(URL_);
    await answerNext({ status: 200 });
    await unbounded;
    expect(host.sent.map((hop) => hop.native!.timeout)).toEqual([1234, 30000]);
  });

  test('the cache modes are the headers the HTTP cache reads', async () => {
    const sent = async (init: RequestInit) => {
      const pending = port.fetch(URL_, init);
      await answerNext({ status: 200 });
      await pending;
      const { 'cache-control': control, pragma } = host.sent.at(-1)!.headers;
      return [control, pragma];
    };
    expect(await sent({})).toEqual([undefined, undefined]);
    expect(await sent({ cache: 'default' })).toEqual([undefined, undefined]);
    expect(await sent({ cache: 'no-store' })).toEqual([
      'no-cache, no-store',
      'no-cache',
    ]);
    expect(await sent({ cache: 'reload' })).toEqual(['no-cache', 'no-cache']);
    expect(await sent({ cache: 'no-cache' })).toEqual(['max-age=0', undefined]);
    expect(await sent({ cache: 'force-cache' })).toEqual([
      'max-stale=2147483647',
      undefined,
    ]);
    // The app's own Cache-Control is kept.
    expect(
      await sent({
        cache: 'reload',
        headers: { 'Cache-Control': 'max-age=5' },
      }),
    ).toEqual(['max-age=5', 'no-cache']);
  });

  test('a body it cannot send is refused before anything is sent', async () => {
    await expect(
      port.fetch(URL_, { method: 'POST', body: new Blob(['x']) }),
    ).rejects.toBeInstanceOf(TypeError);
    expect(host.sent).toHaveLength(0);
  });

  test("a body inside NativeScript's Request is refused, not dropped", async () => {
    // core's fetch polyfill keeps a Request's body in `_bodyInit`; it has no
    // `body`.
    const made = {
      url: URL_,
      method: 'POST',
      headers: new Headers(),
      _bodyInit: 'form',
    };
    const outcome = port
      .fetch(made as unknown as Request, { timeoutMs: 1000 })
      .catch((error: unknown) => error);
    await settle();
    expect(host.sent).toHaveLength(0);
    expect(await outcome).toBeInstanceOf(TypeError);
  });

  test("text and JSON are UTF-8 with NativeScript's Response", async () => {
    // core's fetch polyfill (whatwg-fetch) as NativeScript installs it: an
    // ArrayBuffer body's text() is Latin-1, a character per byte; json()
    // reads this.text(); clone() makes a Response from the same body.
    class PolyfillResponse {
      bodyUsed = false;
      ok: boolean;
      status: number;
      statusText: string;
      headers: Headers;
      url: string;
      #bytes: ArrayBuffer | null;
      constructor(
        body: ArrayBuffer | null,
        options: {
          status: number;
          statusText?: string;
          headers?: HeadersInit;
          url?: string;
        },
      ) {
        // bufferClone; into this realm's ArrayBuffer, as on the device.
        this.#bytes = body === null ? null : new ArrayBuffer(body.byteLength);
        if (body !== null)
          new Uint8Array(this.#bytes!).set(new Uint8Array(body));
        this.status = options.status;
        this.ok = this.status >= 200 && this.status < 300;
        this.statusText = options.statusText ?? '';
        this.headers = new Headers(options.headers);
        this.url = options.url ?? '';
      }
      #consumed(): Promise<never> | undefined {
        if (this.bodyUsed) return Promise.reject(new TypeError('Already read'));
        this.bodyUsed = true;
        return undefined;
      }
      text(): Promise<string> {
        const bytes = new Uint8Array(this.#bytes ?? new ArrayBuffer(0));
        return (
          this.#consumed() ??
          Promise.resolve(
            Array.from(bytes, (b) => String.fromCharCode(b)).join(''),
          )
        );
      }
      json(): Promise<unknown> {
        return this.text().then(JSON.parse);
      }
      arrayBuffer(): Promise<ArrayBuffer> {
        return this.#consumed() ?? Promise.resolve(this.#bytes!);
      }
      clone(): PolyfillResponse {
        return new PolyfillResponse(this.#bytes, {
          status: this.status,
          statusText: this.statusText,
          headers: new Headers(this.headers),
          url: this.url,
        });
      }
    }
    vi.stubGlobal('Response', PolyfillResponse);
    // The canvas plugin's global TextDecoder reads Latin-1 as well.
    vi.stubGlobal(
      'TextDecoder',
      class {
        decode(bytes: ArrayBuffer) {
          return Array.from(new Uint8Array(bytes), (b) =>
            String.fromCharCode(b),
          ).join('');
        }
      },
    );
    const title = 'héllo wörld ✓ 日本 🎬';
    const pending = port.fetch(URL_);
    await answerNext({ status: 303, headers: { Location: '/text' } });
    await answerNext({ status: 200, body: JSON.stringify({ title }) });
    const response = await pending;
    const copy = response.clone();
    expect(await response.json()).toEqual({ title });
    await expect(response.text()).rejects.toBeInstanceOf(TypeError);
    expect([copy.url, copy.redirected]).toEqual([
      'https://api.example/text',
      true,
    ]);
    expect(await copy.clone().text()).toBe(JSON.stringify({ title }));
    expect(await copy.text()).toBe(JSON.stringify({ title }));
  });
});

describe('the Android HTTP cache', () => {
  afterEach(() => vi.unstubAllGlobals());

  async function fresh(installed: unknown) {
    const install = vi.fn();
    vi.stubGlobal('android', {
      net: { http: { HttpResponseCache: { install } } },
    });
    vi.stubGlobal('java', {
      net: { ResponseCache: { getDefault: () => installed } },
      io: {
        File: class {
          constructor(
            public parent: string,
            public name: string,
          ) {}
        },
      },
    });
    vi.resetModules();
    const { ensureHttpCache } =
      await import('../hosts/nativescript/providers/android/http-cache.js');
    return { install, ensureHttpCache };
  }
  const context = { getCacheDir: () => '/data/cache' } as never;

  test('installs 64 MiB under the cache directory, once', async () => {
    const { install, ensureHttpCache } = await fresh(null);
    ensureHttpCache(context);
    ensureHttpCache(context);
    expect(install).toHaveBeenCalledTimes(1);
    expect(install).toHaveBeenCalledWith(
      { parent: '/data/cache', name: 'http' },
      64 * 1024 * 1024,
    );
  });

  test('keeps a cache the app installed', async () => {
    const { install, ensureHttpCache } = await fresh({});
    ensureHttpCache(context);
    expect(install).not.toHaveBeenCalled();
  });
});

describe('the Roku request', () => {
  let host: Host;
  let port: RequestPort;
  beforeEach(() => {
    host = rokuHost();
    port = host.port();
  });
  afterEach(() => vi.unstubAllGlobals());

  test('headers of any form reach the firmware as one record of lower-case names', async () => {
    for (const headers of [
      new Headers([
        ['X-One', 'a'],
        ['x-one', 'b'],
      ]),
      [
        ['X-One', 'a'],
        ['x-ONE', 'b'],
      ] as [string, string][],
      { 'X-One': 'a, b' },
    ]) {
      const pending = port.fetch(URL_, { headers });
      await settle();
      host.sent.at(-1)!.answer({ status: 200 });
      await pending;
      expect(host.sent.at(-1)!.headers).toEqual({ 'x-one': 'a, b' });
    }
  });

  test('a body other than a string is refused before anything is sent', async () => {
    await expect(
      port.fetch(URL_, { method: 'POST', body: new Uint8Array([1]) }),
    ).rejects.toBeInstanceOf(TypeError);
    expect(host.sent).toHaveLength(0);
  });

  test('the response is read once, as text, JSON or bytes', async () => {
    const pending = port.fetch(URL_);
    await settle();
    host.sent[0]!.answer({ status: 200, body: '{"a":1}' });
    const response = await pending;
    expect(response.bodyUsed).toBe(false);
    expect(await response.json()).toEqual({ a: 1 });
    expect(response.bodyUsed).toBe(true);
    await expect(response.text()).rejects.toBeInstanceOf(TypeError);
  });
});
