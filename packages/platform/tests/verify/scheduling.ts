/**
 * The scheduling probe: what a scene asks the JavaScript event loop for, and
 * from where. It proves two invariants on every backend:
 *
 * - a settled scene schedules nothing (`expectSceneIdle`): no frame, timer,
 *   interval, microtask, message or idle callback, and no timer left armed;
 * - an animation the device runs natively does not step on the JavaScript
 *   clock (`expectNoJsClock`): a handful of callbacks for the whole run, none
 *   repeating per frame.
 *
 *   const probe = installSchedulingProbe();   // before mounting
 *   // mount, act
 *   await settleScene();
 *   await expectSceneIdle({ label: 'menu.open' });
 *   probe.uninstall();                         // in afterEach
 *
 * It patches `requestAnimationFrame`, `setTimeout`, `setInterval`,
 * `queueMicrotask`, `MessagePort.prototype.postMessage` and
 * `requestIdleCallback` on `globalThis` (and their cancel functions), calling
 * through to whatever was there before, so it chains to earlier patches such
 * as tests/webgl/conformance-harness.ts. Every backend calls these globals at
 * call time. The same file works in jsdom and in Chromium.
 *
 * A site is the repository-relative file of the first stack frame outside
 * this file and vitest that belongs to the repository's sources (a library
 * frame only when no source frame called it). Scheduling that vitest itself
 * does is dropped. A timer, interval or frame captures its (unformatted)
 * stack whenever the probe is installed, so one armed before a window can be
 * reported; a microtask or message only while recording. Stacks are
 * formatted only for what is reported. Timers, frames and idle callbacks are
 * tracked by handle in separate maps (a browser numbers each from 1). Each
 * run of an interval while recording is a `tick`: a clock built on one calls
 * setInterval once.
 *
 * A self-sustaining promise chain cannot be counted, but it cannot hide
 * either: it starves the event loop, the window's own sleep never returns,
 * and the test times out. scripts/lab/README-verify.md has the playbook.
 */

export type ScheduleKind =
  | 'raf'
  | 'timeout'
  | 'interval'
  | 'microtask'
  | 'message'
  | 'idle-callback';

export interface Scheduled {
  kind: ScheduleKind;
  /** A timer's delay in ms. */
  delay?: number;
  /** Repository-relative file of the scheduling call, e.g. `packages/renderer/roku/frame-clock.ts`. */
  site: string;
  /** `performance.now()` when it was scheduled. */
  at: number;
  /**
   * Armed before the recording began and still armed when it began: a timer,
   * interval or frame that wakes the scene during or after the window.
   */
  armedBefore?: boolean;
  /**
   * An interval's callback ran (`at` is when): an interval is armed once and
   * then runs on its own, so a JS clock built on one shows only as ticks.
   */
  tick?: boolean;
}

export interface SchedulingProbe {
  /** Starts recording: calls from now on, and what is already armed. */
  record(): void;
  /** Stops recording and returns what was scheduled (vitest's own dropped). */
  take(): Scheduled[];
  /** The probe's own timer: never recorded, never patched by the probe. */
  sleep(ms: number): Promise<void>;
  /** Puts the globals back (or turns the patches into pass-throughs). */
  uninstall(): void;
}

interface Pending {
  kind: ScheduleKind;
  delay?: number;
  at: number;
  /** When a timeout is due (`at + delay`); Infinity for an interval. */
  due: number;
  error: Error;
}

interface Call {
  kind: ScheduleKind;
  delay?: number;
  at: number;
  error: Error;
  armedBefore?: boolean;
  tick?: boolean;
}

/**
 * Handle spaces. A browser numbers timers, frames and idle callbacks apart,
 * from 1 each, so a timeout and a frame often share a handle; clearTimeout
 * and clearInterval share theirs.
 */
type Family = 'timer' | 'frame' | 'idle';

const familyOf = (kind: ScheduleKind): Family =>
  kind === 'raf' ? 'frame' : kind === 'idle-callback' ? 'idle' : 'timer';

type AnyFn = (...args: any[]) => any;

const g = globalThis as unknown as Record<string, any>;

const now = () => performance.now();

/** Frames deep enough to get past the framework into the caller. */
const STACK_FRAMES = 30;

function capture(): Error {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = STACK_FRAMES;
  const error = new Error('scheduled');
  Error.stackTraceLimit = limit;
  return error;
}

// ---- Sites ---------------------------------------------------------------

const PROBE_FILE = 'packages/platform/tests/verify/scheduling.ts';
/**
 * The repository root as a file system path, when the probe runs in Node
 * (in a browser, import.meta.url is the dev server's). A variable, not a
 * literal: Vite rewrites new URL('<literal>', import.meta.url) into a
 * dev-server URL, even in a Node test.
 */
const UP_FOUR = '../../../../';
const REPO_PATH = import.meta.url.startsWith('file:')
  ? decodeURI(new URL(UP_FOUR, import.meta.url).pathname)
  : undefined;

/** The location (URL or path, no line or column) of one stack line. */
function locationOf(line: string): string | undefined {
  // V8: "    at fn (URL:1:2)" or "    at URL:1:2"; Firefox/WebKit: "fn@URL:1:2".
  const match =
    /(?:\(|@|at )((?:[a-z][a-z+.-]*:\/\/|\/)[^()\s]*?)(?::\d+){1,2}\)?\s*$/i.exec(
      line,
    );
  return match?.[1];
}

/**
 * A location reduced to a repository-relative path: `packages/...` for the
 * repository's files, `node_modules/<package>` for a library, or the
 * location itself when it is neither. In a browser test the dev server's
 * root is packages/platform (vitest.webgl.config.ts): it serves a file under
 * the root by its path there, and any other by its absolute path (behind
 * /@fs/ or not).
 */
export function siteOf(location: string): string {
  let path = location.replace(/[?#].*$/, '');
  if (/^https?:\/\//i.test(path)) {
    path = decodeURI(new URL(path).pathname);
    if (path.startsWith('/@fs/')) path = path.slice('/@fs'.length);
    else if (path.startsWith('/@')) return path.slice(1);
    else if (!path.includes('/packages/') && !path.includes('/node_modules/'))
      return 'packages/platform' + path;
  } else if (/^file:\/\//i.test(path)) path = decodeURI(new URL(path).pathname);
  if (REPO_PATH !== undefined && path.startsWith(REPO_PATH))
    path = path.slice(REPO_PATH.length);
  const modules = path.lastIndexOf('node_modules/');
  if (modules !== -1) {
    const rest = path.slice(modules + 'node_modules/'.length).split('/');
    const name = rest[0]!.startsWith('@') ? rest.slice(0, 2) : rest.slice(0, 1);
    return 'node_modules/' + name.join('/');
  }
  const packages = path.indexOf('packages/');
  if (packages !== -1) return path.slice(packages);
  return path.replace(/^\/+/, '');
}

/** Frames that are vitest's or the runtime's own, never the scene's. */
function isRunner(site: string): boolean {
  return (
    site.startsWith('node:') ||
    site === 'node_modules/vitest' ||
    site.startsWith('node_modules/@vitest/') ||
    site === 'node_modules/tinypool' ||
    // jsdom's frame clock is an interval it arms for requestAnimationFrame:
    // the frame request itself is recorded.
    site === 'node_modules/jsdom' ||
    site === 'node_modules/birpc' ||
    site.includes('__vitest_browser__') ||
    site.includes('__vitest__') ||
    site.startsWith('@vite/') ||
    site.startsWith('@id/')
  );
}

const sites = new WeakMap<Error, string | null>();

/**
 * The call's site, or null when vitest (or the runtime) made the call. The
 * first frame past the probe decides whose call it is; the site is the first
 * repository frame from there, else the first library frame.
 */
function siteOfCall(error: Error): string | null {
  const known = sites.get(error);
  if (known !== undefined) return known;
  let first: string | undefined;
  let library: string | undefined;
  let site: string | null = null;
  for (const line of String(error.stack ?? '').split('\n')) {
    const location = locationOf(line);
    if (location === undefined) continue;
    const s = siteOf(location);
    if (s === PROBE_FILE) continue;
    if (first === undefined) {
      first = s;
      if (isRunner(s)) break;
    }
    if (isRunner(s)) continue;
    if (s.startsWith('node_modules/')) {
      library ??= s;
      continue;
    }
    site = s;
    break;
  }
  if (site === null && first !== undefined && !isRunner(first))
    site = library ?? first;
  if (site === null && first === undefined) site = 'unknown';
  sites.set(error, site);
  return site;
}

// ---- The probe -----------------------------------------------------------

interface Installed {
  probe: SchedulingProbe;
  users: number;
  /** What is armed: timers, frames and idle callbacks, each by its handle. */
  armed(): Pending[];
}

let installed: Installed | undefined;

/**
 * Installs the probe, or returns the one installed (each call needs its own
 * `uninstall()`). Install it before mounting: a timer armed earlier is not
 * seen.
 */
export function installSchedulingProbe(): SchedulingProbe {
  if (installed !== undefined) {
    installed.users++;
    return installed.probe;
  }
  const pending: Record<Family, Map<unknown, Pending>> = {
    timer: new Map(),
    frame: new Map(),
    idle: new Map(),
  };
  let recording = false;
  let calls: Call[] = [];
  let enabled = true;

  const originals: Record<string, AnyFn | undefined> = {};
  const patches: Record<string, AnyFn> = {};
  const port = g.MessagePort?.prototype as Record<string, AnyFn> | undefined;
  const originalPost = port?.postMessage;
  let postPatch: AnyFn | undefined;

  // The probe's own sleep: the timer that was there before the probe.
  const timeout = g.setTimeout as AnyFn;

  function note(kind: ScheduleKind, delay?: number): Error {
    const error = capture();
    if (recording) calls.push({ kind, delay, at: now(), error });
    return error;
  }

  function arm(
    kind: ScheduleKind,
    handle: unknown,
    error: Error,
    delay?: number,
  ) {
    const at = now();
    pending[familyOf(kind)].set(handle, {
      kind,
      delay,
      at,
      due: kind === 'interval' ? Infinity : at + (delay ?? 0),
      error,
    });
  }

  const delayOf = (ms: unknown) => Math.max(0, Number(ms) || 0);

  function patch(name: string, make: (original: AnyFn) => AnyFn) {
    const original = g[name] as AnyFn | undefined;
    if (typeof original !== 'function') return;
    originals[name] = original;
    patches[name] = make(original);
    g[name] = patches[name];
  }

  // A one-off (timeout, frame, idle callback): armed until it runs or is
  // cancelled. The handle is the one the earlier function returned.
  function oneOff(kind: ScheduleKind, callbackAt: number, delayAt?: number) {
    return (original: AnyFn) =>
      function (this: unknown, ...args: any[]) {
        if (!enabled) return original.apply(this, args);
        const delay =
          delayAt === undefined ? undefined : delayOf(args[delayAt]);
        const error = note(kind, delay);
        const callback = args[callbackAt];
        const armed = pending[familyOf(kind)];
        let handle: unknown;
        if (typeof callback === 'function') {
          args[callbackAt] = function (this: unknown, ...inner: any[]) {
            armed.delete(handle);
            return callback.apply(this, inner);
          };
        }
        handle = original.apply(this, args);
        arm(kind, handle, error, delay);
        return handle;
      };
  }

  function cancel(family: Family) {
    return (original: AnyFn) =>
      function (this: unknown, handle: unknown) {
        pending[family].delete(handle);
        return original.call(this, handle);
      };
  }

  patch('setTimeout', oneOff('timeout', 0, 1));
  patch('requestAnimationFrame', oneOff('raf', 0));
  patch('requestIdleCallback', oneOff('idle-callback', 0));
  patch(
    'setInterval',
    (original) =>
      function (this: unknown, ...args: any[]) {
        if (!enabled) return original.apply(this, args);
        const delay = delayOf(args[1]);
        const error = note('interval', delay);
        const callback = args[0];
        if (typeof callback === 'function') {
          // Each run while recording is a tick from where it was armed.
          args[0] = function (this: unknown, ...inner: any[]) {
            if (enabled && recording)
              calls.push({
                kind: 'interval',
                delay,
                at: now(),
                error,
                tick: true,
              });
            return callback.apply(this, inner);
          };
        }
        const handle = original.apply(this, args);
        arm('interval', handle, error, delay);
        return handle;
      },
  );
  patch('clearTimeout', cancel('timer'));
  patch('clearInterval', cancel('timer'));
  patch('cancelAnimationFrame', cancel('frame'));
  patch('cancelIdleCallback', cancel('idle'));
  // A microtask or a message is over at once: its stack is read only while
  // recording.
  patch(
    'queueMicrotask',
    (original) =>
      function (this: unknown, callback: AnyFn) {
        if (enabled && recording) note('microtask');
        return original.call(this, callback);
      },
  );
  if (port !== undefined && typeof originalPost === 'function') {
    postPatch = function (this: unknown, ...args: any[]) {
      if (enabled && recording) note('message');
      return originalPost.apply(this, args);
    };
    port.postMessage = postPatch;
  }

  const armed = () => [
    ...pending.timer.values(),
    ...pending.frame.values(),
    ...pending.idle.values(),
  ];

  const probe: SchedulingProbe = {
    record() {
      calls = [];
      recording = true;
      // What is armed now wakes the scene during or after the window.
      for (const p of armed())
        calls.push({
          kind: p.kind,
          delay: p.delay,
          at: p.at,
          error: p.error,
          armedBefore: true,
        });
    },
    take() {
      recording = false;
      const taken = calls;
      calls = [];
      const out: Scheduled[] = [];
      for (const c of taken) {
        const site = siteOfCall(c.error);
        if (site === null) continue;
        const s: Scheduled = { kind: c.kind, site, at: c.at };
        if (c.delay !== undefined) s.delay = c.delay;
        if (c.armedBefore) s.armedBefore = true;
        if (c.tick) s.tick = true;
        out.push(s);
      }
      return out;
    },
    sleep(ms) {
      return new Promise<void>((resolve) => timeout.call(g, resolve, ms));
    },
    uninstall() {
      if (installed === undefined || installed.probe !== probe) return;
      if (--installed.users > 0) return;
      installed = undefined;
      recording = false;
      calls = [];
      for (const family of Object.values(pending)) family.clear();
      for (const name of Object.keys(patches)) {
        // Someone patched over the probe: leave theirs and pass through.
        if (g[name] === patches[name]) g[name] = originals[name];
      }
      if (port !== undefined && port.postMessage === postPatch)
        port.postMessage = originalPost!;
      enabled = false;
    },
  };
  installed = { probe, users: 1, armed };
  return probe;
}

/** The installed probe, or a clear error. */
function active(): Installed {
  if (installed === undefined)
    throw new Error(
      'installSchedulingProbe() first, before mounting the scene: a timer armed before the probe is not seen',
    );
  return installed;
}

/**
 * A stretch of quiet that counts as settled. Short: a frame loop always has
 * a frame armed, and an armed frame or timer keeps the scene unsettled.
 */
const QUIET_MS = 20;

/**
 * Waits until the scene has settled: a stretch of `QUIET_MS` with nothing
 * scheduled and no frame or timer armed that is due before `maxMs` runs out.
 * A timer due later (or an interval) cannot be waited out and is left for
 * `expectSceneIdle` to report. Never throws: at `maxMs` it returns and the
 * idle check reports.
 */
export async function settleScene(o: { maxMs?: number } = {}): Promise<void> {
  const { probe, armed } = active();
  const deadline = now() + (o.maxMs ?? 2000);
  while (now() < deadline) {
    probe.record();
    await probe.sleep(QUIET_MS);
    const scheduled = probe.take().filter((s) => !s.armedBefore);
    if (scheduled.length > 0) continue;
    let waiting = false;
    for (const p of armed())
      if (p.due <= deadline && siteOfCall(p.error) !== null) waiting = true;
    if (!waiting) return;
  }
}

/** One line per site: `site: 3 timeout (16 ms), 1 raf`. */
export function formatScheduled(scheduled: readonly Scheduled[]): string {
  const bySite = new Map<string, Map<string, number>>();
  for (const s of scheduled) {
    const kind =
      s.kind +
      (s.tick ? ' tick' : '') +
      (s.delay !== undefined && s.delay > 0
        ? ` (${Math.round(s.delay)} ms)`
        : '') +
      (s.armedBefore ? ' armed before the window' : '');
    const kinds = bySite.get(s.site) ?? new Map<string, number>();
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
    bySite.set(s.site, kinds);
  }
  return [...bySite]
    .map(
      ([site, kinds]) =>
        `  ${site}: ${[...kinds].map(([k, n]) => `${n} ${k}`).join(', ')}`,
    )
    .join('\n');
}

/** The sites of a list, unique and sorted. */
export function sitesOf(scheduled: readonly Scheduled[]): string[] {
  return [...new Set(scheduled.map((s) => s.site))].sort();
}

/**
 * Burn-down keys for what a scene scheduled: `<entry>@<scope>:<rule>:<site>`
 * (rule `idle` or `js-clock`), one per site, sorted.
 */
export function scheduleKeys(
  entryId: string,
  scope: string,
  rule: 'idle' | 'js-clock',
  sites: readonly string[],
): string[] {
  return [...new Set(sites)]
    .sort()
    .map((site) => `${entryId}@${scope}:${rule}:${site}`);
}

/** What the scene scheduled, try by try, and whether one try was quiet. */
export interface IdleResult {
  idle: boolean;
  /** One list per try; the last is empty when the scene was idle. */
  tries: Scheduled[][];
}

export interface IdleOptions {
  /** How long one try watches. Default 150 ms. */
  windowMs?: number;
  /** Default 3: a loop schedules in every try, a late one-off wake in one. */
  tries?: number;
  /** Named in the failure. */
  label?: string;
  /** What not to count. */
  allow?: (s: Scheduled) => boolean;
  /** `settleScene` before each retry, up to this long. Default 500 ms. */
  settleMs?: number;
}

/**
 * Watches the settled scene for `windowMs`, up to `tries` times, settling
 * between tries. Idle when one try saw nothing scheduled and nothing armed.
 * Call it after `settleScene()`: the first try starts at once.
 */
export async function checkSceneIdle(o: IdleOptions = {}): Promise<IdleResult> {
  const { probe } = active();
  const tries: Scheduled[][] = [];
  const count = o.tries ?? 3;
  for (let i = 0; i < count; i++) {
    if (i > 0) await settleScene({ maxMs: o.settleMs ?? 500 });
    probe.record();
    await probe.sleep(o.windowMs ?? 150);
    let got = probe.take();
    if (o.allow !== undefined) got = got.filter((s) => !o.allow!(s));
    tries.push(got);
    if (got.length === 0) return { idle: true, tries };
  }
  return { idle: false, tries };
}

/** The error `expectSceneIdle` and `expectNoJsClock` throw, with what they saw. */
export class SchedulingError extends Error {
  constructor(
    message: string,
    readonly scheduled: Scheduled[],
  ) {
    super(message);
    this.name = 'SchedulingError';
  }
}

/**
 * Fails unless the settled scene schedules nothing in one of `tries`
 * windows (the renderer conformance's "quiet" case, held for framework
 * scenes). Returns what the earlier tries saw; throws a `SchedulingError`
 * listing the sites of the last try.
 */
export async function expectSceneIdle(
  o: IdleOptions = {},
): Promise<Scheduled[]> {
  const result = await checkSceneIdle(o);
  if (result.idle) return result.tries.flat();
  const last = result.tries[result.tries.length - 1]!;
  throw new SchedulingError(
    `${o.label ?? 'the scene'} is not idle: in each of ${result.tries.length} windows of ${o.windowMs ?? 150} ms it scheduled\n` +
      formatScheduled(last),
    last,
  );
}

export interface JsClockOptions {
  /** Callbacks allowed for the whole run. Default 4: the flushes that send the requests and one deadline timer. */
  maxCallbacks?: number;
  /** Calls allowed from one site. Default 2: a JS-stepped animation re-arms its timer every frame, or ticks an interval. */
  maxPerSite?: number;
}

/** What `during` scheduled, and the sites over the limits (none when native). */
export interface JsClockResult {
  scheduled: Scheduled[];
  /** Sites over `maxPerSite`, or every site when the total is over `maxCallbacks`. */
  offenders: string[];
}

/**
 * Records what JavaScript schedules while `during` runs an animation (and
 * waits out its duration). Timers armed before `during` are not counted; the
 * ticks of an interval armed before it are.
 */
export async function measureJsClock(
  during: () => Promise<void>,
  o: JsClockOptions = {},
): Promise<JsClockResult> {
  const { probe } = active();
  probe.record();
  let scheduled: Scheduled[];
  try {
    await during();
  } finally {
    scheduled = probe.take().filter((s) => !s.armedBefore);
  }
  const maxCallbacks = o.maxCallbacks ?? 4;
  const maxPerSite = o.maxPerSite ?? 2;
  const perSite = new Map<string, number>();
  for (const s of scheduled)
    perSite.set(s.site, (perSite.get(s.site) ?? 0) + 1);
  let offenders = [...perSite]
    .filter(([, n]) => n > maxPerSite)
    .map(([site]) => site);
  if (offenders.length === 0 && scheduled.length > maxCallbacks)
    offenders = [...perSite.keys()];
  return { scheduled, offenders: offenders.sort() };
}

/**
 * The native-motion assertion: while `during` runs an animation, JavaScript
 * schedules at most `maxCallbacks` callbacks and no site more than
 * `maxPerSite` times. Returns what was scheduled; throws a
 * `SchedulingError` naming the sites that stepped it.
 */
export async function expectNoJsClock(
  during: () => Promise<void>,
  o: JsClockOptions = {},
): Promise<Scheduled[]> {
  const { scheduled, offenders } = await measureJsClock(during, o);
  if (offenders.length === 0) return scheduled;
  throw new SchedulingError(
    `the animation ran on the JavaScript clock: ${scheduled.length} callbacks (at most ${o.maxCallbacks ?? 4}, at most ${o.maxPerSite ?? 2} from one site)\n` +
      formatScheduled(scheduled),
    scheduled,
  );
}
