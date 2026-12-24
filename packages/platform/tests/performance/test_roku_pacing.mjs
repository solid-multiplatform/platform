// Unit tests for the Roku frame-pacing analyser. Synthetic samples only: this
// runs in CI without a device.
//
//   node --test tests/performance/test_roku_pacing.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzePacing,
  PERIOD_MS,
  BUDGET_MS,
  WHAT_THIS_DOES_NOT_MEASURE,
} from './analyze-roku-pacing.mjs';
import * as perfetto from './analyze-roku-perfetto.mjs';
import {
  summarizeFrames,
  pairFrames,
  swapIntervals,
  summarizeSwaps,
  pacingGate,
  summarizeIdleWindow,
  BUDGET_MS as PERFETTO_BUDGET_MS,
} from './analyze-roku-perfetto.mjs';

/** Timestamps at an exact 60 Hz cadence. */
function clean(count, period = PERIOD_MS) {
  return Array.from({ length: count }, (_, i) => i * period);
}

test('a clean 60 Hz series has no interval over budget', () => {
  const summary = analyzePacing({ case: 'clean', frames: clean(600) });
  assert.equal(summary.appFrames, 600);
  assert.equal(summary.intervals, 599);
  assert.equal(summary.overBudget, 0);
  assert.equal(summary.misses, 0);
  assert.equal(summary.missedFramesEstimate, 0);
  assert.equal(summary.proxyBudgetPass, true);
  assert.ok(Math.abs(summary.p50Ms - PERIOD_MS) < 0.02);
  assert.ok(summary.p95Ms <= BUDGET_MS);
});

test('the 1 ms tolerance admits a 17.5 ms interval and rejects 18 ms', () => {
  const admitted = analyzePacing({ frames: [0, 17.5] });
  assert.equal(admitted.overBudget, 0);
  assert.equal(admitted.misses, 0);
  const rejected = analyzePacing({ frames: [0, 18] });
  assert.equal(rejected.overBudget, 1);
  assert.equal(rejected.misses, 1);
});

test('N double-length gaps count as N missed frames', () => {
  // Five separate two-refresh intervals at an otherwise clean cadence.
  const frames = [];
  let t = 0;
  for (let i = 0; i < 100; i++) {
    frames.push(t);
    t += i % 20 === 10 ? PERIOD_MS * 2 : PERIOD_MS;
  }
  const summary = analyzePacing({ frames });
  assert.equal(summary.overBudget, 5);
  assert.equal(summary.missedFramesEstimate, 5);
  assert.equal(summary.intervals25To100ms, 5);
  assert.ok(Math.abs(summary.worstMs - PERIOD_MS * 2) < 0.02);
});

test('a 1000 ms JS block is one large gap, and outside-block stats isolate it', () => {
  const frames = [];
  // 300 frames at 60 Hz, then the block, then 300 more.
  for (let i = 0; i < 300; i++) frames.push(i * PERIOD_MS);
  const before = 299 * PERIOD_MS;
  const blockStart = before;
  const blockEnd = blockStart + 1000;
  for (let i = 0; i < 300; i++) frames.push(blockEnd + i * PERIOD_MS);
  const summary = analyzePacing({
    case: 'block',
    frames,
    blocks: [{ start: blockStart, end: blockEnd }],
  });
  assert.ok(Math.abs(summary.worstMs - 1000) < 0.02);
  // round(1000 / 16.6667) - 1 = 59 refresh periods with no JS frame callback.
  assert.equal(summary.missedFramesEstimate, 59);
  assert.equal(summary.deliberateBlocks[0].ms, 1000);
  assert.equal(summary.withoutDeliberateBlocks.overBudget, 0);
  assert.equal(summary.withoutDeliberateBlocks.missedFramesEstimate, 0);
  assert.equal(before, blockStart);
});

test('percentiles use the nearest rank', () => {
  const frames = [];
  // 99 intervals at 16.67 and one at 50: p95 is 16.67, p99 is 16.67, worst 50.
  for (let i = 0; i < 100; i++) frames.push(i * PERIOD_MS);
  frames.push(100 * PERIOD_MS + (50 - PERIOD_MS));
  const summary = analyzePacing({ frames });
  assert.ok(Math.abs(summary.p95Ms - PERIOD_MS) < 0.02);
  assert.ok(Math.abs(summary.p99Ms - PERIOD_MS) < 0.02);
  assert.ok(Math.abs(summary.worstMs - 50) < 0.02);
});

test('the summary states it is a proxy and what it does not measure', () => {
  const summary = analyzePacing({ frames: clean(60) });
  assert.equal(summary.proxy, true);
  assert.equal(summary.kind, 'roku-pacing-proxy');
  assert.equal(summary.whatThisDoesNotMeasure, WHAT_THIS_DOES_NOT_MEASURE);
  assert.match(summary.whatThisDoesNotMeasure, /GPU and compositor timing/);
});

// ---- Perfetto real-source analyser -----------------------------------------

test('pairFrames sums each render with the swapBuffers that follows it', () => {
  const rows = [
    { name: 'render', dur: 1_000_000 }, // 1 ms
    { name: 'swapBuffers', dur: 2_000_000 }, // 2 ms
    { name: 'render', dur: 4_000_000 },
    { name: 'swapBuffers', dur: 16_000_000 },
  ];
  assert.deepEqual(pairFrames(rows), [3, 20]);
});

test('a Perfetto frame summary counts frames over the 16.67 ms budget', () => {
  const summary = summarizeFrames([3, 3, 20, 10], PERFETTO_BUDGET_MS);
  assert.equal(summary.frames, 4);
  assert.equal(summary.overBudget, 1);
  assert.equal(summary.overBudget1ms, 1);
  assert.equal(summary.worstMs, 20);
  // Nearest rank over [3, 3, 10, 20]: p50 is the second value.
  assert.equal(summary.p50Ms, 3);
});

test('the Perfetto budget matches the 60 Hz refresh period', () => {
  assert.ok(Math.abs(PERFETTO_BUDGET_MS - 16.6667) < 0.01);
});

/**
 * Trace rows (ns) for frames whose swapBuffers ends `intervals` apart: each
 * frame renders for `renderMs`, and its swap waits until the frame's end.
 */
function swapRows(intervals, renderMs = 1.2) {
  const rows = [];
  let end = 1_000;
  const frame = (at) => {
    const ns = (ms) => Math.round(ms * 1e6);
    const swapStart = at - PERFETTO_BUDGET_MS + renderMs;
    rows.push({
      name: 'render',
      ts: ns(at - PERFETTO_BUDGET_MS),
      dur: ns(renderMs),
    });
    rows.push({
      name: 'swapBuffers',
      ts: ns(swapStart),
      dur: ns(at - swapStart + 0.1),
    });
  };
  frame(end);
  for (const interval of intervals) {
    end += interval;
    frame(end);
  }
  return rows;
}

test('frames padded to the vsync at 60 Hz drop nothing, though render+swap is over 16.67 ms', () => {
  const rows = swapRows(Array(600).fill(PERFETTO_BUDGET_MS));
  const swaps = summarizeSwaps(swapIntervals(rows));
  assert.equal(swaps.intervals, 600);
  assert.equal(swaps.droppedFrames, 0);
  assert.equal(swaps.fps, 60);
  assert.equal(pacingGate(swaps, { maxDropped: 0, minFps: 59 }).pass, true);
  // The old gate: every frame's render + swapBuffers is a little over the budget.
  const budget = summarizeFrames(pairFrames(rows));
  assert.equal(budget.overBudget, 601);
});

test('three swap intervals of two refreshes are three dropped frames', () => {
  const intervals = Array(100).fill(PERFETTO_BUDGET_MS);
  intervals[10] = intervals[40] = intervals[70] = 33.3;
  const swaps = summarizeSwaps(swapIntervals(swapRows(intervals)));
  assert.equal(swaps.droppedFrames, 3);
  assert.equal(swaps.droppedIntervals, 3);
  assert.ok(swaps.fps < 60);
  const gate = pacingGate(swaps, { maxDropped: 0 });
  assert.equal(gate.pass, false);
  assert.match(gate.failures[0], /3 dropped frames/);
  // A longer gap counts every refresh it missed; 1.4 periods is jitter, not a drop.
  assert.equal(summarizeSwaps([PERFETTO_BUDGET_MS * 4]).droppedFrames, 3);
  assert.equal(summarizeSwaps([PERFETTO_BUDGET_MS * 1.4]).droppedFrames, 0);
  assert.equal(
    pacingGate(summarizeSwaps([20, 20]), { minFps: 59 }).pass,
    false,
  );
});

test('an idle window with no work passes; one with JavaScript events fails', () => {
  const still = summarizeIdleWindow({}, 20_000);
  assert.equal(still.pass, true);
  assert.deepEqual(still.slices, {
    render: 0,
    swapBuffers: 0,
    'observer.callback': 0,
    ts_event_dev: 0,
  });
  const busy = summarizeIdleWindow({ ts_event_dev: 40 }, 20_000);
  assert.equal(busy.pass, false);
  assert.deepEqual(busy.over, ['ts_event_dev']);
  // About none: the firmware's own odd frame is allowed.
  assert.equal(
    summarizeIdleWindow({ render: 2, swapBuffers: 2 }, 20_000).pass,
    true,
  );
  assert.equal(summarizeIdleWindow({ swapBuffers: 1200 }, 20_000).pass, false);
});

test("the lab tool's imports are still exported", () => {
  for (const name of [
    'findTraceProcessor',
    'pairFrames',
    'percentile',
    'queryTrace',
  ])
    assert.equal(typeof perfetto[name], 'function', name);
});
