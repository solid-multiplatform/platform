/**
 * Runs before every unit test file. The unit project keeps one renderer per
 * worker (`isolate: false`), so the scene, viewport and capabilities are
 * module state that outlives a file. Each file ends by putting them back, and
 * so starts from the same scene whichever file ran before it.
 */
import * as v from 'vitest';
import { setCapabilities } from '../src/sdk/capabilities.ts';
import {
  setChromeInset,
  updateViewport,
  zeroInsets,
} from '../src/sdk/viewport.ts';
import { disposeLiveRoots } from './roots.ts';

v.afterAll(() => {
  disposeLiveRoots();
  v.vi.useRealTimers();
  v.vi.restoreAllMocks();
  setCapabilities('web');
  setChromeInset(0);
  updateViewport({
    width: 1920,
    height: 1080,
    scale: 1,
    safeArea: zeroInsets,
    keyboardInset: 0,
    reducedMotion: false,
  });
});
