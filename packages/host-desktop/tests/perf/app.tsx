// The pacing and idle gate's app, run by the desktop runtime itself and
// judged by run.mjs. A box moves one step per animation frame, chained the
// way an app animates, and the app measures:
//
// - pacing: 3 s of the animation, start to start, against the display's
//   period;
// - the window out of sight (minimized, hidden, occluded, and minimized
//   then hidden, which shown alone ends, put on the test queue by
//   `__solid.test`): no frame and no present, and the frames back within
//   two periods of it coming back;
// - a display change: the period is read again and the frames go on;
// - the settled scene: no frame, no present, at most the one wakeup of the
//   timer that ends the wait.
//
// `__solid.args[0]` is the mode: `gate` (the default) prints one line
// `PERF <json>` and exits 0 when nothing is wrong; `stats` animates for
// `__solid.args[1]` ms, prints `ANIMATING` after the first second for the
// driver to ask for SOLID_STATS, and exits 0.
import { createSignal } from 'solid-js';
import { createRenderer } from '@solid-multiplatform/platform';
import { startDesktop } from '@solid-multiplatform/host-desktop';

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));
const median = (values: number[]): number =>
  values.length === 0
    ? NaN
    : values.slice().sort((a, b) => a - b)[values.length >> 1]!;

const [x, setX] = createSignal(0);
startDesktop(() => {
  const { render } = createRenderer();
  return render(() => (
    <view x={x()} y={100} width={100} height={100} color={0x4fb3ffff} />
  ));
});

/** The start time of every frame of the animation, as rAF passes it. */
const starts: number[] = [];
let animating = false;
let onFrame: ((time: number) => void) | undefined;
function frame(time: number): void {
  if (!animating) return;
  starts.push(time);
  setX((value) => (value + 4) % 1000);
  onFrame?.(time);
  requestAnimationFrame(frame);
}
function animate(): void {
  animating = true;
  requestAnimationFrame(frame);
}

/** The first frame of the animation from now on: when it started. */
const nextStart = (ms = 2000): Promise<number | undefined> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => {
      onFrame = undefined;
      resolve(undefined);
    }, ms);
    onFrame = (time) => {
      onFrame = undefined;
      clearTimeout(timer);
      resolve(time);
    };
  });

type Counters = { wakeups: number; frames: number; presents: number };
const counters = (): Counters => {
  const { wakeups, frames, presents } = __solid.stats();
  return { wakeups, frames, presents };
};
const since = (before: Counters): Counters => {
  const after = counters();
  return {
    wakeups: after.wakeups - before.wakeups,
    frames: after.frames - before.frames,
    presents: after.presents - before.presents,
  };
};

/** Until no frame has run for a while: the scene has nothing left to draw. */
async function settle(): Promise<void> {
  for (let quiet = -1; quiet !== __solid.stats().frames; ) {
    quiet = __solid.stats().frames;
    await sleep(150);
  }
}

async function gate(): Promise<void> {
  const problems: string[] = [];
  const result: Record<string, unknown> = { problems };
  const test = __solid.test;
  if (test === undefined) throw new Error('run with SOLID_DESKTOP_TEST=1');

  // Pacing. Half a second first: a swap that does not wait for the display
  // shows itself in the first frames.
  animate();
  await sleep(500);
  const first = starts.length;
  const began = performance.now();
  await sleep(3000);
  const span = performance.now() - began;
  const run = starts.slice(first);
  const intervals = run.slice(1).map((time, i) => time - run[i]!);
  const reported = __solid.stats();
  if (typeof reported.periodMs !== 'number') {
    problems.push('stats() has no periodMs');
  }
  // 60 Hz stands in for a runtime that does not say, so that its numbers
  // are still measured.
  const periodMs = reported.periodMs ?? 1000 / 60;
  const pacing = {
    periodMs,
    vsync: reported.vsync,
    spanMs: Math.round(span),
    frames: run.length,
    medianMs: median(intervals),
    // Not judged: a loaded machine stalls a frame now and then.
    over1_5: intervals.filter((gap) => gap > periodMs * 1.5).length,
  };
  result.pacing = pacing;
  if (!(Math.abs(pacing.medianMs - periodMs) <= 0.5)) {
    problems.push(
      `pacing: the median interval is ${pacing.medianMs.toFixed(2)} ms, the period ${periodMs.toFixed(2)} ms`,
    );
  }
  if (pacing.frames < 175) {
    problems.push(`pacing: ${pacing.frames} frames in ${pacing.spanMs} ms`);
  }

  // Out of sight: the requested frames are held, and the loop sleeps.
  const away: Record<string, unknown> = {};
  result.away = away;
  for (const [events, back, ms] of [
    [['minimized'], 'restored', 1000],
    [['hidden'], 'shown', 300],
    [['occluded'], 'exposed', 300],
    // SDL's shown clears minimized as well, and then drops the restored
    // that would have followed: shown alone brings the window back.
    [['minimized', 'hidden'], 'shown', 300],
  ] as const) {
    const gone = events.join('+');
    try {
      for (const event of events) test.window(event);
    } catch (error) {
      problems.push(`${gone}: ${String(error)}`);
      continue;
    }
    // The event is read in the next turn; a frame may still be under way.
    await sleep(100);
    const held = starts.length;
    const before = counters();
    await sleep(ms);
    const quiet = { ...since(before), callbacks: starts.length - held };
    const asked = performance.now();
    test.window(back);
    const resumed = await nextStart();
    const entry = {
      ms,
      ...quiet,
      resumedMs:
        resumed === undefined ? undefined : +(resumed - asked).toFixed(2),
    };
    away[gone] = entry;
    if (quiet.frames !== 0 || quiet.callbacks !== 0) {
      problems.push(`${gone}: ${quiet.frames} frames in ${ms} ms`);
    }
    if (quiet.presents !== 0) {
      problems.push(`${gone}: ${quiet.presents} presents in ${ms} ms`);
    }
    if (quiet.wakeups > 1) {
      problems.push(`${gone}: ${quiet.wakeups} wakeups in ${ms} ms`);
    }
    if (entry.resumedMs === undefined || entry.resumedMs > 2 * periodMs) {
      problems.push(
        `${back}: the frames came back after ${entry.resumedMs ?? 'more than 2000'} ms`,
      );
    }
  }

  // Another display (here the same one): the period is read again, and
  // the animation goes on.
  try {
    test.window('display-changed');
    const before = starts.length;
    await sleep(300);
    const after = __solid.stats();
    result.displayChanged = {
      frames: starts.length - before,
      periodMs: after.periodMs,
    };
    if (starts.length - before < 10) {
      problems.push(
        `display-changed: ${starts.length - before} frames in 300 ms`,
      );
    }
    if (after.periodMs !== periodMs) {
      problems.push(
        `display-changed: the period went from ${periodMs} to ${after.periodMs} ms on the same display`,
      );
    }
  } catch (error) {
    problems.push(`display-changed: ${String(error)}`);
  }

  // Settled: nothing runs.
  animating = false;
  await settle();
  await sleep(200);
  const before = counters();
  await sleep(2000);
  const idle = { ms: 2000, ...since(before) };
  result.idle = idle;
  if (idle.frames !== 0) problems.push(`idle: ${idle.frames} frames`);
  if (idle.presents !== 0) problems.push(`idle: ${idle.presents} presents`);
  if (idle.wakeups > 1) problems.push(`idle: ${idle.wakeups} wakeups`);

  console.log('PERF ' + JSON.stringify(result));
  __solid.exit(problems.length === 0 ? 0 : 1);
}

async function stats(ms: number): Promise<void> {
  animate();
  await sleep(1000);
  console.log('ANIMATING');
  await sleep(ms - 1000);
  animating = false;
  __solid.exit(0);
}

const [mode = 'gate', ms = '3000'] = __solid.args;
(mode === 'stats' ? stats(Number(ms)) : gate()).catch((error) => {
  console.error(error);
  __solid.exit(1);
});
