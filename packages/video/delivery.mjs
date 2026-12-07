import { deliveryCapabilitiesFor as upstreamDelivery } from './upstream/index.js';

/** A 1080p H.264/AAC envelope for the webOS TV browser. */
export const WEBOS_DELIVERY_CAPABILITIES = Object.freeze({
  maxWidth: 1920,
  maxHeight: 1080,
  h264: true,
  hevc: false,
  aac: true,
  directPlay: true,
  directMp4: true,
  directHls: true,
  hevcSdr: false,
});

/** Selects a delivery profile without running desktop codec probes on webOS. */
export function deliveryCapabilitiesFor(platform) {
  if (platform === 'webos') return async () => WEBOS_DELIVERY_CAPABILITIES;
  return upstreamDelivery(platform);
}
