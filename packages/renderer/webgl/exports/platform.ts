// exports/platform.ts
/**
 * The platform seam: what a host overrides to run the renderer outside a
 * browser, the registry for a default, the request timeout a host's fetch
 * keeps to, and the error its fetch rejects with.
 *
 * @module Platform
 */
export {
  Platform,
  REQUEST_TIMEOUT,
  imageError,
  setDefaultPlatform,
  getDefaultPlatform,
  type FetchInit,
  type FetchResponseType,
  type LoadSignal,
  type PlatformConstructor,
} from '../src/platform/Platform.js';
export { WebPlatform } from '../src/platform/WebPlatform.js';
