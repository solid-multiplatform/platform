// One corpus entry's scene-idle check, shared by the per-backend files.
import type { CorpusEntry } from '../../verify/corpus/index';
import { mountEntry } from '../../verify/corpus/index';
import { expectBurnDown } from '../../verify/burndown.mjs';
import {
  checkSceneIdle,
  formatScheduled,
  installSchedulingProbe,
  scheduleKeys,
  settleScene,
  sitesOf,
  type SchedulingProbe,
} from '../../verify/scheduling';
import { browserBurnDownIo } from './browser-io';

/**
 * How long a scene may take to settle after mounting and after acting: the
 * longest default transition and a Roku native run's report margin fit.
 */
const SETTLE_MS = 800;

/**
 * Installs the probe, mounts `entry`, acts, settles and checks that the
 * scene schedules nothing; the keys it produces must match idle.json.
 * `cleanup` receives the teardown so an afterEach can run it on a timeout.
 */
export async function runSceneIdle(
  entry: CorpusEntry,
  backend: string,
  cleanup: (stop: () => void) => void,
): Promise<void> {
  let probe: SchedulingProbe | undefined = installSchedulingProbe();
  let dispose: (() => void) | undefined;
  // Runs in `finally` and again from afterEach: one uninstall per install.
  const stop = () => {
    dispose?.();
    dispose = undefined;
    probe?.uninstall();
    probe = undefined;
  };
  cleanup(stop);
  try {
    dispose = mountEntry(entry);
    await settleScene({ maxMs: SETTLE_MS });
    if (entry.act !== undefined) {
      await entry.act();
      await settleScene({ maxMs: SETTLE_MS });
    }
    const result = await checkSceneIdle({ settleMs: 250 });
    const last = result.tries[result.tries.length - 1]!;
    const keys = result.idle
      ? []
      : scheduleKeys(entry.id, backend, 'idle', sitesOf(last));
    try {
      await expectBurnDown(
        'idle',
        [`${entry.id}@${backend}:`],
        keys,
        browserBurnDownIo,
      );
    } catch (error) {
      throw new Error(
        `${(error as Error).message}\n${entry.id} on ${backend} scheduled, in its last window:\n${formatScheduled(last) || '  nothing'}`,
      );
    }
  } finally {
    stop();
  }
}
