/**
 * The `request` service: HTTP on NativeScript's own pool
 * (`org.nativescript.widgets.Async.Http`, an `HttpURLConnection` on a
 * worker thread, the one core's `Http.request` uses), each completion
 * delivered on the main looper. `boundedFetch` gives it the deadline, the
 * abort and the rest of the common semantics (src/sdk/network.ts).
 *
 * - Redirects are followed here, hop by hop, as `fetch` follows them: at
 *   most 20, between http and https too (which `HttpURLConnection` will not
 *   cross), a 303 and a POST's 301 or 302 turning into a GET, the
 *   `Authorization` header dropped on a move to another origin. So
 *   `redirect: 'manual'` and `'error'` see the redirect itself.
 * - The connection's connect and read timeouts are the request's
 *   `timeoutMs`, so an abandoned connection ends by itself. An abort cannot
 *   reach it (Async.Http has no cancel): its result is dropped on arrival,
 *   its body not copied.
 * - The cache modes are sent as the request headers the HTTP cache
 *   (./http-cache.ts, installed when the port is made) reads, as `fetch`
 *   sends them.
 * - A body is a string, `URLSearchParams`, an `ArrayBuffer` or a view of
 *   one. `PATCH` is refused by `HttpURLConnection`.
 */
import {
  boundedFetch,
  wholeResponse,
  type RequestTransport,
} from '../../../../src/sdk/network.js';
import type { RequestPort } from '../../../../src/sdk/services.js';
import { TextDecoder as Utf8Decoder } from '../../../web-standard/encoding.js';
import { ensureHttpCache } from './http-cache.js';
import type { AndroidApp } from './runtime.js';

const MAX_REDIRECTS = 20;
const REDIRECT_STATUS = [301, 302, 303, 307, 308];
/** The request headers that describe a body, dropped with it. */
const BODY_HEADERS = [
  'content-encoding',
  'content-language',
  'content-location',
  'content-type',
];
/** What each cache mode asks of the HTTP cache. */
const CACHE_CONTROL: Partial<Record<RequestCache, string>> = {
  'no-store': 'no-cache, no-store',
  reload: 'no-cache',
  'no-cache': 'max-age=0',
  'force-cache': 'max-stale=2147483647',
  'only-if-cached': 'only-if-cached, max-stale=2147483647',
};

type Result = org.nativescript.widgets.Async.Http.RequestResult;

interface Hop {
  url: string;
  method: string;
  headers: [string, string][];
  body: string | Uint8Array | null;
}

/** The body as Async.Http sends it; sets the content type it implies. */
function bodyOf(
  body: BodyInit | null | undefined,
  headers: Headers,
): string | Uint8Array | null {
  const typed = (type: string): void => {
    if (!headers.has('content-type')) headers.set('content-type', type);
  };
  if (body == null) return null;
  if (typeof body === 'string') {
    typed('text/plain;charset=UTF-8');
    return body;
  }
  if (
    typeof URLSearchParams === 'function' &&
    body instanceof URLSearchParams
  ) {
    typed('application/x-www-form-urlencoded;charset=UTF-8');
    return body.toString();
  }
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  if (ArrayBuffer.isView(body))
    return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  throw new TypeError(
    'The Android request sends a string, URLSearchParams or bytes as its body',
  );
}

/** One request, no redirect followed. */
function send(hop: Hop, timeout: number): Promise<Result> {
  const Http = org.nativescript.widgets.Async.Http;
  const options = new Http.RequestOptions();
  options.url = hop.url;
  options.method = hop.method;
  const headers =
    new java.util.ArrayList<org.nativescript.widgets.Async.Http.KeyValuePair>();
  for (const [name, value] of hop.headers)
    headers.add(new Http.KeyValuePair(name, value));
  options.headers = headers;
  // As core's Http.request makes it: Async.Http writes the buffer's array.
  if (typeof hop.body === 'string')
    options.content = java.nio.ByteBuffer.wrap(
      new java.lang.String(hop.body).getBytes('UTF-8'),
    );
  else if (hop.body !== null)
    options.content = java.nio.ByteBuffer.wrap(
      Array.from(
        new Int8Array(hop.body.buffer, hop.body.byteOffset, hop.body.length),
      ) as unknown as androidNative.Array<number>,
    );
  options.timeout = Math.min(Math.ceil(timeout), 2_147_483_647);
  options.dontFollowRedirects = true;
  // Async.Http decodes a body that is an image into a bitmap, scaled to fit
  // these, which nothing here reads: at 1 by 1 that decode costs least.
  options.screenWidth = 1;
  options.screenHeight = 1;
  return new Promise((resolve, reject) => {
    Http.MakeRequest(
      options,
      new org.nativescript.widgets.Async.CompleteCallback({
        onComplete(result: unknown) {
          const answer = result as Result;
          if (answer.error)
            reject(
              new TypeError(
                `The request to ${hop.url} failed: ${answer.error}`,
              ),
            );
          else resolve(answer);
        },
        onError(error: string) {
          reject(new TypeError(`The request to ${hop.url} failed: ${error}`));
        },
      }),
      null,
    );
  });
}

/** The response's headers; `HttpURLConnection` lists the status line unnamed. */
function headersOf(result: Result): Headers {
  const headers = new Headers();
  const list = result.headers;
  for (let i = 0; i < list.size(); i++) {
    const pair = list.get(i);
    if (pair.key != null) headers.append(pair.key, pair.value);
  }
  return headers;
}

/** The request a redirect to `url` makes of `hop`. */
function redirected(hop: Hop, status: number, url: URL): Hop {
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new TypeError(`A redirect to ${url.href} cannot be followed`);
  let { method, headers, body } = hop;
  if (
    (status === 303 && method !== 'GET' && method !== 'HEAD') ||
    ((status === 301 || status === 302) && method === 'POST')
  ) {
    method = 'GET';
    body = null;
    headers = headers.filter(([name]) => !BODY_HEADERS.includes(name));
  }
  if (new URL(hop.url).origin !== url.origin)
    headers = headers.filter(([name]) => name !== 'authorization');
  return { url: url.href, method, headers, body };
}

/**
 * The response, its text read as `fetch` reads it. NativeScript's `Response`
 * (core's fetch polyfill, whatwg-fetch) reads an ArrayBuffer body as Latin-1,
 * one character per byte, which mangles every character beyond ASCII:
 * `text()`, and `json()` which reads it, decode UTF-8 here, and so does a
 * clone. Not with the global `TextDecoder`: in an app with the canvas
 * plugin that is the plugin's, which reads Latin-1 too (seen on the
 * emulator), so with the shared one of hosts/web-standard.
 */
function utf8Response(response: Response): Response {
  const clone = response.clone.bind(response);
  const { url, redirected } = response;
  return Object.defineProperties(response, {
    text: {
      value: () =>
        response.arrayBuffer().then((bytes) => new Utf8Decoder().decode(bytes)),
      configurable: true,
      writable: true,
    },
    clone: {
      value: () =>
        utf8Response(
          Object.defineProperties(clone(), {
            url: { value: url },
            redirected: { value: redirected },
          }),
        ),
      configurable: true,
      writable: true,
    },
  });
}

const transport: RequestTransport = async (input, init) => {
  const given = typeof input === 'object' && 'url' in input ? input : undefined;
  // NativeScript's Request (core's fetch polyfill) has no `body`: it keeps
  // the body it was made with in `_bodyInit`.
  const carried =
    given?.body ?? (given as { _bodyInit?: unknown } | undefined)?._bodyInit;
  if (carried != null && init.body === undefined)
    throw new TypeError(
      "The Android request does not read a Request's body: pass it in init",
    );
  const headers = new Headers(init.headers ?? given?.headers);
  const body = bodyOf(init.body, headers);
  const cache = init.cache ?? given?.cache ?? 'default';
  const control = CACHE_CONTROL[cache];
  if (control !== undefined && !headers.has('cache-control'))
    headers.set('cache-control', control);
  if ((cache === 'no-store' || cache === 'reload') && !headers.has('pragma'))
    headers.set('pragma', 'no-cache');
  const list: [string, string][] = [];
  headers.forEach((value, name) => list.push([name, value]));
  const follow = (init.redirect ?? given?.redirect ?? 'follow') === 'follow';
  let hop: Hop = {
    url: given ? given.url : String(input),
    method: (init.method ?? given?.method ?? 'GET').toUpperCase(),
    headers: list,
    body,
  };
  for (let hops = 0; ; hops++) {
    const result = await send(hop, init.timeoutMs);
    // Aborted or past its deadline: the wrapper has settled; nothing to copy.
    if (init.signal?.aborted) throw init.signal.reason;
    const status = result.statusCode;
    const received = headersOf(result);
    const location =
      follow && REDIRECT_STATUS.includes(status)
        ? received.get('location')
        : null;
    if (location === null) {
      const bytes =
        hop.method === 'HEAD' || result.raw == null
          ? null
          : ArrayBuffer.from(
              java.nio.ByteBuffer.wrap(result.raw.toByteArray()),
            );
      const response = wholeResponse(bytes, {
        status,
        statusText: result.statusText ?? '',
        headers: received,
        url: hop.url,
        redirected: hops > 0,
      });
      // An empty body reads as '' already.
      return bytes === null || bytes.byteLength === 0
        ? response
        : utf8Response(response);
    }
    if (hops === MAX_REDIRECTS)
      throw new TypeError(
        `More than ${MAX_REDIRECTS} redirects from ${hop.url}`,
      );
    hop = redirected(hop, status, new URL(location, hop.url));
  }
};

export function request(app: AndroidApp): RequestPort {
  ensureHttpCache(app.context);
  return { fetch: boundedFetch(transport) };
}
