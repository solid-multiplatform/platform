// Analyses a Roku Perfetto trace recorded by run-pacing.mjs.
//
// This is the real source, not the JavaScript-thread proxy. The firmware emits
// `render` and `swapBuffers` slices on `RenderThr:Main`. A frame is presented
// when its swapBuffers ends, and swapBuffers waits for the vsync, so the gate
// is the time from one swap's end to the next: an interval longer than 1.5
// refresh periods dropped a frame. The frame rate is the intervals per second
// over their span. `render + swapBuffers` (the SDK's per-frame budget rule,
// rsg-sdk runtime-and-debugging/perfetto-profiling.md) is reported for
// information only: the padding to the vsync puts frames that are on time at
// or just over 16.67 ms. The trace is read with trace_processor_shell, which
// the runner finds.
//
// For a still scene (the `idle` case) it counts the slices that show work in a
// window: render, swapBuffers, observer.callback and ts_event_dev; a settled
// scene has about none.
//
// The trace itself is not committed and may contain device identifiers. This
// module only returns numbers, slice names and thread names.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const REFRESH_MS = 1000 / 60;
export const BUDGET_MS = REFRESH_MS;
/** The slices an idle window is checked for. */
export const IDLE_SLICES = [
  'render',
  'swapBuffers',
  'observer.callback',
  'ts_event_dev',
];
/**
 * How many of each idle slice a still scene may show per second: about none.
 * 0.25/s (5 in 20 s) leaves room for a frame the firmware draws on its own.
 */
export const IDLE_ALLOWANCE_PER_S = 0.25;

const round3 = (value) => Math.round(value * 1000) / 1000;
const round2 = (value) => Math.round(value * 100) / 100;

/** Nearest-rank percentile of an ascending array. */
export function percentile(ascending, fraction) {
  if (ascending.length === 0) return NaN;
  const rank = Math.ceil(fraction * ascending.length);
  return ascending[Math.min(ascending.length - 1, Math.max(0, rank - 1))];
}

/** Statistics for a list of per-frame durations in milliseconds. */
export function summarizeFrames(durationsMs, budgetMs = BUDGET_MS) {
  const ascending = [...durationsMs].sort((a, b) => a - b);
  const sum = ascending.reduce((total, value) => total + value, 0);
  return {
    frames: ascending.length,
    meanMs: ascending.length ? round3(sum / ascending.length) : NaN,
    p50Ms: round3(percentile(ascending, 0.5)),
    p95Ms: round3(percentile(ascending, 0.95)),
    p99Ms: round3(percentile(ascending, 0.99)),
    worstMs: ascending.length ? round3(ascending[ascending.length - 1]) : NaN,
    overBudget: ascending.filter((value) => value > budgetMs).length,
    overBudgetPct: ascending.length
      ? round2(
          (ascending.filter((value) => value > budgetMs).length /
            ascending.length) *
            100,
        )
      : 0,
    // A 1 ms tolerance, as the proxy uses, so the two tables are comparable.
    overBudget1ms: ascending.filter((value) => value > budgetMs + 1).length,
    budgetMs: round3(budgetMs),
  };
}

function parseCsv(text) {
  const lines = text.split(/\r?\n/).filter((line) => line.length > 0);
  const parseLine = (line) => {
    const cells = [];
    let cell = '';
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"' && line[i + 1] === '"') {
          cell += '"';
          i++;
        } else if (ch === '"') quoted = false;
        else cell += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ',') {
        cells.push(cell);
        cell = '';
      } else cell += ch;
    }
    cells.push(cell);
    return cells;
  };
  const header = parseLine(lines[0] ?? '');
  return lines.slice(1).map((line) => {
    const cells = parseLine(line);
    return Object.fromEntries(header.map((name, i) => [name, cells[i]]));
  });
}

export function queryTrace(processor, trace, sql) {
  const output = execFileSync(
    processor,
    ['query', '--no-agent', '--format', 'csv', trace, sql],
    {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  // trace_processor prints a "Trace loaded" / "Query executed" note to stdout
  // before the CSV; keep the lines from the header onwards.
  const lines = output.split(/\r?\n/);
  const at = lines.findIndex((line) => line.startsWith('"'));
  return parseCsv(at === -1 ? '' : lines.slice(at).join('\n'));
}

/** The version line of a trace processor binary. */
export function processorVersion(processor) {
  const result = spawnSync(processor, ['--version'], { encoding: 'utf8' });
  return (result.stdout || result.stderr || '').split(/\r?\n/)[0] || 'unknown';
}

/**
 * Find trace_processor_shell: an explicit path, TRACE_PROCESSOR, PATH, or the
 * Perfetto prebuilt cache (which is outside the repository).
 */
export function findTraceProcessor(explicit) {
  const candidates = [];
  if (explicit) candidates.push(explicit);
  if (process.env.TRACE_PROCESSOR) candidates.push(process.env.TRACE_PROCESSOR);
  const onPath = spawnSync('which', ['trace_processor_shell'], {
    encoding: 'utf8',
  });
  if (onPath.status === 0 && onPath.stdout.trim())
    candidates.push(onPath.stdout.trim());
  for (const root of [
    path.join(os.homedir(), '.local/share/perfetto/prebuilts'),
    path.join(os.homedir(), '.cache/smp-perfetto/bin'),
  ]) {
    try {
      for (const name of readdirSync(root).sort()) {
        if (!name.startsWith('trace_processor_shell')) continue;
        candidates.push(path.join(root, name));
      }
    } catch {
      // The cache may not exist.
    }
  }
  const seen = new Set();
  let best;
  for (const candidate of candidates) {
    if (seen.has(candidate) || !existsSync(candidate)) continue;
    seen.add(candidate);
    try {
      const version = processorVersion(candidate);
      if (!/Perfetto v\d/.test(version)) continue;
      const stamp = statSync(candidate).mtimeMs;
      if (!best || stamp > best.stamp)
        best = { path: candidate, version, stamp };
    } catch {
      // Not executable: try the next one.
    }
  }
  return best && { path: best.path, version: best.version };
}

const SLICE_SQL = `
SELECT s.ts AS ts, s.dur AS dur, s.name AS name
FROM slice s
JOIN thread_track tt ON s.track_id = tt.id
JOIN thread t ON tt.utid = t.utid
WHERE t.name = 'RenderThr:Main'
  AND s.name IN ('render', 'swapBuffers')
ORDER BY s.ts, s.dur DESC`;

/**
 * Pair each `render` slice with the `swapBuffers` slice that follows it. A
 * frame's occupied time is the pair's sum (the SDK's rule).
 */
export function pairFrames(rows) {
  const frames = [];
  let pendingRender = null;
  for (const row of rows) {
    const duration = Number(row.dur);
    if (!Number.isFinite(duration)) continue;
    if (row.name === 'render') {
      // Two renders without a swap is malformed; keep the later one.
      pendingRender = duration;
    } else if (row.name === 'swapBuffers' && pendingRender !== null) {
      frames.push((pendingRender + duration) / 1e6);
      pendingRender = null;
    }
  }
  return frames;
}

/** The end-to-end intervals between consecutive swapBuffers ends, in ms. */
export function swapIntervals(rows) {
  const ends = [];
  for (const row of rows) {
    if (row.name !== 'swapBuffers') continue;
    const end = (Number(row.ts) + Number(row.dur)) / 1e6;
    if (Number.isFinite(end)) ends.push(end);
  }
  ends.sort((a, b) => a - b);
  const intervals = [];
  for (let i = 1; i < ends.length; i++) intervals.push(ends[i] - ends[i - 1]);
  return intervals;
}

/**
 * Dropped frames and frame rate from swap-to-swap intervals. An interval over
 * 1.5 refresh periods counts the refreshes it missed: round(interval/period) - 1,
 * at least one.
 */
export function summarizeSwaps(intervalsMs, periodMs = REFRESH_MS) {
  const threshold = 1.5 * periodMs;
  let span = 0;
  let droppedFrames = 0;
  let droppedIntervals = 0;
  for (const interval of intervalsMs) {
    span += interval;
    if (interval > threshold) {
      droppedIntervals++;
      droppedFrames += Math.max(1, Math.round(interval / periodMs) - 1);
    }
  }
  const ascending = [...intervalsMs].sort((a, b) => a - b);
  return {
    intervals: ascending.length,
    spanMs: round3(span),
    fps: span > 0 ? round2((ascending.length * 1000) / span) : 0,
    droppedFrames,
    droppedIntervals,
    dropThresholdMs: round3(threshold),
    p50Ms: round3(percentile(ascending, 0.5)),
    p95Ms: round3(percentile(ascending, 0.95)),
    p99Ms: round3(percentile(ascending, 0.99)),
    worstMs: ascending.length ? round3(ascending[ascending.length - 1]) : NaN,
  };
}

/**
 * The pacing gate on a summarizeSwaps result: at most `maxDropped` dropped
 * frames and at least `minFps`, each only when given.
 */
export function pacingGate(swaps, { maxDropped, minFps } = {}) {
  const failures = [];
  if (maxDropped !== undefined && !(swaps.droppedFrames <= maxDropped))
    failures.push(`${swaps.droppedFrames} dropped frames, limit ${maxDropped}`);
  if (minFps !== undefined && !(swaps.fps >= minFps))
    failures.push(`${swaps.fps} fps, limit ${minFps}`);
  return { pass: failures.length === 0, failures };
}

/**
 * The idle gate on the slice counts of a still window: each of IDLE_SLICES at
 * most `allowancePerS` per second of the window (rounded down).
 */
export function summarizeIdleWindow(
  counts,
  windowMs,
  allowancePerS = IDLE_ALLOWANCE_PER_S,
) {
  const limit = Math.floor((Math.max(0, windowMs) / 1000) * allowancePerS);
  const slices = {};
  for (const name of IDLE_SLICES)
    slices[name] = Number(counts?.[name] ?? 0) || 0;
  const over = IDLE_SLICES.filter((name) => slices[name] > limit);
  return {
    windowMs: round3(windowMs),
    slices,
    limitPerSlice: limit,
    over,
    pass: over.length === 0,
  };
}

/**
 * Maps a wall-clock time on the device (ms, the app's Date.now()) to trace
 * time (ns, the boot clock) through the trace's REALTIME clock snapshot.
 * Returns undefined when the trace has none.
 */
export function wallToTrace(processor, trace) {
  const [row] = queryTrace(
    processor,
    trace,
    `SELECT (SELECT ts - clock_value FROM clock_snapshot WHERE clock_name = 'REALTIME'
       ORDER BY ts LIMIT 1) AS boot_minus_real`,
  );
  const offset = Number(row?.boot_minus_real);
  if (
    row?.boot_minus_real === undefined ||
    row.boot_minus_real === '' ||
    !Number.isFinite(offset)
  )
    return undefined;
  return (wallMs) => offset + wallMs * 1e6;
}

/** The count of each of IDLE_SLICES with a start in [fromNs, toNs), on any thread. */
export function idleSliceCounts(processor, trace, fromNs, toNs) {
  const names = IDLE_SLICES.map((name) => `'${name}'`).join(', ');
  const rows = queryTrace(
    processor,
    trace,
    `SELECT name, COUNT(*) AS n FROM slice
     WHERE name IN (${names}) AND ts >= ${Math.round(fromNs)} AND ts < ${Math.round(toNs)}
     GROUP BY name`,
  );
  const counts = {};
  for (const row of rows) counts[row.name] = Number(row.n);
  return counts;
}

/**
 * The whole real-source analysis for one trace. `window`, when given, is the
 * measured span as device wall-clock ms ({ fromWallMs, toWallMs }, as the
 * app's Date.now() reports them); the frames outside it (start-up, settling)
 * are left out. `idle` counts the idle slices in the window and gates on them.
 */
export function analyzePerfetto({
  processor,
  trace,
  caseName = 'unknown',
  window,
  idle = false,
}) {
  let rows = queryTrace(processor, trace, SLICE_SQL);
  let span = null;
  if (window) {
    const toTrace = wallToTrace(processor, trace);
    if (toTrace) {
      span = {
        fromNs: toTrace(window.fromWallMs),
        toNs: toTrace(window.toWallMs),
      };
      rows = rows.filter(
        (row) => Number(row.ts) >= span.fromNs && Number(row.ts) < span.toNs,
      );
    }
  }
  const renderMs = rows
    .filter((row) => row.name === 'render')
    .map((row) => Number(row.dur) / 1e6)
    .filter(Number.isFinite);
  const swapMs = rows
    .filter((row) => row.name === 'swapBuffers')
    .map((row) => Number(row.dur) / 1e6)
    .filter(Number.isFinite);
  const frames = pairFrames(rows);
  const summary = summarizeFrames(frames);
  const swaps = summarizeSwaps(swapIntervals(rows));

  let idleWindow = null;
  if (idle) {
    idleWindow = span
      ? summarizeIdleWindow(
          idleSliceCounts(processor, trace, span.fromNs, span.toNs),
          (span.toNs - span.fromNs) / 1e6,
        )
      : {
          pass: false,
          skipped:
            'no measured window: the app reported none, or the trace has no REALTIME clock snapshot',
        };
  }

  // Wake/observer work the firmware reports, if present. An explicit `idle`
  // slice is not emitted on this firmware; consumeAllTasks is the wake path.
  let wakes = [];
  try {
    wakes = queryTrace(
      processor,
      trace,
      `SELECT t.name AS thread, s.name AS slice, COUNT(*) AS n
       FROM slice s
       JOIN thread_track tt ON s.track_id = tt.id
       JOIN thread t ON tt.utid = t.utid
       WHERE s.name IN ('consumeAllTasks', 'observer.callback', 'idle')
       GROUP BY t.name, s.name ORDER BY n DESC`,
    );
  } catch {
    // Older firmware traces may not carry these slices.
  }
  const idleNames = rows
    .map((row) => row.name)
    .filter((name) => typeof name === 'string' && /idle/i.test(name));

  const version = processorVersion(processor);
  const bytes = statSync(trace).size;
  const traceSha256 = createHash('sha256')
    .update(readFileSync(trace))
    .digest('hex');
  const processorSha256 = createHash('sha256')
    .update(readFileSync(processor))
    .digest('hex');

  return {
    kind: 'roku-perfetto',
    source: 'Perfetto swapBuffers (and render) slices on RenderThr:Main',
    case: caseName,
    window: span
      ? { ...window, ms: round3((span.toNs - span.fromNs) / 1e6) }
      : window
        ? {
            ...window,
            skipped: 'no REALTIME clock snapshot: the whole trace is analysed',
          }
        : null,
    frames: swaps.intervals > 0 ? swaps.intervals + 1 : 0,
    fps: swaps.fps,
    droppedFrames: swaps.droppedFrames,
    swaps,
    idleWindow,
    renderSlices: renderMs.length,
    swapBuffersSlices: swapMs.length,
    render: summarizeFrames(renderMs),
    swapBuffers: summarizeFrames(swapMs),
    frameBudget: summary,
    over16_67: summary.overBudget,
    over17_67: summary.overBudget1ms,
    wakeSlices: wakes.map((row) => ({
      thread: row.thread,
      slice: row.slice,
      count: Number(row.n),
    })),
    explicitIdleSlices: idleNames.length,
    traceBytes: bytes,
    traceSha256,
    processorVersion: version,
    processorSha256,
    budgetNote:
      'swapBuffers pads to the frame boundary on this firmware, so render + swapBuffers puts frames that are on time at or just over 16.67 ms. It is reported for information; the gate is dropped frames from swap-to-swap intervals and the frame rate.',
    whatThisMeasures:
      'Presented frames: the time from one swapBuffers end to the next on RenderThr:Main (over 1.5 refresh periods is a dropped frame), and their rate. It does not separate GPU execution from SceneGraph flush/swap time.',
  };
}

/** A readable report for the real-source numbers. */
export function formatPerfettoReport(summary) {
  const f = summary.frameBudget;
  const s = summary.swaps;
  const lines = [];
  lines.push(
    `Roku frame pacing (Perfetto, real) — case ${summary.case}, ${summary.frames} frames` +
      (summary.window?.ms !== undefined
        ? ` in a ${summary.window.ms} ms window`
        : ''),
  );
  if (summary.window?.skipped) lines.push(`window: ${summary.window.skipped}`);
  lines.push(
    `presented: ${s.fps} fps, ${s.droppedFrames} dropped frames in ${s.droppedIntervals} intervals over ${s.dropThresholdMs} ms; ` +
      `swap-to-swap p50 ${s.p50Ms} ms, p95 ${s.p95Ms} ms, p99 ${s.p99Ms} ms, worst ${s.worstMs} ms`,
  );
  if (summary.idleWindow) {
    const idle = summary.idleWindow;
    lines.push(
      idle.skipped
        ? `idle window: not measured (${idle.skipped})`
        : `idle window ${idle.windowMs} ms: ` +
            Object.entries(idle.slices)
              .map(([name, count]) => `${name}=${count}`)
              .join(', ') +
            ` (limit ${idle.limitPerSlice} each) ${idle.pass ? 'pass' : 'FAIL'}`,
    );
  }
  lines.push(
    `for information, render+swap: p50 ${f.p50Ms} ms, p95 ${f.p95Ms} ms, p99 ${f.p99Ms} ms, worst ${f.worstMs} ms; ` +
      `over 16.67 ms: ${f.overBudget}/${f.frames}, over 17.67 ms: ${f.overBudget1ms}/${f.frames}`,
  );
  lines.push(
    `render alone: p95 ${summary.render.p95Ms} ms, worst ${summary.render.worstMs} ms; ` +
      `swapBuffers alone: p95 ${summary.swapBuffers.p95Ms} ms, worst ${summary.swapBuffers.worstMs} ms`,
  );
  lines.push(`budget note: ${summary.budgetNote}`);
  lines.push(
    `wake slices: ${summary.wakeSlices.map((w) => `${w.thread}/${w.slice}=${w.count}`).join(', ') || 'none'}; explicit idle slices=${summary.explicitIdleSlices}`,
  );
  lines.push(
    `trace ${summary.traceBytes} bytes sha256=${summary.traceSha256.slice(0, 16)}…; ${summary.processorVersion}`,
  );
  lines.push(`measures: ${summary.whatThisMeasures}`);
  return lines.join('\n');
}

// ---- CLI --------------------------------------------------------------------

import { mkdirSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const invokedDirectly =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (invokedDirectly) {
  const args = process.argv.slice(2);
  const file = args.find((arg) => !arg.startsWith('--'));
  const flag = (name) => {
    const at = args.indexOf(name);
    return at === -1 ? undefined : args[at + 1];
  };
  if (!file) {
    console.error(
      'Usage: node analyze-roku-perfetto.mjs <trace.perfetto-trace> --processor <trace_processor_shell> [--case <name>] [--from-wall-ms <ms> --to-wall-ms <ms>] [--out <dir>]',
    );
    process.exit(2);
  }
  const found = findTraceProcessor(flag('--processor'));
  if (!found) {
    console.error('No trace_processor_shell found; pass --processor <path>.');
    process.exit(2);
  }
  const from = Number(flag('--from-wall-ms'));
  const to = Number(flag('--to-wall-ms'));
  const caseName = flag('--case') ?? 'unknown';
  const summary = analyzePerfetto({
    processor: found.path,
    trace: path.resolve(file),
    caseName,
    window:
      Number.isFinite(from) && Number.isFinite(to)
        ? { fromWallMs: from, toWallMs: to }
        : undefined,
    idle: caseName === 'idle',
  });
  const report = formatPerfettoReport(summary);
  const out = flag('--out');
  if (out) {
    mkdirSync(out, { recursive: true });
    writeFileSync(
      path.join(out, 'perfetto-summary.json'),
      JSON.stringify(summary, null, 2) + '\n',
    );
    writeFileSync(path.join(out, 'perfetto-summary.txt'), report + '\n');
  }
  console.log(report);
  console.log(JSON.stringify(summary));
}
