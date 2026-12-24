// Every framework corpus entry on the Canvas 2D backend (set up as
// fixture-canvas does): mounted, acted on and settled, it schedules nothing.
// Expected failures are in tests/verify/burndown/idle.json, strict both ways.
import { afterEach, beforeEach, test } from 'vitest';
import { startCanvas } from '../../verify/backends';
import { frameworkCorpus } from '../../verify/corpus/framework';
import { runSceneIdle } from './scene-idle';

const BACKEND = 'canvas';

startCanvas();

let stop: (() => void) | undefined;
beforeEach(() => {
  stop = undefined;
});
afterEach(() => stop?.());

for (const entry of frameworkCorpus)
  test(`${entry.id} is idle on ${BACKEND}`, async () => {
    await runSceneIdle(entry, BACKEND, (s) => (stop = s));
  });
