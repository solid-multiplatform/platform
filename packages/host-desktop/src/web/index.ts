// The web-standard globals Hermes does not have. Events, abort signals,
// `DOMException`, URLs and text encoding are the platform's, shared with the
// other Hermes hosts (@solid-multiplatform/platform/web-standard); fetch's
// classes, structured clone and `Intl` are written here. Each module says
// what of its standard it leaves out; those parts throw.
import {
  AbortController,
  AbortSignal,
  DOMException,
  Event,
  EventTarget,
  installWebStandard,
  TextDecoder,
  TextEncoder,
  URL,
  URLSearchParams,
} from '@solid-multiplatform/platform/web-standard';
import { structuredClone } from './clone.js';
import {
  createFetch,
  Headers,
  Request,
  Response,
  type HttpTransport,
} from './fetch.js';
import { installIntl } from './intl.js';

export {
  AbortController,
  AbortSignal,
  createFetch,
  DOMException,
  Event,
  EventTarget,
  Headers,
  Request,
  Response,
  structuredClone,
  TextDecoder,
  TextEncoder,
  URL,
  URLSearchParams,
};
export { installIntl } from './intl.js';
export {
  decodeUtf8,
  encodeUtf8,
} from '@solid-multiplatform/platform/web-standard';
export type {
  EventInit,
  EventListener,
} from '@solid-multiplatform/platform/web-standard';
export type {
  BodyInit,
  HeadersInit,
  HttpRequest,
  HttpResponse,
  HttpTransport,
  RequestInit,
  ResponseInit,
} from './fetch.js';

/**
 * Defines each of the globals that the engine does not already have, as the
 * engine would: writable, configurable and not enumerable. `fetch` needs a
 * transport, and without one it stays undefined. Nothing else happens here:
 * no timer, no listener.
 */
export function installWebGlobals(transport?: HttpTransport): void {
  // `Intl` is a whole namespace, so it is installed by its own module; this
  // defines the classes only, and builds no formatter.
  installIntl();
  installWebStandard();
  const globals: Record<string, unknown> = {
    Headers,
    Request,
    Response,
    structuredClone,
  };
  if (transport !== undefined) globals.fetch = createFetch(transport);
  const scope = globalThis as Record<string, unknown>;
  for (const name of Object.keys(globals))
    if (typeof scope[name] === 'undefined')
      Object.defineProperty(scope, name, {
        value: globals[name],
        writable: true,
        configurable: true,
        enumerable: false,
      });
}
