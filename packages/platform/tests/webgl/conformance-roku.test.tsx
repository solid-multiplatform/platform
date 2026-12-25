// The Roku SceneGraph backend, on the in-browser fake of the Roku SDK, against
// the shared scene conformance cases: x, y and alpha run on the render thread,
// in a model of the SolidMotion component, as baked curves; the other props on
// the JavaScript clock.
import { test } from 'vitest';
import { SceneGraphRenderer } from '@solid-multiplatform/renderer/roku';
import type { SceneNode } from '@solid-multiplatform/renderer/contracts';
import { sceneConformance } from '@solid-multiplatform/renderer/conformance';
import { scheduled, settle } from './conformance-harness';
import { createElement } from './scenegraph-sdk/nodes';

// renderState ignores clip windows, reads Init for a zero-size node, and the
// viewport events are not emitted.
const layoutGaps = {
  'a clip window bounds the renderState of the children': 'layout-overflow-v01',
  'clip margins widen the clip window': 'layout-overflow-v01',
  'nested clip windows intersect': 'layout-overflow-v01',
  'nothing is in the viewport through an empty clip window':
    'layout-overflow-v01',
  'a node of zero size out of the window has its parent state':
    'layout-overflow-v01',
  'inViewport and outOfViewport fire once per change': 'layout-overflow-v01',
};

// Known gaps: the case, and the finding that tracks it.
const gaps = {
  // These cases watch the order and the count of a function easing's calls
  // (a lap counter, a read inside the easing). A baked curve calls it once,
  // when it bakes, over 0..1 in order; the contract does not say when an
  // easing function runs (design/roku.md section 2.4).
  'a looping animation runs until it is stopped': 'roku-renderer-07',
  'stopMethod reverse plays back to the start, then stops': 'roku-renderer-07',
  'a looping animation sleeps through the delay of every lap':
    'roku-renderer-07',
  ...layoutGaps,
};

for (const c of sceneConformance({
  create: () => new SceneGraphRenderer({}, createElement('group')),
  settle,
  childrenOf: (node) => (node as unknown as { children: SceneNode[] }).children,
  scheduled,
  gaps,
}))
  if (c.gap === undefined) test(`SceneGraph backend: ${c.name}`, c.run);
  // A known gap fails until it is fixed, and then turns the run red.
  else test.fails(`SceneGraph backend: ${c.name} (gap ${c.gap})`, c.run);
