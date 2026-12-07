import assert from 'node:assert/strict';
import test from 'node:test';
import {
  deliveryCapabilitiesFor,
  WEBOS_DELIVERY_CAPABILITIES,
} from '../delivery.mjs';

test('webOS has a declared H.264/AAC envelope without a browser probe', async () => {
  const profile = await deliveryCapabilitiesFor('webos')();
  assert.equal(profile, WEBOS_DELIVERY_CAPABILITIES);
  assert.equal(profile.maxWidth, 1920);
  assert.equal(profile.maxHeight, 1080);
  assert.equal(profile.h264, true);
  assert.equal(profile.aac, true);
  assert.equal(profile.directMp4, true);
  assert.equal(profile.directHls, true);
  assert.equal(profile.hevc, false);
  assert.equal(profile.browser, undefined);
});
