// Network requests: the runtime's HTTP client as the transport of `fetch`.
// One `fetch` serves the `request` service and the global; the renderer's
// asset loader goes to the same client through `httpBytes`.
import {
  imageError,
  type LoadSignal,
} from '@solid-multiplatform/renderer/platform';
import {
  createFetch,
  type HttpRequest,
  type HttpResponse,
  type HttpTransport,
} from '../web/fetch.js';

/** A flat list of names and values as pairs. */
function pairs(flat: string[]): [string, string][] {
  const result: [string, string][] = [];
  for (let i = 0; i + 1 < flat.length; i += 2) {
    result.push([flat[i]!, flat[i + 1]!]);
  }
  return result;
}

/**
 * Starts `request` on the runtime's request threads (native/src/http.rs);
 * the function it returns aborts it. `asset`: a load of the renderer's
 * asset loader, which waits behind the app's own requests and takes at most
 * four of the six threads.
 */
function send(
  request: HttpRequest,
  done: (error: Error | null, response?: HttpResponse) => void,
  asset: boolean,
): () => void {
  const headers: string[] = [];
  for (const [name, value] of request.headers) headers.push(name, value);
  const id = __solid.http.send(
    request.method,
    request.url,
    headers,
    request.body,
    request.redirect === 'follow',
    request.cache,
    (error, status, statusText, url, redirected, responseHeaders, body) => {
      if (error !== null) {
        done(error);
        return;
      }
      const response: HttpResponse = {
        status: status!,
        statusText: statusText!,
        url: url!,
        redirected: redirected!,
        headers: pairs(responseHeaders!),
        body: body!,
      };
      done(null, response);
    },
    asset,
  );
  return () => __solid.http.abort(id);
}

/** Requests on the runtime's worker threads (native/src/http.rs). */
export const transport: HttpTransport = {
  send: (request, done) => send(request, done, false),
};

/** `fetch` over the runtime's HTTP client. */
export const desktopFetch: typeof fetch = createFetch(transport);

/** The HTTP cache's budgets; `false` turns it off. */
export type HttpCacheOptions =
  | { memoryBytes?: number; diskBytes?: number }
  | false;

/**
 * Turns the runtime's HTTP cache on for the app `id` (its disk tier is in
 * the app's cache directory), with the defaults where a budget is not
 * given: 32 MB in memory, 256 MB on disk. Nothing is read or written until
 * a request.
 */
export function configureHttpCache(
  id: string,
  options?: HttpCacheOptions,
): void {
  if (options === false) return;
  __solid.http.cache.configure(id, options ?? {});
}

/** Empties the app's HTTP cache, in memory and on disk. */
export function clearHttpCache(): Promise<void> {
  return new Promise((resolve, reject) =>
    __solid.http.cache.clear((error) => (error ? reject(error) : resolve())),
  );
}

/** What a load of the asset loader takes besides its URL. */
export interface LoadInit {
  /**
   * The renderer's cancellation: its `onabort` is set here, stops the load
   * and rejects it with an AbortError.
   */
  signal?: LoadSignal;
  /** The `Accept` field of an http(s) GET. */
  accept?: string;
}

/** What a load the renderer cancelled rejects with. */
export function abortError(url: string): Error {
  const error = new Error(`The load of ${url} was cancelled`);
  error.name = 'AbortError';
  return error;
}

/**
 * The body of a successful GET, for the asset loader: a status outside
 * 200-299 is a failure there, as a missing file is. Through the HTTP cache,
 * as a browser loads an image. It rejects as the renderer's contract asks
 * (`imageError`): `http` with the status, `timeout` (one exchange may take
 * 30 s, its body included), else `network`.
 */
export function httpBytes(
  url: string,
  init: LoadInit = {},
): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const signal = init.signal;
    if (signal?.aborted === true) {
      reject(abortError(url));
      return;
    }
    const headers: [string, string][] =
      init.accept === undefined ? [] : [['accept', init.accept]];
    const abort = send(
      { method: 'GET', url, headers, redirect: 'follow', cache: 'default' },
      (error, response) => {
        if (signal !== undefined) signal.onabort = null;
        if (error !== null) {
          const reason = /timeout/i.test(error.message) ? 'timeout' : 'network';
          reject(imageError(reason, `Cannot load ${url}: ${error.message}`));
        } else if (response!.status < 200 || response!.status > 299) {
          const status = response!.status;
          reject(
            imageError('http', `Cannot load ${url}: HTTP ${status}`, status),
          );
        } else resolve(response!.body);
      },
      true,
    );
    if (signal !== undefined) {
      signal.onabort = () => {
        abort();
        reject(abortError(url));
      };
    }
  });
}
