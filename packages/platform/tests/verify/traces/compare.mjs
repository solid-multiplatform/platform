#!/usr/bin/env node
/**
 * Compares a recorded trace with a reference (design/verify 3.5): a model
 * evaluated at the trace's own sample times, or another trace (a measured
 * device trace) interpolated at them. Plain Node ESM, no vitest, no
 * TypeScript loader: device agents run it as it is.
 *
 *   node packages/platform/tests/verify/traces/compare.mjs --model <id> --input <trace.json> [--layout content,viewport[,start]] [--json]
 *   node packages/platform/tests/verify/traces/compare.mjs --reference <trace.json> --input <trace.json> [--json]
 *   node packages/platform/tests/verify/traces/compare.mjs --self-test
 *   node packages/platform/tests/verify/traces/compare.mjs --models
 *
 * Exit 0: the trace is within tolerance, or the reference does not gate (a
 * provisional component: it reports, `"gated": false`). Exit 1: a gated
 * comparison failed. Exit 2: bad arguments or an invalid trace.
 */
import { anchorTime, validateTrace } from './format.mjs';
import { toleranceFor, TOLERANCES } from './tolerances.mjs';

/** @typedef {import('./format.mjs').Trace} Trace */
/** @typedef {import('./tolerances.mjs').Tolerance} Tolerance */
/**
 * A model's prediction for one trace, on the script's clock (0 at `start`).
 * @typedef {{
 *   model: string,
 *   valueAt: (t: number) => number,
 *   rest: number,
 *   restAt?: number,
 *   components: string[],
 *   gated: boolean,
 *   events?: [number, string][],
 * }} ModelReference
 */
/**
 * @typedef {{
 *   pass: boolean,
 *   gated: boolean,
 *   rms: number,
 *   maxAbs: number,
 *   worstAt: number,
 *   restDelta: number,
 *   settleFrames: number,
 *   settleDeltaMs: number,
 *   samples: number,
 *   limits: { rms: number, maxAbs: number, rest: number, settleFrames: number },
 *   failed: string[],
 *   components: string[],
 * }} Comparison
 */

/**
 * The reference's value at actual time `t` (the actual's own clock),
 * aligned on the actual's anchor; undefined outside a sampled reference.
 * @param {Trace} actual
 * @param {Trace | ModelReference} reference
 * @returns {(t: number) => number | undefined}
 */
function aligned(actual, reference) {
  const name = actual.anchor ?? 'start';
  const from = anchorTime(actual);
  if ('valueAt' in reference) {
    const at =
      name === 'start' ? 0 : reference.events?.find((e) => e[1] === name)?.[0];
    if (at === undefined)
      throw new Error(`the reference has no "${name}" event to align on`);
    return (t) => reference.valueAt(t - from + at);
  }
  const at =
    name === 'start' ? 0 : reference.events?.find((e) => e[1] === name)?.[0];
  if (at === undefined)
    throw new Error(
      `reference trace ${reference.id} has no "${name}" event to align on`,
    );
  const s = reference.samples;
  return (t) => {
    const x = t - from + at;
    const first = s[0];
    const last = s[s.length - 1];
    if (
      first === undefined ||
      last === undefined ||
      x < first[0] ||
      x > last[0]
    )
      return undefined;
    let lo = 0;
    let hi = s.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (/** @type {[number, number]} */ (s[mid])[0] <= x) lo = mid;
      else hi = mid;
    }
    const [t0, v0] = /** @type {[number, number]} */ (s[lo]);
    const [t1, v1] = /** @type {[number, number]} */ (s[hi]);
    return t1 === t0 ? v1 : v0 + ((v1 - v0) * (x - t0)) / (t1 - t0);
  };
}

/**
 * The index from which every value stays within `epsilon` of `rest`;
 * `values.length` when the last one is not there yet.
 * @param {number[]} values @param {number} rest @param {number} epsilon
 */
function settleIndex(values, rest, epsilon) {
  let i = values.length;
  while (
    i > 0 &&
    Math.abs(/** @type {number} */ (values[i - 1]) - rest) <= epsilon
  )
    i--;
  return i;
}

/**
 * Compares `actual` with `reference` within `tolerance`: RMS and largest
 * error over the samples both cover, the rest value, and the settle time in
 * sample intervals on the actual's grid (so dropped frames never count
 * against the implementation).
 * @param {Trace} actual
 * @param {Trace | ModelReference} reference
 * @param {Tolerance} tolerance
 * @returns {Comparison}
 */
export function compareTraces(actual, reference, tolerance) {
  const at = aligned(actual, reference);
  /** @type {number[]} */
  const times = [];
  /** @type {number[]} */
  const values = [];
  /** @type {number[]} */
  const expected = [];
  for (const [t, v] of actual.samples) {
    const r = at(t);
    if (r === undefined) continue;
    times.push(t);
    values.push(v);
    expected.push(r);
  }
  const n = values.length;
  if (n === 0)
    throw new Error(`trace ${actual.id} and its reference share no time`);
  let sum = 0;
  let maxAbs = 0;
  let worstAt = /** @type {number} */ (times[0]);
  for (let i = 0; i < n; i++) {
    const e = Math.abs(
      /** @type {number} */ (values[i]) - /** @type {number} */ (expected[i]),
    );
    sum += e * e;
    if (e > maxAbs) {
      maxAbs = e;
      worstAt = /** @type {number} */ (times[i]);
    }
  }
  const rms = Math.sqrt(sum / n);
  const restActual = /** @type {[number, number]} */ (
    actual.samples[actual.samples.length - 1]
  )[1];
  const restReference =
    'valueAt' in reference
      ? reference.rest
      : /** @type {[number, number]} */ (
          reference.samples[reference.samples.length - 1]
        )[1];
  const restDelta = Math.abs(restActual - restReference);
  const ia = settleIndex(values, restActual, tolerance.epsilon);
  const ir = settleIndex(expected, restReference, tolerance.epsilon);
  const settleFrames = ir >= n ? Infinity : Math.abs(ia - ir);
  const settleDeltaMs =
    ir >= n
      ? Infinity
      : Math.abs((times[Math.min(ia, n - 1)] ?? 0) - (times[ir] ?? 0));
  // The travel: from where the reference is at the anchor to its rest.
  const origin = at(anchorTime(actual)) ?? /** @type {number} */ (expected[0]);
  const travel = Math.max(1e-9, Math.abs(restReference - origin));
  const scale = tolerance.relative ? travel : 1;
  const limits = {
    rms: tolerance.rms * scale,
    maxAbs: (tolerance.maxAbs ?? Infinity) * scale,
    rest: tolerance.rest * scale,
    settleFrames: tolerance.settleFrames,
  };
  /** @type {string[]} */
  const failed = [];
  if (!(rms <= limits.rms)) failed.push('rms');
  if (!(maxAbs <= limits.maxAbs)) failed.push('maxAbs');
  if (!(restDelta <= limits.rest)) failed.push('rest');
  if (!(settleFrames <= limits.settleFrames)) failed.push('settle');
  const gated =
    'valueAt' in reference
      ? reference.gated
      : (reference.meta?.grade ?? 'measured') !== 'provisional';
  return {
    pass: failed.length === 0,
    gated,
    rms,
    maxAbs,
    worstAt,
    restDelta,
    settleFrames,
    settleDeltaMs,
    samples: n,
    limits,
    failed,
    components:
      'valueAt' in reference ? reference.components : [`trace:${reference.id}`],
  };
}

/** One line for a person: the verdict, the numbers and their limits. @param {string} label @param {Comparison} c */
export function formatComparison(label, c) {
  const n = (/** @type {number} */ x) =>
    Number.isFinite(x) ? x.toFixed(2) : String(x);
  const verdict = c.pass ? 'pass' : c.gated ? 'FAIL' : 'differs (not gated)';
  return (
    `${verdict} ${label}: rms ${n(c.rms)}/${n(c.limits.rms)}, max ${n(c.maxAbs)} at ${n(c.worstAt)} ms, ` +
    `rest ${n(c.restDelta)}/${n(c.limits.rest)}, settle ${c.settleFrames}/${c.limits.settleFrames} frames` +
    (c.gated ? '' : ` [provisional: ${c.components.join(', ')}]`)
  );
}

// ---- Models ------------------------------------------------------------------

/**
 * The models a trace can be compared with, by id, loaded on demand.
 * @type {Record<string, () => Promise<{ id: string, provenance: { grade: string }, referenceFor?: (trace: Trace, o?: any) => ModelReference }>>}
 */
export const MODELS = {
  'uikit-scroll': async () =>
    (await import('../reference/uikit-scroll.mjs')).model,
  'uikit-scroll-nobounce': async () =>
    (await import('../reference/uikit-scroll.mjs')).noBounceModel,
  springs: async () => (await import('../reference/springs.mjs')).model,
  'android-scroll': async () =>
    (await import('../reference/android-scroll.mjs')).model,
  sheets: async () => (await import('../reference/sheets.mjs')).model,
  navigation: async () => (await import('../reference/navigation.mjs')).model,
};

/**
 * The reference a model predicts for `trace`.
 * @param {string} id
 * @param {Trace} trace
 * @param {{ layout?: { content?: number, viewport?: number, start?: number } }} [o]
 * @returns {Promise<ModelReference>}
 */
export async function modelReference(id, trace, o = {}) {
  const load = MODELS[id];
  if (load === undefined)
    throw new Error(
      `unknown model "${id}" (${Object.keys(MODELS).join(', ')})`,
    );
  const m = await load();
  if (typeof m.referenceFor !== 'function')
    throw new Error(
      `model "${id}" has goldens only: no trace is compared with it yet`,
    );
  return m.referenceFor(trace, o);
}

// ---- CLI -----------------------------------------------------------------------

/**
 * @param {string[]} argv
 * @param {{ out?: (line: string) => void, err?: (line: string) => void }} [io]
 * @returns {Promise<number>} the exit code
 */
export async function main(argv, io = {}) {
  const out = io.out ?? ((line) => console.log(line));
  const err = io.err ?? ((line) => console.error(line));
  /** @type {Record<string, string | true>} */
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = /** @type {string} */ (argv[i]);
    if (!a.startsWith('--')) {
      err(`unexpected argument ${a}`);
      return 2;
    }
    const next = argv[i + 1];
    flags[a.slice(2)] =
      next === undefined || next.startsWith('--') ? true : (i++, next);
  }
  if (flags['self-test']) return selfTest(out, err);
  if (flags.models) {
    for (const [id, load] of Object.entries(MODELS)) {
      const m = await load();
      out(
        `${id}: ${m.provenance.grade}${typeof m.referenceFor === 'function' ? '' : ' (goldens only)'}`,
      );
    }
    return 0;
  }
  const usage = () => {
    err(
      'usage: compare.mjs --model <id> --input <trace.json> [--layout content,viewport[,start]] [--json]\n' +
        '       compare.mjs --reference <trace.json> --input <trace.json> [--json]\n' +
        '       compare.mjs --self-test | --models',
    );
    return 2;
  };
  if (typeof flags.input !== 'string') return usage();
  // Node's file system only here: a browser test imports compareTraces.
  const { readFileSync } = await import('node:fs');
  /** @param {string} path */
  const load = (path) => {
    /** @type {unknown} */
    const trace = JSON.parse(readFileSync(path, 'utf8'));
    const errors = validateTrace(trace);
    if (errors.length > 0) throw new Error(`${path}: ${errors.join('; ')}`);
    return /** @type {Trace} */ (trace);
  };
  let actual;
  /** @type {Trace | ModelReference} */
  let reference;
  let label;
  try {
    actual = load(flags.input);
    if (typeof flags.model === 'string') {
      /** @type {{ content?: number, viewport?: number, start?: number } | undefined} */
      let layout;
      if (typeof flags.layout === 'string') {
        const parts = flags.layout.split(',').map(Number);
        if (
          parts.length < 2 ||
          parts.length > 3 ||
          !parts.every(Number.isFinite)
        )
          return usage();
        const [content, viewport, start] = parts;
        layout = { content, viewport, start };
      }
      reference = await modelReference(flags.model, actual, { layout });
      label = `${actual.id} vs ${flags.model}`;
    } else if (typeof flags.reference === 'string') {
      reference = load(flags.reference);
      label = `${actual.id} vs ${reference.id}`;
    } else return usage();
  } catch (error) {
    err(error instanceof Error ? error.message : String(error));
    return 2;
  }
  const modelId = typeof flags.model === 'string' ? flags.model : 'trace';
  const result = compareTraces(
    actual,
    reference,
    toleranceFor(modelId, actual),
  );
  if (flags.json)
    out(
      JSON.stringify(
        { id: actual.id, script: actual.script, model: modelId, ...result },
        null,
        2,
      ),
    );
  else out(formatComparison(label, result));
  return result.gated && !result.pass ? 1 : 0;
}

// ---- Self-test -------------------------------------------------------------------

const SCROLL_A = TOLERANCES['scroll-a'];

/**
 * Checks the comparator, the trace format, the scripts and every model's
 * goldens, in plain Node (scripts/lab/gates.sh runs it on every landing).
 * The goldens were computed independently; tests/verify/reference.test.ts
 * holds the python3 command beside each.
 * @param {(line: string) => void} out @param {(line: string) => void} err
 */
async function selfTest(out, err) {
  /** @type {string[]} */
  const failures = [];
  let checks = 0;
  /** @param {boolean} ok @param {string} what */
  const check = (ok, what) => {
    checks++;
    if (!ok) failures.push(what);
  };
  /** @param {number} actual @param {number} expected @param {string} what */
  const near = (actual, expected, what) =>
    check(
      Math.abs(actual - expected) <= Math.max(1e-6 * Math.abs(expected), 0.01),
      `${what}: ${actual}, expected ${expected}`,
    );

  const { validateModel } = await import('../reference/provenance.mjs');
  const uikit = await import('../reference/uikit-scroll.mjs');
  const android = await import('../reference/android-scroll.mjs');
  const springs = await import('../reference/springs.mjs');
  const sheets = await import('../reference/sheets.mjs');
  const navigation = await import('../reference/navigation.mjs');
  const metrics = await import('../reference/platform-metrics.mjs');
  const {
    SCRIPTS,
    PAGING_SCRIPTS,
    RATES,
    frameTimes,
    rateName,
    validateScript,
  } = await import('./scripts.mjs');
  const { makeTrace } = await import('./format.mjs');

  // Models and scripts are well formed.
  for (const m of [
    uikit.model,
    uikit.noBounceModel,
    android.model,
    springs.model,
    sheets.model,
    navigation.model,
  ])
    for (const e of validateModel(m)) check(false, e);
  for (const e of metrics.validateMetrics()) check(false, e);
  for (const s of [...SCRIPTS, ...PAGING_SCRIPTS])
    for (const e of validateScript(s)) check(false, e);

  // Goldens (python3 commands in tests/verify/reference.test.ts).
  near(uikit.projection(1000), 499, 'uikit projection of 1000 pt/s');
  near(uikit.rubberBand(800, 800), 283.871, 'uikit rubber band at x = d = 800');
  near(
    uikit.projectedDistance(1),
    494.505,
    "uikit's own projection of 1 pt/ms",
  );
  near(
    android.splineFlingDistance(2000),
    647.3988,
    'android fling distance at 2000 dp/s',
  );
  near(
    android.splineFlingDurationMs(2000),
    924.8554,
    'android fling duration at 2000 dp/s',
  );
  const bouncy = springs.physics({ duration: 0.5, bounce: 0.3 });
  near(bouncy.stiffness, 157.9137, 'Spring(0.5, 0.3) stiffness (docs: 157.9)');
  near(bouncy.damping, 17.5929, 'Spring(0.5, 0.3) damping (docs: 17.6)');
  const back = springs.durationAndBounce({
    mass: 1,
    stiffness: 100,
    damping: 10,
  });
  near(back.duration, 0.6283, 'Spring(1, 100, 10) duration (docs: 0.63)');
  near(back.bounce, 0.5, 'Spring(1, 100, 10) bounce (docs: 0.5)');

  // Paging: the page nearest the projected end, at most one page on.
  const at60 = { hz: 60, frames: frameTimes({ hz: 60, drops: null }, 6000) };
  /** @param {string} id */
  const paged = (id) =>
    uikit.simulate(
      /** @type {any} */ (PAGING_SCRIPTS.find((s) => s.id === id)),
      at60,
    );
  const flicked = paged('page-flick');
  near(flicked.rest, 2000, 'page-flick: one page on (projected 2853.5)');
  check(
    flicked.components.includes('page-limit') && !flicked.gated,
    'page-flick: the one-page limit applies, provisional: does not gate',
  );
  near(paged('page-drag').rest, 2000, 'page-drag: past half, the next page');
  near(paged('page-drag-back').rest, 1000, 'page-drag-back: back to its page');

  // Sheets: medium is half of large; the detent nearest the projection.
  near(sheets.detentHeights(800).medium, 400, 'sheet medium of 800');
  /** @param {number} height @param {number} velocity */
  const detent = (height, velocity) =>
    sheets.chooseDetent({ height, velocity, large: 800 });
  near(detent(500, 0.8).target, 800, 'sheet: 500 up 0.8 u/ms rests large');
  near(detent(500, -0.5).target, 400, 'sheet: 500 down 0.5 u/ms rests medium');
  near(detent(300, -1.2).target, 0, 'sheet: 300 down 1.2 u/ms dismisses');
  near(detent(150, 0.05).target, 400, 'sheet: moving up never dismisses');
  near(detent(150, -0.05).target, 0, 'sheet: 150 down 0.05 u/ms dismisses');
  near(sheets.settle(500, 800, 0.8, 100), 630.0906, 'sheet settle at 100 ms');
  const sheetRef = sheets.referenceFor(
    /** @type {any} */ ({ meta: { large: 800, height: 500, velocity: 0.8 } }),
  );
  check(!sheetRef.gated, 'sheets are provisional: a sheet trace does not gate');

  // Navigation: push geometry; an edge release pops past half its width.
  near(navigation.pushFrame(0.5, 400).top, 200, 'push at 0.5: top at 200');
  near(navigation.pushFrame(0.5, 400).under, -60, 'push at 0.5: under at -60');
  /** @param {number} x @param {number} velocity */
  const swipe = (x, velocity) =>
    navigation.edgeRelease({ x, velocity, width: 400 });
  check(swipe(150, 0.4).pops, 'edge release 150 at 0.4 u/ms pops (349.6)');
  check(!swipe(250, -0.5).pops, 'edge release 250 at -0.5 u/ms returns (0.5)');
  check(swipe(220, 0).pops, 'edge release past half at rest pops');
  check(!swipe(100, 0.15).pops, 'edge release 100 at 0.15 u/ms returns');
  const edgeRef = navigation.referenceFor(
    /** @type {any} */ ({
      meta: { transition: 'edge-release', width: 400, x: 150, velocity: 0.4 },
    }),
  );
  near(edgeRef.valueAt(100), 250.8193, 'edge release top at 100 ms');
  check(!edgeRef.gated, 'navigation is provisional: a trace does not gate');

  // Platform metrics.
  check(
    metrics.metric('ios', 'minTarget') === 44 &&
      metrics.metric('android', 'minTarget') === 48,
    'touch targets: 44 pt on iOS, 48 dp on Android',
  );
  const roku = metrics.zoneInsets(
    metrics.metric('roku', 'titleSafe'),
    1920,
    1080,
  );
  check(
    roku.left === 192 && roku.top === 106 && roku.right === 194,
    'Roku FHD title safe: 192, 106, 194 from the edges',
  );

  // The trace format.
  const sample = makeTrace({
    id: 'self',
    source: 'impl',
    subject: 'self-test',
    unit: 'u',
    samples: [
      [0, 0],
      [10, 5],
    ],
  });
  check(validateTrace(sample).length === 0, 'a minimal trace is valid');
  check(
    validateTrace({ ...sample, format: 'smp-trace/0' }).length > 0,
    'a wrong format is refused',
  );
  check(
    validateTrace({
      ...sample,
      samples: [
        [10, 0],
        [0, 1],
      ],
    }).length > 0,
    'time going back is refused',
  );
  check(
    validateTrace({ ...sample, meta: { host: '192.168.1.20' } }).length > 0,
    'a device address in meta is refused',
  );
  check(
    validateTrace({ ...sample, meta: { device: { serial: 'EXAMPLE0' } } })
      .length > 0 &&
      validateTrace({ ...sample, meta: { runs: [{ at: '10.0.0.7' }] } })
        .length > 0,
    'a device identifier nested in meta is refused',
  );

  // The comparator: every script's reference against itself passes at every
  // rate; shifted by 3 units it fails, and a provisional one does not gate.
  for (const s of [...SCRIPTS, ...PAGING_SCRIPTS])
    for (const rate of RATES) {
      const end = (s.samples[s.samples.length - 1]?.t ?? 0) + 6000;
      const frames = frameTimes(rate, end);
      const ref = uikit.simulate(s, { frames, hz: rate.hz });
      check(
        Number.isFinite(ref.rest) && Number.isFinite(ref.restAt),
        `${s.id}@${rateName(rate)}: the reference comes to rest`,
      );
      const trace = makeTrace({
        id: `${s.id}@${rateName(rate)}`,
        source: 'reference',
        subject: 'uikit-scroll',
        script: s.id,
        unit: 'u',
        samples: frames
          .filter((t) => t <= ref.restAt + 100)
          .map((t) => [t, ref.valueAt(t)]),
        meta: { harness: 'A', hz: rate.hz, drops: rate.drops },
      });
      const self = compareTraces(trace, ref, SCROLL_A);
      check(
        self.pass,
        `${trace.id}: the reference against itself (${formatComparison('', self)})`,
      );
      const shifted = compareTraces(
        { ...trace, samples: trace.samples.map(([t, v]) => [t, v + 3]) },
        ref,
        SCROLL_A,
      );
      check(
        !shifted.pass &&
          shifted.failed.includes('rms') &&
          shifted.failed.includes('rest'),
        `${trace.id}: 3 units off fails`,
      );
      check(
        shifted.gated === ref.gated,
        `${trace.id}: gating follows the reference`,
      );
    }
  const provisional = uikit.simulate(
    /** @type {any} */ (SCRIPTS.find((s) => s.id === 'snap-flick')),
    {},
  );
  check(
    !provisional.gated,
    'the snap curve is provisional: a snap flick does not gate',
  );

  // The CLI on the committed fixtures.
  const { fileURLToPath } = await import('node:url');
  // A variable, not a literal: Vite rewrites new URL('<literal>', import.meta.url).
  const dir = './fixtures/';
  const fixture = (/** @type {string} */ name) =>
    fileURLToPath(new URL(dir + name, import.meta.url));
  const quiet = { out: () => {}, err: () => {} };
  check(
    (await main(
      [
        '--model',
        'uikit-scroll',
        '--input',
        fixture('short-flick-reference.json'),
      ],
      quiet,
    )) === 0,
    'CLI: a matching trace exits 0',
  );
  check(
    (await main(
      [
        '--model',
        'uikit-scroll',
        '--input',
        fixture('short-flick-mismatch.json'),
      ],
      quiet,
    )) === 1,
    'CLI: a mismatch against a gating model exits 1',
  );
  /** @type {string[]} */
  const lines = [];
  const code = await main(
    [
      '--model',
      'uikit-scroll-nobounce',
      '--input',
      fixture('short-flick-mismatch.json'),
      '--json',
    ],
    {
      out: (l) => lines.push(l),
      err: () => {},
    },
  );
  check(
    code === 0 && JSON.parse(lines.join('\n')).gated === false,
    'CLI: the same mismatch against a provisional model reports and exits 0',
  );
  check(
    (await main(
      ['--model', 'springs', '--input', fixture('spring-bouncy.json')],
      quiet,
    )) === 0,
    'CLI: a spring trace on its reference exits 0',
  );
  check(
    (await main(['--input', fixture('short-flick-reference.json')], quiet)) ===
      2,
    'CLI: no reference is a usage error',
  );
  check(
    (await main(
      [
        '--model',
        'uikit-scroll',
        '--input',
        fixture('short-flick-reference.json'),
        '--layout',
        '8000',
      ],
      quiet,
    )) === 2,
    'CLI: a layout without a viewport is a usage error',
  );

  if (failures.length > 0) {
    for (const f of failures) err(`self-test: ${f}`);
    err(
      `compare.mjs --self-test: ${failures.length} of ${checks} checks failed`,
    );
    return 1;
  }
  out(`compare.mjs --self-test: ok (${checks} checks)`);
  return 0;
}

if (
  typeof process !== 'undefined' &&
  import.meta.filename !== undefined &&
  import.meta.filename === process.argv[1]
) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(error instanceof Error ? error.stack : error);
      process.exitCode = 2;
    },
  );
}
