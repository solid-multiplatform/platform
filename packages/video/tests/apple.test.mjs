import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { layout } from './fakes/nativescript-core.mjs';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@nativescript/core')
      return {
        url: new URL('./fakes/nativescript-core.mjs', import.meta.url).href,
        shortCircuit: true,
      };
    return nextResolve(specifier, context);
  },
});
const { appleVideo } = await import('../apple.mjs');
const source = {
  src: 'https://media.test/movie.m3u8',
  drm: {
    fairplay: {
      certificateUrl: 'https://media.test/certificate',
      licenseUrl: 'https://media.test/license',
      headers: { authorization: 'Bearer test' },
    },
  },
};

test('Apple forwards FairPlay configuration to its playback bridge', async () => {
  const opened = [];
  globalThis.SolidPlayback = {
    supportsFairPlay: () => true,
    make: () => ({
      observe() {},
      prepareFairPlayURLCertificateURLLicenseURLHeadersJSONCompletion(
        url,
        certificate,
        license,
        headers,
        done,
      ) {
        opened.push([url, certificate, license, JSON.parse(headers)]);
        done(null);
      },
      tracksJSON: () =>
        JSON.stringify({
          audio: [],
          text: [],
          selectedAudioId: null,
          selectedTextId: null,
        }),
      pause() {},
      close() {},
    }),
  };
  const player = appleVideo.create({ container: layout() });
  try {
    assert.deepEqual(player.capabilities.drm, ['fairplay']);
    await player.load(source);
    assert.deepEqual(opened, [
      [
        source.src,
        source.drm.fairplay.certificateUrl,
        source.drm.fairplay.licenseUrl,
        source.drm.fairplay.headers,
      ],
    ]);
  } finally {
    await player.dispose();
    delete globalThis.SolidPlayback;
  }
});

test('Apple reports FairPlay unavailable when the bridge cannot use it', async () => {
  globalThis.SolidPlayback = { supportsFairPlay: () => false };
  const container = layout();
  const player = appleVideo.create({ container });
  try {
    await assert.rejects(player.load(source), {
      name: 'CapabilityError',
      capability: 'drm',
    });
    assert.equal(container.children.length, 0);
  } finally {
    await player.dispose();
    delete globalThis.SolidPlayback;
  }
});
