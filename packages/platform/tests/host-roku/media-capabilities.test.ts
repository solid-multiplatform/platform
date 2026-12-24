// What a Roku plays, mapped from the answers roDeviceInfo gives on the Task
// thread (hosts/roku/media-capabilities.ts). A key the firmware did not
// answer, or a failed query, takes the documented baseline: PlayReady and
// Widevine, H.264 and AAC, never FairPlay, HEVC or HDR.
import * as v from 'vitest';
import {
  rokuMediaCapabilities,
  rokuVideoFeatures,
} from '../../hosts/roku/media-capabilities.js';

const HEVC = 'video/mp4; codecs="hvc1.1.6.L93.B0"';
const BASELINE_CODECS = [
  'video/mp4; codecs="avc1.42E01E"',
  'audio/mp4; codecs="mp4a.40.2"',
  'application/vnd.apple.mpegurl',
  'application/dash+xml',
];

v.describe('Roku media capabilities', () => {
  v.it('maps a 4K HDR TV', () => {
    const caps = rokuMediaCapabilities({
      hevc: true,
      vp9: true,
      av1: false,
      aac: true,
      ac3: true,
      eac3: true,
      playready: true,
      widevine: true,
      hdr10: true,
      dolbyvision: true,
      hlg: true,
    });
    v.expect(caps).toEqual({
      drm: ['com.microsoft.playready', 'com.widevine.alpha'],
      codecs: [
        'video/mp4; codecs="avc1.42E01E"',
        HEVC,
        'video/webm; codecs="vp9"',
        'audio/mp4; codecs="mp4a.40.2"',
        'audio/mp4; codecs="ac-3"',
        'audio/mp4; codecs="ec-3"',
        'application/vnd.apple.mpegurl',
        'application/dash+xml',
      ],
      hdr: true,
    });
  });

  v.it('maps a 1080p player whose answers are false', () => {
    const caps = rokuMediaCapabilities({
      hevc: false,
      vp9: false,
      av1: false,
      aac: true,
      ac3: false,
      eac3: false,
      playready: true,
      widevine: false,
      hdr10: false,
      dolbyvision: false,
      hlg: false,
    });
    v.expect(caps).toEqual({
      drm: ['com.microsoft.playready'],
      codecs: BASELINE_CODECS,
      hdr: false,
    });
  });

  v.it('falls back to the baseline when the query failed', () => {
    v.expect(rokuMediaCapabilities(undefined)).toEqual({
      drm: ['com.microsoft.playready', 'com.widevine.alpha'],
      codecs: BASELINE_CODECS,
      hdr: false,
    });
  });

  v.it('takes the baseline for each key the firmware did not answer', () => {
    const caps = rokuMediaCapabilities({
      hevc: true,
      // Not a Boolean: no answer.
      widevine: 'yes' as unknown as boolean,
    });
    v.expect(caps.codecs).toContain(HEVC);
    v.expect(caps.drm).toEqual([
      'com.microsoft.playready',
      'com.widevine.alpha',
    ]);
    v.expect(caps.hdr).toBe(false);
  });

  v.it('counts an HLG-only display as HDR', () => {
    v.expect(rokuMediaCapabilities({ hlg: true }).hdr).toBe(true);
  });

  v.it('never reports FairPlay', () => {
    for (const given of [undefined, {}, { widevine: true, playready: true }])
      v.expect(rokuMediaCapabilities(given).drm).not.toContain('com.apple.fps');
  });
});

v.describe('the video adapter features', () => {
  v.it('states every key, true and false', () => {
    v.expect(
      rokuVideoFeatures({
        hevc: true,
        hdr10: false,
        dolbyvision: true,
        widevine: false,
        playready: true,
      }),
    ).toEqual({
      hevc: true,
      hdr10: false,
      dolby_vision: true,
      widevine: false,
      playready: true,
      fairplay: false,
      dash: true,
    });
  });

  v.it('states the baseline when the query failed', () => {
    v.expect(rokuVideoFeatures(undefined)).toEqual({
      hevc: false,
      hdr10: false,
      dolby_vision: false,
      widevine: true,
      playready: true,
      fairplay: false,
      dash: true,
    });
  });
});
