// The DOM test backend against the shared scene conformance cases.
import { expect, test } from 'vitest';
import { sceneConformance } from '@solid-multiplatform/renderer/conformance';
import {
  DOMRendererMain,
  type DOMNode,
} from '@solid-multiplatform/renderer/dom';
import './setup.js';

// Frame and timer callbacks requested so far, by anyone in the page.
let scheduledCallbacks = 0;
const raf = window.requestAnimationFrame.bind(window);
const timeout = window.setTimeout.bind(window);
window.requestAnimationFrame = (callback) => {
  scheduledCallbacks++;
  return raf(callback);
};
window.setTimeout = ((
  handler: TimerHandler,
  ms?: number,
  ...args: unknown[]
) => {
  scheduledCallbacks++;
  return timeout(handler, ms, ...args);
}) as typeof window.setTimeout;

for (const c of sceneConformance({
  create() {
    const target = document.body.appendChild(document.createElement('div'));
    return new DOMRendererMain({ appWidth: 1920, appHeight: 1080 }, target);
  },
  // Two animation frames, each followed by a macrotask.
  async settle() {
    for (let i = 0; i < 2; i++)
      await new Promise<void>((resolve) => raf(() => timeout(resolve, 0)));
  },
  childrenOf(node) {
    const parent = node as unknown as DOMNode;
    const divs = Array.from(parent.div.children);
    return Array.from(parent.children).sort(
      (a, b) => divs.indexOf(a.div) - divs.indexOf(b.div),
    );
  },
  scheduled: () => scheduledCallbacks,
}))
  if (c.gap === undefined) test('DOM backend: ' + c.name, c.run);
  // A known gap fails until it is fixed, and then turns the run red.
  else test.fails(`DOM backend: ${c.name} (gap ${c.gap})`, c.run);

test('DOM has no effect that erases the scene', () => {
  const renderer = new DOMRendererMain(
    { appWidth: 1920, appHeight: 1080 },
    document.createElement('div'),
  );
  try {
    expect(renderer.capabilities.effects).not.toContain('cutout');
    expect(renderer.createShader('cutout', {})).toBeNull();
  } finally {
    renderer.destroy();
  }
});

test('DOM clips to the box, or to clip margins past it', () => {
  const renderer = new DOMRendererMain(
    { appWidth: 1920, appHeight: 1080 },
    document.createElement('div'),
  );
  try {
    const node = renderer.createNode({
      w: 100,
      h: 100,
      clipping: true,
      parent: renderer.root,
    }) as unknown as DOMNode;
    const style = () => node.div.getAttribute('style') ?? '';
    expect(style()).toContain('overflow: hidden');
    // [top, right, bottom, left] grow the window: negative insets.
    node.clipping = [10, 20, 30, 40];
    expect(style()).not.toContain('overflow');
    expect(style()).toContain('clip-path: inset(-10px -20px -30px -40px)');
    node.clipping = false;
    expect(style()).not.toContain('overflow');
    expect(style()).not.toContain('clip-path');
  } finally {
    renderer.destroy();
  }
});
