// A spring on the WebGL renderer, recorded on every frame (traces/recorder.ts)
// and compared with the analytic oscillator of SwiftUI's springs
// (reference/springs.mjs): RMS and rest within 0.5% of the travel, settled
// within a frame of the model. motion's spring.test.mjs checks the solver's
// math; this checks what the renderer draws, frame by frame, through
// ElementNode.animate. A failure is a burn-down key,
// `spring.<case>@webgl:springs:x`, listed in burndown/traces.json with owner
// motion.
import { expect, test } from 'vitest';
import type { ElementNode } from '@solid-multiplatform/platform';
import type { SceneSpring } from '@solid-multiplatform/renderer/contracts';
import { render, renderer, settle } from '../setup';
import { browserBurnDownIo } from './browser-io';
import { expectBurnDown } from '../../verify/burndown.mjs';
import { referenceFor } from '../../verify/reference/springs.mjs';
import {
  compareTraces,
  formatComparison,
} from '../../verify/traces/compare.mjs';
import { validateTrace } from '../../verify/traces/format.mjs';
import { recordProp } from '../../verify/traces/recorder';
import { toleranceFor } from '../../verify/traces/tolerances.mjs';

const BACKEND = 'webgl';
const FROM = 0;
const TO = 400;

const CASES: { id: string; spring: SceneSpring; preset?: string }[] = [
  { id: 'smooth', spring: { duration: 500, bounce: 0 }, preset: 'smooth' },
  { id: 'snappy', spring: { duration: 500, bounce: 0.15 }, preset: 'snappy' },
  { id: 'bouncy', spring: { duration: 500, bounce: 0.3 }, preset: 'bouncy' },
  { id: 'creep', spring: { duration: 500, bounce: -0.5 } },
  { id: 'response', spring: { response: 300, dampingFraction: 0.6 } },
  { id: 'physics', spring: { stiffness: 100, damping: 10 } },
  { id: 'fling', spring: { duration: 500, bounce: 0.15, velocity: -1500 } },
];

for (const c of CASES)
  test(`spring ${c.id} on ${BACKEND} follows the oscillator`, async ({
    annotate,
  }) => {
    let node!: ElementNode;
    const dispose = render(() => (
      <view
        ref={node}
        x={FROM}
        y={100}
        width={100}
        height={100}
        color={0xffffffff}
      />
    ));
    try {
      await settle();
      const scope = `spring.${c.id}@${BACKEND}:`;
      const recording = recordProp(renderer, () => node.lng.x, {
        id: `spring.${c.id}@${BACKEND}`,
        subject: 'renderer.spring',
        meta: {
          backend: BACKEND,
          from: FROM,
          to: TO,
          velocity: c.spring.velocity ?? 0,
          spring: c.spring,
          ...(c.preset !== undefined ? { preset: c.preset } : {}),
        },
        firstStep: () => renderer.animationManager.maxFirstStep,
      });
      const run = node.animate({ x: TO }, { spring: c.spring }).start();
      recording.started();
      await run.waitUntilStopped();
      const trace = recording.stop();
      expect(validateTrace(trace)).toEqual([]);
      // A frame was drawn on the way (how many is the host's load): the
      // comparison judges the curve, not only where it ends.
      expect(
        trace.samples.some(
          ([, x]) => Math.abs(x - FROM) > 1 && Math.abs(x - TO) > 1,
        ),
      ).toBe(true);
      const reference = referenceFor(trace);
      const comparison = compareTraces(
        trace,
        reference,
        toleranceFor('springs', trace),
      );
      await annotate(formatComparison(trace.id, comparison));
      await expectBurnDown(
        'traces',
        [scope],
        !comparison.pass && comparison.gated ? [`${scope}springs:x`] : [],
        browserBurnDownIo,
      );
    } finally {
      dispose();
    }
  });
