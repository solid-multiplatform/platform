import * as lng from '@solid-multiplatform/platform';
import * as v from 'vitest';
import { installServices } from '../src/sdk/registry.ts';
import { webServices } from '../src/hosts/web-services/index.ts';
import { setCapabilities } from '../src/sdk/capabilities.ts';
import { trackRoot } from './roots.ts';

lng.Config.domRendererEnabled = true;

// jsdom's frame timestamp can have a different origin from performance.now().
// Keep real frame scheduling/cancellation, but use the animation's start clock.
const requestFrame = globalThis.requestAnimationFrame;
globalThis.requestAnimationFrame = (callback) =>
  requestFrame(() => callback(performance.now()));

globalThis.ResizeObserver = class MockResizeObserver {
  constructor() {}
  observe() {}
  unobserve() {}
  disconnect() {}
} as any;

globalThis.MutationObserver = class MockMutationObserver {
  constructor() {}
  observe() {}
  disconnect() {}
} as any;

// This module runs once per worker, so this sets the first file's target;
// tests/reset.ts puts it back after every file.
setCapabilities('web');

export const root = document.createElement('div');
document.body.appendChild(root);

if (!document.fonts) {
  // @ts-expect-error @ts-ignore
  document.fonts = {
    add: () => {},
    delete: () => {},
    check: () => true,
    load: () => Promise.resolve(),
    forEach: () => {},
    ready: Promise.resolve(),
  };
}

// jsdom stands in for a browser: unit tests get the browser's services.
installServices(webServices);

const scene = lng.createRenderer(undefined, root);

/** The shared renderer. A root a file leaves mounted is disposed when the file ends. */
export const renderer = {
  ...scene,
  render: (code: Parameters<typeof scene.render>[0]) =>
    trackRoot(scene.render(code)),
};

export const waitForUpdate = () => {
  return v.vi.waitFor(() => {
    let toReturn = false;
    setTimeout(() => {
      toReturn = true;
    }, 1);
    return toReturn;
  }, 1);
};
