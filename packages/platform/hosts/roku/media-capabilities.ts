/**
 * What a Roku plays, from the device's own answers. The WorkerTask's
 * `media-capabilities` op asks `roDeviceInfo` on the Task thread
 * (`CanDecodeVideo`, `CanDecodeAudio`, `GetDrmInfoEx`,
 * `GetDisplayProperties`) and returns one Boolean per key. This module only
 * maps those answers, so it imports nothing from the Roku SDK; the video
 * adapter can use it through `@solid-multiplatform/platform/services/roku`.
 */
import type { MediaCapabilities } from '../../src/sdk/drm.js';

/**
 * The firmware's answers. A key is absent when the firmware gave no answer
 * for it; `undefined` as a whole means the query failed.
 */
export interface RokuMediaAnswers {
  /** `CanDecodeVideo` for each codec. */
  hevc?: boolean;
  vp9?: boolean;
  av1?: boolean;
  /** `CanDecodeAudio` for each codec. */
  aac?: boolean;
  ac3?: boolean;
  eac3?: boolean;
  /** Whether `GetDrmInfoEx` lists the DRM system. */
  playready?: boolean;
  widevine?: boolean;
  /** `GetDisplayProperties`: the HDR formats the display takes. */
  hdr10?: boolean;
  dolbyvision?: boolean;
  hlg?: boolean;
}

/**
 * The answer for a key the firmware did not give: what Roku documents for
 * every device this host runs on (H.264, AAC, HLS and DASH; PlayReady and
 * Widevine), and nothing that varies by model (HEVC, VP9, AV1, AC-3, E-AC-3,
 * HDR). Roku has no FairPlay.
 */
const BASELINE: Required<RokuMediaAnswers> = {
  hevc: false,
  vp9: false,
  av1: false,
  aac: true,
  ac3: false,
  eac3: false,
  playready: true,
  widevine: true,
  hdr10: false,
  dolbyvision: false,
  hlg: false,
};

function answers(
  given: RokuMediaAnswers | undefined,
): (key: keyof RokuMediaAnswers) => boolean {
  return (key) => {
    const value = given?.[key];
    return typeof value === 'boolean' ? value : BASELINE[key];
  };
}

/** The `mediaCapabilities` answer; `undefined` (the query failed) is the baseline. */
export function rokuMediaCapabilities(
  given: RokuMediaAnswers | undefined,
): MediaCapabilities {
  const has = answers(given);
  const codecs = ['video/mp4; codecs="avc1.42E01E"'];
  if (has('hevc')) codecs.push('video/mp4; codecs="hvc1.1.6.L93.B0"');
  if (has('vp9')) codecs.push('video/webm; codecs="vp9"');
  if (has('av1')) codecs.push('video/mp4; codecs="av01.0.08M.08"');
  if (has('aac')) codecs.push('audio/mp4; codecs="mp4a.40.2"');
  if (has('ac3')) codecs.push('audio/mp4; codecs="ac-3"');
  if (has('eac3')) codecs.push('audio/mp4; codecs="ec-3"');
  codecs.push('application/vnd.apple.mpegurl', 'application/dash+xml');
  const drm: string[] = [];
  if (has('playready')) drm.push('com.microsoft.playready');
  if (has('widevine')) drm.push('com.widevine.alpha');
  return {
    drm,
    codecs,
    hdr: has('hdr10') || has('dolbyvision') || has('hlg'),
  };
}

/**
 * The feature record the video adapter reads (`videoHost.features()` in
 * `anchor.tsx`), from the same answers: every key it asks about is present,
 * true or false, so it never falls back to its own guess.
 */
export function rokuVideoFeatures(
  given: RokuMediaAnswers | undefined,
): Record<string, boolean> {
  const has = answers(given);
  return {
    hevc: has('hevc'),
    hdr10: has('hdr10'),
    dolby_vision: has('dolbyvision'),
    widevine: has('widevine'),
    playready: has('playready'),
    fairplay: false,
    // Every Roku OS this host runs on plays DASH.
    dash: true,
  };
}
