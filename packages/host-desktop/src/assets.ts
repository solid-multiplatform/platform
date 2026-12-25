// The app's files: fonts, images and data that ship next to its script, or
// that it names by an http(s) URL.
import { imageError } from '@solid-multiplatform/renderer/platform';
import { abortError, httpBytes, type LoadInit } from './services/request.js';
import { decodeUtf8 } from '@solid-multiplatform/platform/web-standard';

export type { LoadInit };

const remote = (url: string): boolean => /^https?:\/\//i.test(url);

/**
 * The local file a URL names. A path is taken as it is, relative to the app's
 * directory unless absolute; a `file:` URL is decoded. Any other scheme
 * throws.
 */
export function filePath(url: string): string {
  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(url);
  if (scheme === null) {
    return url.startsWith('/') ? url : `${__solid.appDir}/${url}`;
  }
  const local = /^file:\/\/(?:localhost)?(\/[^?#]*)/i.exec(url);
  if (local === null) {
    throw new Error(
      `The desktop host cannot load ${url}: only files and http(s) URLs are implemented`,
    );
  }
  return decodeURIComponent(local[1]!);
}

/**
 * A local file read through `read`, as the renderer's contract asks a load
 * to fail (`imageError`): a missing file as a 404 would, any other failure
 * as `network`, a scheme it cannot load as `unsupported`. A file read is
 * not stopped by the signal; its outcome is ignored.
 */
function local<T>(
  url: string,
  init: LoadInit,
  read: (path: string, done: (error: Error | null, data?: T) => void) => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const signal = init.signal;
    if (signal?.aborted === true) {
      reject(abortError(url));
      return;
    }
    let path: string;
    try {
      path = filePath(url);
    } catch (error) {
      reject(imageError('unsupported', (error as Error).message));
      return;
    }
    read(path, (error, data) => {
      if (signal !== undefined) signal.onabort = null;
      if (error === null) resolve(data!);
      // ENOENT on Unix, ERROR_FILE_NOT_FOUND and ERROR_PATH_NOT_FOUND on
      // Windows.
      else if (/\(os error [23]\)/.test(error.message))
        reject(imageError('http', error.message, 404));
      else reject(imageError('network', error.message));
    });
    if (signal !== undefined) signal.onabort = () => reject(abortError(url));
  });
}

export function readFile(
  url: string,
  init: LoadInit = {},
): Promise<ArrayBuffer> {
  if (remote(url)) return httpBytes(url, init);
  return local(url, init, (path, done) => __solid.readFile(path, done));
}

export function readText(url: string, init: LoadInit = {}): Promise<string> {
  if (remote(url)) {
    return httpBytes(url, init).then((body) => {
      const bytes = new Uint8Array(body);
      // A byte order mark is not part of the text.
      const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
      return decodeUtf8(bom ? bytes.subarray(3) : bytes, true);
    });
  }
  return local(url, init, (path, done) => __solid.readText(path, done));
}

const IMAGE_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

/**
 * The `Accept` field of an image's GET: the formats the runtime decodes,
 * so that a server that picks one (a CDN's automatic format) never sends
 * AVIF, which it does not.
 */
export const IMAGE_ACCEPT =
  'image/webp,image/png,image/jpeg,image/gif,*/*;q=0.8';

/** The media type a file's extension stands for; empty when unknown. */
export function mediaType(url: string): string {
  const extension = /\.([a-zA-Z0-9]+)(?:[?#].*)?$/.exec(url);
  return (extension && IMAGE_TYPES[extension[1]!.toLowerCase()]) || '';
}
