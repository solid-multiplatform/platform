import { Html5FallbackAdapter } from './upstream/index.js';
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

function protect(video, keys, license, onError) {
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
      report(
        new PlayerError(
          'load-failed',
          'Unable to create the DRM session',
          cause,
        ),
      );
      return;
    }
    const message = async (event) => {
      try {
        const response = await fetch(license.licenseUrl, {
          method: 'POST',
          headers,
          body: event.message,
          signal: abort.signal,
        });
        if (!response.ok)
          throw new PlayerError(
            response.status === 401 || response.status === 403
              ? 'unauthorized'
              : 'load-failed',
            'The DRM license request returned HTTP ' + response.status,
          );
        const key = await response.arrayBuffer();
        if (!abort.signal.aborted) await session.update(key);
      } catch (cause) {
        report(
          cause instanceof PlayerError
            ? cause
            : new PlayerError(
                'load-failed',
                'Unable to install the DRM license',
                cause,
              ),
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
            'load-failed',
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

/** Adds EME to the native media path while keeping the clear playback path. */
export class ProtectedBrowserEngine extends Html5FallbackAdapter {
  #video;
  #systems;
  #sourceError;
  #generation = 0;
  #closeSource;
  #hasKeys = false;
  #writes = Promise.resolve();

  constructor(video, keySystems, sourceError) {
    super(video);
    this.#video = video;
    this.#systems = keySystems;
    this.#sourceError = sourceError;
  }

  #setKeys(keys) {
    const write = this.#writes.then(() => this.#video.setMediaKeys(keys));
    this.#writes = write.catch(() => {});
    return write;
  }

  #assertCurrent(generation) {
    if (this.#generation !== generation)
      throw new PlayerError('aborted', 'The DRM source was replaced');
  }

  async open(request) {
    const generation = ++this.#generation;
    const drm = request.drm;
    if (!drm && !this.#hasKeys) return super.open(request);
    await this.#release(generation);
    this.#assertCurrent(generation);
    if (!drm) return super.open(request);
    if (
      (request.deliveryFormat &&
        !['mp4', 'fmp4', 'video/webm'].includes(request.deliveryFormat)) ||
      /\.(?:m3u8|mpd)(?:[?#]|$)/i.test(request.url)
    )
      throw new PlayerError(
        'unsupported',
        'Encrypted browser playback requires a direct MP4 or WebM file',
      );

    try {
      const keys = await this.#systems.get(drm.system).createMediaKeys();
      this.#assertCurrent(generation);
      this.#hasKeys = true;
      await this.#setKeys(keys);
      this.#assertCurrent(generation);

      let opening = true;
      let reported = false;
      const failure = new Promise((_, reject) => {
        this.#closeSource = protect(this.#video, keys, drm.license, (error) => {
          if (generation !== this.#generation || reported) return;
          reported = true;
          if (opening) reject(error);
          else this.#sourceError(error);
        });
      });
      // The vendored adapter uses only the native media path for this mode.
      await Promise.race([
        super.open({ ...request, deliveryFormat: 'fmp4' }),
        failure,
      ]);
      opening = false;
      this.#assertCurrent(generation);
    } catch (error) {
      if (generation === this.#generation)
        await this.#release(generation).catch(() => {});
      throw error;
    }
  }

  async #release(generation) {
    const closing = this.#closeSource?.();
    this.#closeSource = undefined;
    if (closing) this.#writes = Promise.all([this.#writes, closing]);
    await super.stop();
    if (generation !== this.#generation || !this.#hasKeys) return;
    await this.#setKeys(null);
    if (generation === this.#generation) this.#hasKeys = false;
  }

  stop() {
    return this.#release(++this.#generation);
  }
}
