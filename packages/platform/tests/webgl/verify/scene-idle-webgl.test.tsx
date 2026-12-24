// Every framework corpus entry on the WebGL backend (the setup renderer):
// mounted, acted on and settled, it schedules nothing. Expected failures are
// in tests/verify/burndown/idle.json, strict both ways.
import { afterEach, beforeEach, test } from 'vitest';
import { registerDefaultShaders } from '@solid-multiplatform/platform';
import { renderer } from './../setup';
import { frameworkCorpus } from '../../verify/corpus/framework';
import { runSceneIdle } from './scene-idle';

const BACKEND = 'webgl';

// As an app does: the theme's rounded and bordered surfaces.
registerDefaultShaders(renderer);

let stop: (() => void) | undefined;
beforeEach(() => {
  stop = undefined;
});
afterEach(() => stop?.());

for (const entry of frameworkCorpus)
  test(`${entry.id} is idle on ${BACKEND}`, async () => {
    await runSceneIdle(entry, BACKEND, (s) => (stop = s));
  });
