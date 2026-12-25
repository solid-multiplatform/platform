// The Roku SceneGraph backend, on the in-browser fake of the Roku SDK, against
// the shared scene conformance cases: once with every animation on the
// JavaScript clock (no host), and once with the host a Roku app builds
// (createRokuMotionHost), where x, y and alpha run on the render thread, a
// model of the SolidMotionGroup component, as baked curves.
import { test } from 'vitest';
import { SceneGraphRenderer } from '@solid-multiplatform/renderer/roku';
import type { SceneNode } from '@solid-multiplatform/renderer/contracts';
import { sceneConformance } from '@solid-multiplatform/renderer/conformance';
import { createRokuMotionHost } from '../../hosts/roku/native-motion';
import { scheduled, settle } from './conformance-harness';
import { createElement } from './scenegraph-sdk/nodes';

// renderState ignores clip windows, reads Init for a zero-size node, and the
// viewport events are not emitted: a gap with either host.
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

const runs = [
  {
    label: 'SceneGraph backend',
    host: () => undefined,
    // Known gaps: the case, and the finding that tracks it.
    gaps: {
      'a delayed animation schedules no frames while it waits':
        'roku-renderer-14',
      'a looping animation sleeps through the delay of every lap':
        'roku-renderer-14',
      'a delay longer than a timer can hold schedules nothing':
        'roku-renderer-14',
      ...layoutGaps,
    },
  },
  {
    label: 'SceneGraph backend, native motion',
    host: createRokuMotionHost,
    // These cases watch the order and the count of a function easing's calls
    // (a lap counter, a read inside the easing). A baked curve calls it once,
    // when it bakes, over 0..1 in order; the contract does not say when an
    // easing function runs (design/roku.md section 2.4).
    gaps: {
      'a looping animation runs until it is stopped': 'roku-renderer-07',
      'stopMethod reverse plays back to the start, then stops':
        'roku-renderer-07',
      'a looping animation sleeps through the delay of every lap':
        'roku-renderer-07',
      ...layoutGaps,
    },
  },
];

for (const run of runs)
  for (const c of sceneConformance({
    create: () =>
      new SceneGraphRenderer({}, createElement('group'), run.host()),
    settle,
    childrenOf: (node) =>
      (node as unknown as { children: SceneNode[] }).children,
    scheduled,
    gaps: run.gaps,
  }))
    if (c.gap === undefined) test(`${run.label}: ${c.name}`, c.run);
    // A known gap fails until it is fixed, and then turns the run red.
    else test.fails(`${run.label}: ${c.name} (gap ${c.gap})`, c.run);
