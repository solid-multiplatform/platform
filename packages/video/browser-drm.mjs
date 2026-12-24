/**
 * Encrypted Media Extensions for the web engine's media files: which key
 * systems the browser has, and the licence exchange for one source.
 */
import { PlayerError } from './contract.mjs';

const KEY_SYSTEMS = {
  widevine: 'com.widevine.alpha',
  playready: 'com.microsoft.playready',
  clearkey: 'org.w3.clearkey',
};
const KEY_CONFIGURATIONS = [
  ['cenc', 'video/mp4; codecs="avc1.42E01E"'],
  ['cenc', 'video/mp4; codecs="vp09.00.10.08"'],
  ['webm', 'video/webm; codecs="vp9"'],
].map(([type, contentType]) => ({
  initDataTypes: [type],
  videoCapabilities: [{ contentType }],
  distinctiveIdentifier: 'not-allowed',
  persistentState: 'not-allowed',
  sessionTypes: ['temporary'],
}));

/** The key systems the browser grants, by the contract's names. */
export async function browserKeySystems() {
  const environment = globalThis.navigator;
  if (!environment?.requestMediaKeySystemAccess) return new Map();
  const supported = await Promise.all(
    Object.entries(KEY_SYSTEMS).map(async ([name, keySystem]) => {
      try {
        const access = await environment.requestMediaKeySystemAccess(
          keySystem,
          KEY_CONFIGURATIONS,
        );
        return [name, access];
      } catch {
        return undefined;
      }
    }),
  );
  return new Map(supported.filter(Boolean));
}

/**
 * Answers the licence requests of `video` with `keys` from `license`, until
 * the returned function is called: it closes the sessions. A failure goes to
 * `onError`, once per request: `unauthorized` when the licence server
 * answers 401 or 403, `network` when it cannot be reached, `drm` otherwise.
 */
export function protect(video, keys, license, onError) {
  const abort = new AbortController();
  const sessions = new Map();
  const headers = new Headers(license.headers);
  if (!headers.has('content-type'))
    headers.set('content-type', 'application/octet-stream');
  const report = (error) => {
    if (!abort.signal.aborted) onError(error);
  };
  const encrypted = ({ initDataType, initData }) => {
    if (!initData || abort.signal.aborted) return;
    const id = initDataType + ':' + new Uint8Array(initData).join(',');
    if (sessions.has(id)) return;
    let session;
    try {
      session = keys.createSession();
    } catch (cause) {
      report(new PlayerError('drm', 'Unable to create the DRM session', cause));
      return;
    }
    const message = async (event) => {
      let response;
      try {
        response = await fetch(license.licenseUrl, {
          method: 'POST',
          headers,
          body: event.message,
          signal: abort.signal,
        });
      } catch (cause) {
        return report(
          new PlayerError('network', 'The DRM license server failed', cause),
        );
      }
      if (!response.ok)
        return report(
          new PlayerError(
            response.status === 401 || response.status === 403
              ? 'unauthorized'
              : 'drm',
            'The DRM license request returned HTTP ' + response.status,
            undefined,
            response.status,
          ),
        );
      try {
        const key = await response.arrayBuffer();
        if (!abort.signal.aborted) await session.update(key);
      } catch (cause) {
        report(
          new PlayerError('drm', 'Unable to install the DRM license', cause),
        );
      }
    };
    sessions.set(id, { session, message });
    session.addEventListener('message', message);
    void session
      .generateRequest(initDataType, initData)
      .catch((cause) =>
        report(
          new PlayerError(
            'drm',
            'Unable to create the DRM license request',
            cause,
          ),
        ),
      );
  };
  video.addEventListener('encrypted', encrypted);
  return () => {
    abort.abort();
    video.removeEventListener('encrypted', encrypted);
    const closing = [];
    for (const { session, message } of sessions.values()) {
      session.removeEventListener('message', message);
      closing.push(session.close().catch(() => {}));
    }
    sessions.clear();
    return Promise.all(closing);
  };
}
