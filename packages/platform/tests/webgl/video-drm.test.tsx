import { expect, test } from 'vitest';
import { server } from 'vitest/browser';
import { loadWebVideo } from '../../../video/web.mjs';

const KID = 'ABEiM0RVZneImaq7zN3u_w';
const KEY = 'AAECAwQFBgcICQoLDA0ODw';

test.runIf(server.browser === 'chromium')(
  'the browser decrypts a clip with an EME license and releases the keys',
  async () => {
    const port = await loadWebVideo();
    const root = document.createElement('div');
    document.body.append(root);
    const player = port.create({ container: root, place() {}, release() {} });
    const video = root.querySelector('video')!;
    const licenseURL = new URL('/clear-key-fixture', location.href).href;
    const source = {
      src: new URL('../../../video/tests/media/clearkey.webm', import.meta.url)
        .href,
      type: 'video/webm',
      drm: {
        clearkey: {
          licenseUrl: licenseURL,
          headers: { 'Content-Type': 'application/json' },
        },
      },
    };
    const originalFetch = globalThis.fetch;
    let requests = 0;
    let denied = false;
    globalThis.fetch = async (input, init) => {
      if (input !== licenseURL) return originalFetch(input, init);
      requests++;
      expect(init?.method).toBe('POST');
      expect(new Headers(init?.headers).get('content-type')).toBe(
        'application/json',
      );
      const body = JSON.parse(
        new TextDecoder().decode(init?.body as ArrayBuffer),
      );
      expect(body.kids).toContain(KID);
      if (denied) return new Response(null, { status: 403 });
      return Response.json({
        keys: [{ kty: 'oct', kid: KID, k: KEY }],
        type: 'temporary',
      });
    };
    try {
      expect(player.capabilities.drm).toContain('clearkey');
      await player.setMuted(true);
      await player.load(source);
      await player.play();
      await expect.poll(() => video.currentTime).toBeGreaterThan(0.4);
      expect(requests).toBeGreaterThan(0);
      await player.stop();
      expect(video.mediaKeys).toBeNull();

      denied = true;
      await player.load(source).catch((error) => {
        expect(error).toMatchObject({ code: 'unauthorized' });
      });
      await expect.poll(() => player.snapshot.error?.code).toBe('unauthorized');
    } finally {
      globalThis.fetch = originalFetch;
      await player.dispose();
      root.remove();
    }
  },
);
