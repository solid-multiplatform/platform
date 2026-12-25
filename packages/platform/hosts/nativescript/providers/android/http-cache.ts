/**
 * The app's HTTP cache: `HttpResponseCache`, 64 MiB under the app's cache
 * directory, which every `HttpURLConnection` of the app then reads and
 * fills by the responses' `Cache-Control`, `ETag` and `Last-Modified`. The
 * `request` service (./request.ts) and the renderer's image and data loads
 * (hosts/android-tv/platform.android.ts) both go through it, so a poster
 * seen before comes from disk, also after a restart.
 *
 * Installed by the first of them to send a request, never at boot: starting
 * the app does no work for it. Installing opens nothing; the cache reads its
 * journal on its first use, on the request's worker thread. An app that has
 * installed a cache of its own keeps it.
 */

const CACHE_BYTES = 64 * 1024 * 1024;
let asked = false;

export function ensureHttpCache(context: android.content.Context): void {
  if (asked) return;
  asked = true;
  if (java.net.ResponseCache.getDefault() !== null) return;
  try {
    android.net.http.HttpResponseCache.install(
      new java.io.File(context.getCacheDir(), 'http'),
      CACHE_BYTES,
    );
  } catch (error) {
    // Without it every request goes to the network, as it did before.
    console.warn('The HTTP cache was not installed: ' + String(error));
  }
}
