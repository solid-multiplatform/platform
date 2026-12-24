/**
 * HTTP requests with one behaviour on every host.
 *
 * `request(input, init)` sends through the host's `request` service, and
 * every host makes that service with `boundedFetch(transport)` over its own
 * transport (the browser's fetch, NativeScript's HttpURLConnection pool, the
 * Roku firmware's fetch, the desktop runtime's HTTP client). The wrapper is
 * what makes them alike (docs/services.md, "Network requests"):
 *
 * - A deadline over the whole request, `timeoutMs` (default 30 000,
 *   `Infinity` for none): past it the promise rejects with an error named
 *   `TimeoutError`.
 * - `signal`: an abort rejects at once with the signal's reason (an
 *   `AbortError` unless the caller gave another), and a signal aborted
 *   before the call rejects without starting the transport.
 * - The transport gets a signal of its own where the runtime can make an
 *   `AbortController`, aborted on the deadline or the caller's abort, so a
 *   transport that can cancel does. Either way its late result is dropped:
 *   a request settles once, never after its abort or its deadline.
 * - `redirect: 'error'` rejects a redirect with a `TypeError`.
 * - A transport's failure rejects with a `TypeError`; an HTTP error status
 *   resolves.
 * - Once the promise has settled nothing of the request remains: no timer,
 *   no listener on the caller's signal.
 *
 * It needs no `AbortController`, `URL` or `DOMException`: the Roku firmware
 * has none of them.
 */
import { withService } from './registry.js';
import type { RequestOptions, RequestPort } from './services.js';

/**
 * A host's way to send a request, in `fetch`'s shape. It gets the caller's
 * options with `signal` replaced by the wrapper's (null where the runtime
 * cannot make one) and `timeoutMs` set, which it may use to bound its own
 * connection. It resolves once the whole body has arrived.
 */
export type RequestTransport = (
  input: RequestInfo | URL,
  init: RequestOptions & { timeoutMs: number },
) => Promise<Response>;

export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
// The longest delay `setTimeout` takes.
const LONGEST_DELAY = 2_147_483_647;
const REDIRECT_STATUS = [301, 302, 303, 307, 308];
const NULL_BODY_STATUS = [101, 103, 204, 205, 304];

type Signal = Pick<
  AbortSignal,
  'aborted' | 'reason' | 'addEventListener' | 'removeEventListener'
>;

function named(name: string, message: string): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}

const reasonOf = (signal: Signal): unknown =>
  signal.reason ?? named('AbortError', 'The request was aborted');

/** A controller for the transport's signal, where the runtime can make one. */
function transportController(): AbortController | undefined {
  try {
    return typeof AbortController === 'function'
      ? new AbortController()
      : undefined;
  } catch {
    // The Roku firmware's constructor throws.
    return undefined;
  }
}

/** The `request` port's `fetch` over a host's transport. */
export function boundedFetch(
  transport: RequestTransport,
): RequestPort['fetch'] {
  return (input, init) => {
    const { timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS, ...options } = init ?? {};
    // A Request carries its own signal and redirect mode.
    const given =
      typeof input === 'object' && 'signal' in input ? input : undefined;
    const signal: Signal | null | undefined = options.signal ?? given?.signal;
    const redirect = options.redirect ?? given?.redirect;
    if (!(timeoutMs > 0))
      return Promise.reject(
        new TypeError(`timeoutMs must be a positive number, not ${timeoutMs}`),
      );
    if (signal?.aborted) return Promise.reject(reasonOf(signal));

    return new Promise<Response>((resolve, reject) => {
      const controller = transportController();
      let settled = false;
      const settle = (finish: () => void): void => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        finish();
      };
      const stop = (reason: unknown): void =>
        settle(() => {
          controller?.abort(reason);
          reject(reason);
        });
      const onAbort = (): void => stop(reasonOf(signal!));
      // An infinite deadline arms no timer.
      const timer = Number.isFinite(timeoutMs)
        ? setTimeout(
            () =>
              stop(
                named(
                  'TimeoutError',
                  `The request took longer than ${timeoutMs} ms`,
                ),
              ),
            Math.min(timeoutMs, LONGEST_DELAY),
          )
        : undefined;
      signal?.addEventListener('abort', onAbort);

      let sent: Promise<Response>;
      try {
        sent = transport(input, {
          ...options,
          timeoutMs,
          signal: controller?.signal ?? null,
        });
      } catch (error) {
        sent = Promise.reject(error);
      }
      sent.then(
        (response) =>
          settle(() => {
            if (
              redirect === 'error' &&
              REDIRECT_STATUS.includes(response.status)
            )
              reject(
                new TypeError(
                  `The request was redirected (${response.status}) and its redirect mode is "error"`,
                ),
              );
            else resolve(response);
          }),
        (error: unknown) =>
          settle(() =>
            reject(
              error instanceof TypeError
                ? error
                : new TypeError(
                    'The request failed: ' +
                      (error instanceof Error ? error.message : String(error)),
                    { cause: error },
                  ),
            ),
          ),
      );
    });
  };
}

/**
 * A response whose body is in memory, for a host whose transport delivers
 * it whole: `url` and `redirected` are set as `fetch` sets them, which the
 * `Response` constructor cannot do. A null-body status gets no body.
 */
export function wholeResponse(
  body: ArrayBuffer | null,
  init: {
    status: number;
    statusText?: string;
    headers: HeadersInit;
    url: string;
    redirected: boolean;
  },
): Response {
  const response = new Response(
    NULL_BODY_STATUS.includes(init.status) ? null : body,
    {
      status: init.status,
      statusText: init.statusText ?? '',
      headers: init.headers,
    },
  );
  Object.defineProperties(response, {
    url: { value: init.url },
    redirected: { value: init.redirected },
  });
  return response;
}

/**
 * Sends an HTTP request through the host's `request` service. Rejects with
 * a `CapabilityError` where the host has none.
 */
export function request(
  input: RequestInfo | URL,
  init?: RequestOptions,
): Promise<Response> {
  return withService('request', (port) => port.fetch(input, init));
}
