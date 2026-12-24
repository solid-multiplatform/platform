// Every framework corpus entry on the Roku SceneGraph backend as a Roku app
// builds it (rokuLikeProduction(): the production native-motion host), on
// the in-browser fake of the Roku SDK: mounted, acted on and settled, it
// schedules nothing. Expected failures are in
// tests/verify/burndown/idle.json, strict both ways.
import { afterAll, afterEach, beforeEach, test } from 'vitest';
import { startRokuLikeProduction } from '../../verify/backends';
import { frameworkCorpus } from '../../verify/corpus/framework';
import { runSceneIdle } from './scene-idle';

const BACKEND = 'roku';

const roku = startRokuLikeProduction();
afterAll(() => roku.stop());

let stop: (() => void) | undefined;
beforeEach(() => {
  stop = undefined;
});
afterEach(() => stop?.());

for (const entry of frameworkCorpus)
  test(`${entry.id} is idle on ${BACKEND}`, async () => {
    await runSceneIdle(entry, BACKEND, (s) => (stop = s));
  });
