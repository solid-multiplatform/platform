import type { PlaybackCapabilities, PlayerPlatform } from './upstream/types.js';

export const WEBOS_DELIVERY_CAPABILITIES: PlaybackCapabilities;
export function deliveryCapabilitiesFor(
  platform: PlayerPlatform | 'webos',
): () => Promise<PlaybackCapabilities>;
