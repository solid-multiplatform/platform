// Three framework corpus entries on the DOM backend in jsdom: mounted, acted
// on and settled, each schedules nothing. This is the form a unit test copies
// to hold its own scene idle (scripts/lab/README-verify.md, "Prove a screen
// is idle"); tests/webgl/verify/scene-idle-*.test.tsx run the whole corpus on
// WebGL, Canvas and the Roku SceneGraph fake.
import * as v from 'vitest';
import { mountEntry } from './corpus/index.ts';
import { expectBurnDown } from './burndown.mjs';
import { corpusEntry } from './corpus/framework.tsx';
import {
  checkSceneIdle,
  formatScheduled,
  installSchedulingProbe,
  scheduleKeys,
  settleScene,
  sitesOf,
  type SchedulingProbe,
} from './scheduling.ts';
import '../setup.ts';

const BACKEND = 'dom';

let probe: SchedulingProbe | undefined;
let dispose: (() => void) | undefined;
v.afterEach(() => {
  // The unit project shares one scene and one set of globals.
  dispose?.();
  dispose = undefined;
  probe?.uninstall();
  probe = undefined;
});

v.describe('a settled DOM scene schedules nothing', () => {
  for (const id of ['menu.open', 'row.images', 'screen-transition.push'])
    v.test(id, async () => {
      const entry = corpusEntry(id);
      // Before mounting: a timer armed earlier is not seen.
      probe = installSchedulingProbe();
      dispose = mountEntry(entry);
      await settleScene();
      if (entry.act !== undefined) {
        await entry.act();
        await settleScene();
      }
      const result = await checkSceneIdle();
      const last = result.tries[result.tries.length - 1]!;
      const keys = result.idle
        ? []
        : scheduleKeys(id, BACKEND, 'idle', sitesOf(last));
      // Strict both ways against burndown/idle.json (empty for these three).
      await expectBurnDown('idle', [`${id}@${BACKEND}:`], keys).catch(
        (error: Error) => {
          throw new Error(`${error.message}\n${formatScheduled(last)}`);
        },
      );
    });
});
