// Harness A (design/verify 3.4): every gesture script replayed into the
// framework's touch scroller on a fake clock at 60, 90 and 120 Hz and at
// 60 Hz with one 50 ms frame in five, and the drawn offset compared with the
// UIKit model frame by frame (RMS 1 unit, rest 1 unit, settle 1 frame).
//
// A gated comparison that fails is a burn-down key,
// `<script>@<rate>:uikit-scroll:<track>` (track `offset`, `cross` for the
// locked axis of a two-axis script, `rest` for a snap's slot), listed in
// burndown/traces.json with its owner until the engine matches. A comparison
// with a provisional component is reported (an annotation), never keyed.
import { describe, expect, it } from 'vitest';
import { expectBurnDown } from './burndown.mjs';
import { isGated } from './reference/provenance.mjs';
import {
  constants,
  model as uikit,
  referenceFor,
  rubberBand,
  simulate,
} from './reference/uikit-scroll.mjs';
import { compareTraces, formatComparison } from './traces/compare.mjs';
import { validateTrace, type Trace } from './traces/format.mjs';
import { createFakeClock, runScrollScript } from './traces/harness.ts';
import {
  MIN_HOLD_MS,
  RATES,
  rateName,
  script,
  SCRIPTS,
  validateScript,
  type FrameRate,
  type GestureScript,
} from './traces/scripts.mjs';
import { scrollEngineSubject } from './traces/subjects/scroll-engine.ts';
import type { ScrollPhysics } from '../../src/sdk/scroll.js';
import { toleranceFor } from './traces/tolerances.mjs';

type Reference = ReturnType<typeof referenceFor>;

const twoAxis = (s: GestureScript) =>
  s.samples.some((x) => x.cross !== undefined);

/**
 * The engine's run of `s` at `rate`, as traces. `nested`: the scroller sits
 * in a rail on the other axis and the axis lock routes the drag (a two-axis
 * script's cross track).
 */
function record(
  s: GestureScript,
  rate: FrameRate,
  nested = false,
  physics?: Partial<ScrollPhysics>,
) {
  const clock = createFakeClock();
  const subject = scrollEngineSubject(clock, {
    frameMs: 1000 / rate.hz,
    axis: s.axis,
    snap: s.layout.snap,
    cross: nested,
    physics,
  });
  try {
    return runScrollScript(subject, s, {
      clock,
      subject: nested ? 'scroll-engine.nested' : 'scroll-engine',
      hz: rate.hz,
      drops: rate.drops,
      cross: nested,
    });
  } finally {
    subject.dispose();
  }
}

/**
 * The comparisons of one script at one rate: the scroller's offset against
 * the model; on a two-axis script, the nested pair's locked axis against 0;
 * a snap's rest against the decoded slot, alone (its curve is provisional).
 * Returns the burn-down keys and a line per difference.
 *
 * The nested pair's own scroll axis is not compared: its drag starts where
 * the lock is decided, and where UIKit's pan starts after its hysteresis is
 * not decoded.
 */
function compareRun(s: GestureScript, rate: FrameRate) {
  const scope = `${s.id}@${rateName(rate)}:`;
  const run = record(s, rate);
  const keys: string[] = [];
  const lines: string[] = [];
  const check = (
    track: string,
    trace: Trace,
    reference: Reference,
    tolerance = toleranceFor(uikit.id, trace),
  ) => {
    const c = compareTraces(trace, reference, tolerance);
    if (!c.pass) lines.push(formatComparison(`${scope}${track}`, c));
    if (!c.pass && c.gated) keys.push(`${scope}${uikit.id}:${track}`);
    return c;
  };
  const reference = referenceFor(run.trace);
  check('offset', run.trace, reference);
  const nested = twoAxis(s) ? record(s, rate, true) : undefined;
  if (nested?.crossTrace !== undefined)
    check('cross', nested.crossTrace, referenceFor(nested.crossTrace));
  if (s.layout.snap !== undefined) {
    const used = ['snap-target'];
    check(
      'rest',
      run.trace,
      { ...reference, components: used, gated: isGated(uikit, used) },
      {
        ...toleranceFor(uikit.id, run.trace),
        rms: Infinity,
        settleFrames: Infinity,
      },
    );
  }
  return { scope, run, nested, reference, keys, lines };
}

describe('gesture scripts', () => {
  it('are well formed, and the gating ones hold a constant velocity before release', () => {
    expect(SCRIPTS).toHaveLength(12);
    for (const s of SCRIPTS) expect(validateScript(s), s.id).toEqual([]);
  });
});

describe('harness A: the scroll engine against uikit-scroll', () => {
  for (const s of SCRIPTS) {
    for (const rate of RATES) {
      it(`${s.id}@${rateName(rate)}`, async ({ annotate }) => {
        const { scope, run, nested, keys, lines } = compareRun(s, rate);
        expect(validateTrace(run.trace)).toEqual([]);
        // At rest the scroller schedules nothing (CLAUDE.md rule 5).
        expect(run.idleFrameRequests).toBe(0);
        if (nested) expect(nested.idleFrameRequests).toBe(0);
        if (nested?.crossTrace)
          expect(validateTrace(nested.crossTrace)).toEqual([]);
        // Every difference, gated or not, with its numbers.
        for (const line of lines) await annotate(line);
        await expectBurnDown('traces', [scope], keys);
      });
    }
  }
});

// The gate is not vacuous: an engine whose physics differ from UIKit's by a
// little fails the gated comparison of the script that exercises them.
describe('harness A notices an engine off the model', () => {
  const cases: [string, Partial<ScrollPhysics>, string][] = [
    ['deceleration rate 0.997', { decelerationRate: 0.997 }, 'short-flick'],
    ['velocity floor 0.05', { velocityFloor: 0.05 }, 'long-flick'],
    ['bounce rate 0.985', { bounceRate: 0.985 }, 'pull-release'],
    ['rubber band 0.5', { rubberBand: 0.5 }, 'pull-release'],
    ['minimum fling 0.1', { minFlingVelocity: 0.1 }, 'slow-drag'],
    ['stopped after 200 ms', { stoppedAfterMs: 200 }, 'flick-hold-release'],
  ];
  for (const [what, physics, id] of cases)
    it(`${what} fails ${id}`, () => {
      const s = script(id);
      for (const rate of RATES) {
        const { trace } = record(s, rate, false, physics);
        const c = compareTraces(
          trace,
          referenceFor(trace),
          toleranceFor(uikit.id, trace),
        );
        expect(c.gated, `${id}@${rateName(rate)}`).toBe(true);
        expect(c.pass, `${id}@${rateName(rate)}`).toBe(false);
      }
    });
});

// The rules scroll handed over with primitives-08 and the staleness rule:
// each is pinned by a script whose reference uses that component, so a
// regression shows up as that script's key above. These check the scripts
// and the model exercise the rule, on the model alone.
describe('the rules the scripts pin', () => {
  const at60 = (id: string) => {
    const s = script(id);
    return { s, ref: simulate(s, { hz: 60 }) };
  };
  const releaseOf = (s: GestureScript) =>
    s.samples.find((x) => x.phase === 'up' || x.phase === 'cancel')!;
  const draggedAt = (s: GestureScript, pos: number) =>
    s.layout.start - (pos - s.samples[0]!.pos);

  it('staleness: a release 100 ms after the finger stopped does not fling', () => {
    const { s, ref } = at60('flick-hold-release');
    const up = releaseOf(s);
    const lastMove = s.samples.findLast((x) => x.phase === 'move')!;
    expect(up.t - lastMove.t).toBeGreaterThanOrEqual(MIN_HOLD_MS);
    expect(up.v).toBe(0);
    expect(ref.components).toContain('stopped-pointer');
    expect(ref.gated).toBe(true);
    expect(ref.rest).toBeCloseTo(draggedAt(s, up.pos), 6);
  });

  it('minimum fling: a release under 0.25 u/ms stays where the finger left it', () => {
    const { s, ref } = at60('slow-drag');
    const up = releaseOf(s);
    expect(Math.abs(up.v!)).toBeGreaterThan(0);
    expect(Math.abs(up.v!)).toBeLessThan(constants.minimumFling);
    expect(ref.components).toContain('minimum-fling');
    expect(ref.gated).toBe(true);
    expect(ref.rest).toBeCloseTo(draggedAt(s, up.pos), 6);
  });

  it('bounce rate: past the edge the overshoot decays by 0.99 per ms', () => {
    // A pull released while moving: the overshoot o and the content's
    // velocity v at release give x(s) = 0.99^s (o + v r/(1-r) (1 - r^s)),
    // s from one frame before the release (the hand-off), r = 0.998.
    const { s, ref } = at60('pull-release');
    const up = releaseOf(s);
    const release = ref.events.find((e) => e[1] === 'release')![0];
    const o = -rubberBand(-draggedAt(s, up.pos), s.layout.viewport);
    const v = -up.v!;
    const r = constants.decelerationRate;
    expect(o).toBeLessThan(-1);
    expect(ref.components).toContain('bounce');
    expect(ref.gated).toBe(true);
    for (const dt of [0, 50, 100, 200, 400]) {
      const since = dt + 1000 / 60;
      expect(ref.valueAt(release + dt)).toBeCloseTo(
        constants.bounceRate ** since *
          (o + ((v * r) / (1 - r)) * (1 - r ** since)),
        6,
      );
    }
    expect(ref.rest).toBe(0);
    // A flick into the edge bounces with the same rate and settles there.
    const edge = at60('flick-into-edge');
    expect(edge.ref.components).toEqual(
      expect.arrayContaining(['bounce', 'deceleration']),
    );
    expect(edge.ref.rest).toBe(edge.s.layout.content - edge.s.layout.viewport);
  });

  it('axis lock: on the two-axis script the locked axis is compared with 0', () => {
    const s = script('long-flick');
    expect(twoAxis(s)).toBe(true);
    const cross = s.samples.map((x) => x.cross ?? 0);
    expect(Math.max(...cross.map(Math.abs))).toBeGreaterThan(0);
    const { nested } = compareRun(s, RATES[0]!);
    expect(nested?.crossTrace).toBeDefined();
    const ref = referenceFor(nested!.crossTrace!);
    expect(ref.components).toEqual(['axis-lock']);
    expect(ref.gated).toBe(true);
    expect(ref.valueAt(500)).toBe(0);
    // Not vacuous: the scene pointer gave the drag to the page, which moved.
    const page = nested!.trace.samples.map(([, value]) => value);
    expect(Math.max(...page)).toBeGreaterThan(500);
    // And it routes by the dominant axis: the same flick drifting mostly
    // sideways goes to the rail, and the page stays.
    const sideways: GestureScript = {
      ...s,
      id: 'long-flick-sideways',
      samples: s.samples.map((x) =>
        x.cross === undefined ? x : { ...x, cross: x.cross * 10 },
      ),
    };
    const turned = record(sideways, RATES[0]!, true);
    expect(Math.max(...turned.trace.samples.map(([, v]) => Math.abs(v)))).toBe(
      0,
    );
    expect(
      Math.max(...turned.crossTrace!.samples.map(([, v]) => Math.abs(v))),
    ).toBeGreaterThan(100);
  });
});
