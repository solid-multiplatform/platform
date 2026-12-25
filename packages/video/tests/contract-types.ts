/**
 * Type-level checks of the player contract's declarations. Compiled, never
 * run: `packages/platform/tests/tsconfig.contract.json` includes this file,
 * so the platform's `tsc` script fails when a declaration stops holding.
 */
import { adaptPlayer } from '../adapt.mjs';
import { androidVideo, createAndroidPlayer } from '../android.mjs';
import { createApplePlayer } from '../apple.mjs';
import { playerConformance } from '../conformance.mjs';
import {
  CapabilityError,
  IDLE_SNAPSHOT,
  PlayerError,
  type Player,
  type PlayerSnapshot,
} from '../contract.mjs';
import { createFakePlayer } from '../fake.mjs';
import * as root from '../index.mjs';
import {
  createPlayer,
  sourceFormat,
  type Driver,
  type SourcePatch,
} from '../player.mjs';
import { createRokuPlayer, rokuVideo } from '../roku.mjs';
import { Video, type VideoPlayerPort } from '../scene.mjs';
import { createWebVideo, loadWebVideo, webVideo } from '../web.mjs';
import { loadService } from '@solid-multiplatform/platform/services';

// A driver: an engine's calls, its capabilities, and its reports.
const driver: Driver = {
  capabilities: { engine: 'test', rate: true, drm: ['clearkey'] },
  connect: (report) => report({ pip: false }),
  load(request, signal, report) {
    if (signal.aborted || request.format !== 'hls') return;
    report({ state: 'paused', duration: null, live: request.live });
  },
  play() {},
  pause: async () => {},
  seek() {},
  stop() {},
  dispose() {},
};
const report = (patch: SourcePatch) => void patch;
// @ts-expect-error -- `idle` and `disposed` are the player's own states
report({ state: 'idle' });
export const format: 'hls' | 'dash' | 'progressive' = sourceFormat('a.m3u8');
// The package root is the contract.
export const rootError: typeof PlayerError = root.PlayerError;

// Every engine of this package is accepted, and comes back as a Player.
export const players: Player[] = [
  createPlayer(driver),
  adaptPlayer(createAndroidPlayer({})),
  adaptPlayer(createApplePlayer({})),
  createRokuPlayer({ send() {}, subscribe: () => () => {} }),
  createFakePlayer({ capabilities: { pip: false } }),
];

// A target passes what the vendored shape has no word for.
export const withFeatures: Player = adaptPlayer(createAndroidPlayer({}), {
  rate: { set: (rate) => void rate.toFixed() },
  pip: { enter() {}, exit: async () => {}, subscribe: () => () => {} },
});
// @ts-expect-error -- picture-in-picture has to say when the mode changes
adaptPlayer(createAndroidPlayer({}), { pip: { enter() {}, exit() {} } });

// The fake is a Player with a clock, and fits the conformance harness.
const fake = createFakePlayer();
fake.advance(1);
export const cases = playerConformance({
  create: () => fake,
  source: { src: 'https://media.test/a.mp4', startAt: 2 },
  missing: { src: 'https://media.test/none.mp4' },
  elapse: async (seconds) => fake.advance(seconds),
});

export const idle: PlayerSnapshot = IDLE_SNAPSHOT;
export const errors: [string, string] = [
  new CapabilityError('pip').capability,
  new PlayerError('aborted', 'Overtaken').code,
];

// @ts-expect-error -- a capability error names a key of `capabilities`
new CapabilityError('picture');
// @ts-expect-error -- a snapshot is read-only
idle.position = 1;
// @ts-expect-error -- one key system, one licence: no bare URL
void fake.load({ src: 'a', drm: { widevine: 'https://licence.test/' } });

// `videoPlayer` is a service of the platform's registry once `/scene` is
// imported, and `webVideo` is one.
export const engine: Promise<VideoPlayerPort> = loadService('videoPlayer');
export const web: VideoPlayerPort = webVideo;
export const mse: VideoPlayerPort = createWebVideo({ hls: 'mse' });
export const protectedWeb: Promise<VideoPlayerPort> = loadWebVideo();
// @ts-expect-error -- no such HLS path
createWebVideo({ hls: 'shaka' });
export const android: VideoPlayerPort = androidVideo;
export const roku: VideoPlayerPort = rokuVideo;
void createAndroidPlayer({}).setRate(2);
export const video = Video({
  src: { src: 'https://media.test/a.mp4', startAt: 2 },
  autoplay: true,
  x: 10,
  width: 640,
  height: 360,
  borderRadius: 12,
  onPlayer: (player) => void player.setMuted(true),
  onSnapshot: (snapshot) => snapshot.position,
});
// @ts-expect-error -- no such service
void loadService('videoPlayers');
// @ts-expect-error -- a Roku player needs the bridge of a surface
void createRokuPlayer();
// @ts-expect-error -- the Roku player is the contract's, with no trick play of its own
void createRokuPlayer({ send() {}, subscribe: () => () => {} }).rewind(2);
