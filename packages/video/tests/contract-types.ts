/**
 * Type-level checks of the player contract's declarations. Compiled, never
 * run: `packages/platform/tests/tsconfig.contract.json` includes this file,
 * so the platform's `tsc` script fails when a declaration stops holding.
 */
import { adaptPlayer } from '../adapt.mjs';
import { createAndroidPlayer } from '../android.mjs';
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
import { createPlayer } from '../index.mjs';
import { createRokuPlayer } from '../roku.mjs';

// Every engine of this package is accepted, and comes back as a Player.
export const players: Player[] = [
  adaptPlayer(createPlayer({ platform: 'html5' })),
  adaptPlayer(createAndroidPlayer({})),
  adaptPlayer(createApplePlayer({})),
  adaptPlayer(createRokuPlayer({})),
  createFakePlayer({ capabilities: { pip: false } }),
];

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
export const errors: [keyof Player['capabilities'], string] = [
  new CapabilityError('pip').capability,
  new PlayerError('aborted', 'Overtaken').code,
];

// @ts-expect-error -- a capability error names a key of `capabilities`
new CapabilityError('picture');
// @ts-expect-error -- a snapshot is read-only
idle.position = 1;
// @ts-expect-error -- one key system, one licence: no bare URL
void fake.load({ src: 'a', drm: { widevine: 'https://licence.test/' } });
