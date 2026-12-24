// The web-standard globals a Hermes host may lack, written here once for
// every such host: events, abort signals, `DOMException`, URLs and UTF-8
// text encoding. Each module says what of its standard it leaves out; those
// parts throw. The Roku build installs them before any module runs
// (./install.ts); the desktop host installs them with its own fetch,
// structured clone and `Intl`.
//
// Written for the oldest engine that runs them, Roku's Hermes 0.12 behind a
// Babel pass that lowers classes and class fields: no private methods, and
// no built-in newer than the engine (`toWellFormed`, `replaceAll`,
// `Object.hasOwn`).
import { AbortController, AbortSignal } from './abort.js';
import { DOMException } from './dom-exception.js';
import { TextDecoder, TextEncoder } from './encoding.js';
import { Event, EventTarget } from './events.js';
import { URL, URLSearchParams } from './url.js';

export {
  AbortController,
  AbortSignal,
  DOMException,
  Event,
  EventTarget,
  TextDecoder,
  TextEncoder,
  URL,
  URLSearchParams,
};
export { decodeUtf8, encodeUtf8, viewBytes } from './encoding.js';
export type { BufferSource, TextDecoderOptions } from './encoding.js';
export type {
  AddEventListenerOptions,
  EventInit,
  EventListener,
} from './events.js';

/**
 * Whether the engine's abort signals can be used: Roku's `AbortController`
 * is declared, but its constructor throws, and its signal has no
 * `addEventListener` (RSG SDK 2.19 fetch-spec-deviations A1, A2).
 */
function abortWorks(): boolean {
  const scope = globalThis as unknown as {
    AbortController?: new () => { signal: { addEventListener?: unknown } };
  };
  if (typeof scope.AbortController !== 'function') return false;
  try {
    return (
      typeof new scope.AbortController().signal.addEventListener === 'function'
    );
  } catch {
    return false;
  }
}

/**
 * Defines each of these globals the engine does not have, as the engine
 * would: writable, configurable and not enumerable. An engine's own is
 * kept, except abort signals that cannot be made or listened to, which are
 * replaced as a pair. Nothing else happens here: no timer, no listener.
 */
export function installWebStandard(): void {
  const globals: Record<string, unknown> = {
    DOMException,
    Event,
    EventTarget,
    TextDecoder,
    TextEncoder,
    URL,
    URLSearchParams,
  };
  const scope = globalThis as Record<string, unknown>;
  for (const name of Object.keys(globals))
    if (typeof scope[name] === 'undefined') define(scope, name, globals[name]);
  if (!abortWorks()) {
    define(scope, 'AbortController', AbortController);
    define(scope, 'AbortSignal', AbortSignal);
  }
}

function define(scope: object, name: string, value: unknown): void {
  Object.defineProperty(scope, name, {
    value,
    writable: true,
    configurable: true,
    enumerable: false,
  });
}
