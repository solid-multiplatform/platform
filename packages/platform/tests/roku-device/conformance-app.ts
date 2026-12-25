// Runs the scene conformance cases on a real Roku against the SceneGraph
// backend and reports each result on the device console, where
// run-conformance.mjs reads it. Built with the Roku example's toolchain.
//
// Two passes, as in tests/webgl/conformance-roku.test.tsx: every animation
// on the JavaScript clock (no host), then with the host a Roku app builds
// (createRokuMotionHost), where x, y and alpha run on the render thread in the
// SolidMotionGroup component as baked curves. A known gap that fails is
// reported as a gap; one that passes is a failure, so the gap gets removed.
// The host entry (@solid-multiplatform/platform/roku) registers the
// SolidMotionGroup component with the package.
import { createElement, insertNode } from '@roku-sdk/solid';
import type { SceneNode } from '@solid-multiplatform/renderer/contracts';
import { sceneConformance } from '@solid-multiplatform/renderer/conformance';
import {
  SceneGraphRenderer,
  type SceneGraphHost,
} from '@solid-multiplatform/renderer/roku';
import { rokuHost } from '@solid-multiplatform/platform/roku';
import { createRokuMotionHost } from '../../hosts/roku/native-motion';

// Every timer the backend arms while the suite runs, for the idle case.
let scheduled = 0;
const timeout = globalThis.setTimeout;
globalThis.setTimeout = ((handler: () => void, ms?: number) => {
  scheduled++;
  return timeout(handler, ms);
}) as typeof globalThis.setTimeout;

// renderState ignores clip windows, reads Init for a zero-size node, and the
// viewport events are not emitted: a gap in both passes.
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

const passes: {
  label: string;
  host: () => SceneGraphHost | undefined;
  gaps: Record<string, string>;
}[] = [
  {
    label: 'no host',
    host: () => undefined,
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
    label: 'native motion',
    host: createRokuMotionHost,
    // They watch the calls of a function easing, which a baked curve makes
    // once, when it bakes.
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

async function run(root: object): Promise<void> {
  let passed = 0;
  let failed = 0;
  let gaps = 0;
  for (const pass of passes) {
    const cases = sceneConformance({
      create() {
        const group = createElement('group');
        insertNode(root as never, group as never);
        return new SceneGraphRenderer({}, group, pass.host());
      },
      settle: () => new Promise((resolve) => timeout(resolve, 50)),
      childrenOf: (node) =>
        (node as unknown as { children: SceneNode[] }).children,
      scheduled: () => scheduled,
      gaps: pass.gaps,
    });
    for (const c of cases) {
      const name = `[${pass.label}] ${c.name}`;
      let error: unknown = undefined;
      try {
        await c.run();
      } catch (thrown) {
        error = thrown ?? new Error('failed');
      }
      const message =
        error instanceof Error ? error.message : String(error ?? '');
      if (c.gap === undefined && error === undefined) {
        passed++;
        console.log('CONFORMANCE PASS ' + name);
      } else if (c.gap === undefined) {
        failed++;
        console.log('CONFORMANCE FAIL ' + name + ' :: ' + message);
      } else if (error !== undefined) {
        gaps++;
        console.log(`CONFORMANCE GAP ${name} (${c.gap}) :: ${message}`);
      } else {
        failed++;
        console.log(
          `CONFORMANCE FAIL ${name} :: passes, remove its gap ${c.gap}`,
        );
      }
    }
  }
  console.log(
    `CONFORMANCE DONE passed=${passed} gaps=${gaps} failed=${failed}`,
  );
}

// The suite drives the backend itself, on the host's surface.
rokuHost().launch((context) => {
  void run(context.surface);
  return () => {};
});
