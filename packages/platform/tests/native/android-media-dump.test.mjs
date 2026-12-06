import assert from 'node:assert/strict';
import test from 'node:test';
import { playbackServiceRecord } from '../native-device/android-media-session.mjs';

const id = 'dev.solidapp.video';
const component = `${id}/dev.solidmultiplatform.video.PlaybackService`;
const oldAnr = [
  'ACTIVITY MANAGER SERVICES (dumpsys activity services)',
  '  Last ANR service:',
  `ServiceRecord{123 u0 ${component} c:android}`,
  '    isForeground=true',
].join('\n');

test('background video only reads its live service record', () => {
  assert.equal(playbackServiceRecord(oldAnr, id), '');
  const live = [
    `  * ServiceRecord{456 u0 ${component} c:${id}}`,
    '    isForeground=false',
  ].join('\n');
  const another = [
    `  * ServiceRecord{789 u0 other.app/dev.solidmultiplatform.video.PlaybackService c:other.app}`,
    '    isForeground=true',
  ].join('\n');
  const dump = [oldAnr, '  User 0 active services:', another, live].join('\n');
  assert.equal(playbackServiceRecord(dump, id), live);
});
