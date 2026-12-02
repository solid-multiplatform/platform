/**
 * Runs before every unit test file. The unit project keeps one renderer per
 * worker (`isolate: false`), so the scene, viewport, capabilities and
 * installed services are module state that outlives a file. Each file ends by
 * putting them back, and so starts from the same state whichever file ran
 * before it.
 */
import * as v from 'vitest';
import { webServices } from '../src/hosts/web-services/index.ts';
import { setCapabilities } from '../src/sdk/capabilities.ts';
import { installServices, resetServices } from '../src/sdk/registry.ts';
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
  // Drops the layers a file installed and the ports it resolved: a provider
  // resolved against one file's `navigator` must not answer the next file.
  resetServices();
  installServices(webServices);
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
