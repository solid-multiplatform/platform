/**
 * Runs before every unit test file. The unit project keeps one renderer per
 * worker (`isolate: false`), so the scene, viewport, capabilities and
 * installed services are module state that outlives a file. Each file ends by
 * putting them back, and so starts from the same state whichever file ran
 * before it.
 */
import * as v from 'vitest';
import { isElementNode, rootNode } from '@solid-multiplatform/platform';
import { setActiveElement } from '../src/core/activeElement.ts';
import { setFocusPath } from '../src/core/focusManager.ts';
import { endLayout } from '../src/core/layout.ts';
import { resetPostMutation } from '../src/core/postMutation.ts';
import { webServices } from '../src/hosts/web-services/index.ts';
import { setCapabilities } from '../src/sdk/capabilities.ts';
import { installServices, resetServices } from '../src/sdk/registry.ts';
import {
  setChromeInset,
  updateViewport,
  zeroInsets,
} from '../src/sdk/viewport.ts';

v.afterAll(() => {
  // Disposing a root stops its effects but leaves its nodes in the scene,
  // where they answer the next file's hit tests and node searches.
  for (const child of [...rootNode.children]) {
    rootNode.removeChild(child);
    if (isElementNode(child)) child.destroy();
  }
  // Removing the nodes leaves them in the focus signals: a focused node's
  // onBack would still answer the next file's back dispatcher.
  setFocusPath([]);
  setActiveElement(undefined);
  // A test that threw inside a layout or a schedule leaves the layout
  // queue, the in-layout flag or the scheduled flag set for the next file.
  endLayout();
  resetPostMutation();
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
