// The Roku SceneGraph backend, on the in-browser fake of the Roku SDK, against
// the shared scene conformance cases.
import { test } from 'vitest';
import { SceneGraphRenderer } from '@solid-multiplatform/renderer/roku';
import type { SceneNode } from '@solid-multiplatform/renderer/contracts';
import { sceneConformance } from '@solid-multiplatform/renderer/conformance';
import { scheduled, settle } from './conformance-harness';
import { createElement } from './scenegraph-sdk/nodes';

for (const c of sceneConformance({
  create: () => new SceneGraphRenderer({}, createElement('group')),
  settle,
  childrenOf: (node) => (node as unknown as { children: SceneNode[] }).children,
  scheduled,
  // Known gaps: the case, and the finding that tracks it.
  gaps: {
    'a delayed animation schedules no frames while it waits':
      'roku-renderer-14',
    'a looping animation sleeps through the delay of every lap':
      'roku-renderer-14',
    'a delay longer than a timer can hold schedules nothing':
      'roku-renderer-14',
    // renderState ignores clip windows, reads Init for a zero-size node,
    // and the viewport events are not emitted.
    'a clip window bounds the renderState of the children':
      'layout-overflow-v01',
    'clip margins widen the clip window': 'layout-overflow-v01',
    'nested clip windows intersect': 'layout-overflow-v01',
    'nothing is in the viewport through an empty clip window':
      'layout-overflow-v01',
    'a node of zero size out of the window has its parent state':
      'layout-overflow-v01',
    'inViewport and outOfViewport fire once per change': 'layout-overflow-v01',
  },
}))
  if (c.gap === undefined) test('SceneGraph backend: ' + c.name, c.run);
  // A known gap fails until it is fixed, and then turns the run red.
  else test.fails(`SceneGraph backend: ${c.name} (gap ${c.gap})`, c.run);
