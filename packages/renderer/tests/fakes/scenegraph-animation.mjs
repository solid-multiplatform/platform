// SceneGraph's Animation node and its Float, Vector2D and Color field
// interpolators, for the fake render thread in roku-sdk.mjs.
//
// Event-driven: nothing runs per frame. An interpolated field is computed from
// the render clock when the render thread next looks at it (the start of a
// pass, or a test reading device(node)), and each running Animation arms one
// timer, for its end, cleared when it is paused or stopped. A loop
// (`repeat = true`) has no end and arms nothing.
//
// What is modelled, as the firmware does it:
// - `key`/`keyValue`, interpolated piecewise linearly after `easeFunction`
//   has been applied to the run's fraction;
// - `duration` and `delay` in seconds, `repeat`;
// - `control` = start, pause, resume, stop; `state` = running, paused, stopped;
// - a run writes its fields from the first frame after its start on, not in the
//   pass that starts it: until the render clock moves, a field holds what it had;
// - `control = "stop"` puts each interpolated field back to `keyValue[0]`;
// - `fieldToInterp` = "<id>.<field>", resolved by id from the Animation's place
//   in the tree (its parent, then each ancestor and what is under it);
// - the firmware quirk (on unless `quirk` is false): an Animation started again
//   in the same render-thread pass that stopped it never changes its `state`,
//   so it never reports `stopped` at its end;
// - an Animation stopped before its first frame says `stopped` and notifies no
//   observer. The firmware was not checked: this is the case a component must
//   survive.

const pow = Math.pow;
const inOut = (t, p) => (t < 0.5 ? pow(2 * t, p) / 2 : 1 - pow(-2 * t + 2, p) / 2);

/** The easeFunction names a Roku knows (piecewise is not modelled). */
export const EASINGS = {
  linear: (t) => t,
  inQuad: (t) => t * t,
  outQuad: (t) => 1 - pow(1 - t, 2),
  inOutQuad: (t) => inOut(t, 2),
  inCubic: (t) => pow(t, 3),
  outCubic: (t) => 1 - pow(1 - t, 3),
  inOutCubic: (t) => inOut(t, 3),
  inQuartic: (t) => pow(t, 4),
  outQuartic: (t) => 1 - pow(1 - t, 4),
  inOutQuartic: (t) => inOut(t, 4),
  inQuintic: (t) => pow(t, 5),
  outQuintic: (t) => 1 - pow(1 - t, 5),
  inOutQuintic: (t) => inOut(t, 5),
  inExpo: (t) => (t === 0 ? 0 : pow(2, 10 * t - 10)),
  outExpo: (t) => (t === 1 ? 1 : 1 - pow(2, -10 * t)),
  inOutExpo: (t) =>
    t === 0 ? 0 : t === 1 ? 1 : t < 0.5 ? pow(2, 20 * t - 10) / 2 : (2 - pow(2, -20 * t + 10)) / 2,
};

/** SceneGraph's default easeFunction. */
const DEFAULT_EASING = 'outInCubic';
EASINGS.outInCubic = (t) => (t < 0.5 ? EASINGS.outCubic(2 * t) / 2 : 0.5 + EASINGS.inCubic(2 * t - 1) / 2);

export const INTERPOLATORS = new Set(['FloatFieldInterpolator', 'Vector2DFieldInterpolator', 'ColorFieldInterpolator']);

/** The fields an Animation node starts with. */
export function animationFields() {
  return { control: 'none', duration: 0, delay: 0, easeFunction: DEFAULT_EASING, repeat: false, state: 'stopped', optional: false };
}

export function interpolatorFields() {
  return { key: [], keyValue: [], fieldToInterp: '', fraction: 0, reverse: false };
}

const lerp = (a, b, t) => a + (b - a) * t;

const MAX_TIMER_MS = 0x7fffffff;

/** A colour as 0xRRGGBBAA, from a number or a "0xRRGGBBAA"/"#RRGGBBAA" string. */
function colorBits(value) {
  if (typeof value === 'number') return value >>> 0;
  const text = String(value).replace(/^#|^0x/i, '');
  return parseInt(text.length === 6 ? text + 'ff' : text, 16) >>> 0;
}

function mixColor(a, b, t) {
  const x = colorBits(a);
  const y = colorBits(b);
  let out = 0;
  for (let shift = 24; shift >= 0; shift -= 8) {
    const channel = Math.round(lerp((x >>> shift) & 255, (y >>> shift) & 255, t));
    out = out * 256 + channel;
  }
  return out >>> 0;
}

/** The interpolator's value at eased fraction `f`. */
function interpolate(type, key, keyValue, f) {
  const n = Math.min(key.length, keyValue.length);
  if (n === 0) return undefined;
  if (f <= key[0] || n === 1) return copy(keyValue[0]);
  if (f >= key[n - 1]) return copy(keyValue[n - 1]);
  let i = 1;
  while (i < n - 1 && key[i] < f) i++;
  const span = key[i] - key[i - 1];
  const t = span > 0 ? (f - key[i - 1]) / span : 1;
  const a = keyValue[i - 1];
  const b = keyValue[i];
  if (type === 'ColorFieldInterpolator') return mixColor(a, b, t);
  if (type === 'Vector2DFieldInterpolator') return [lerp(a[0], b[0], t), lerp(a[1], b[1], t)];
  return lerp(a, b, t);
}

const copy = (value) => (Array.isArray(value) ? value.slice() : value);

/**
 * The animations of one fake render thread. `thread` is the render thread's
 * side of roku-sdk.mjs: its clock, its pass id, field writes that notify
 * observers, id lookup and the timers.
 */
export function createAnimations(thread) {
  /** Running (and paused) Animations: what a pass catches up. */
  const live = new Set();
  /** The manual clock's due ends, when there are no timers. */
  const ends = new Map();
  let quirk = true;

  const elapsedOf = (anim, now) => (anim.run.pausedAt !== undefined ? anim.run.pausedAt : now) - anim.run.startAt;
  const lengthMs = (anim) => (Math.max(0, Number(anim.fields.delay) || 0) + Math.max(0, Number(anim.fields.duration) || 0)) * 1000;

  /** Where `interp` writes: the node and the field, or undefined. */
  function target(interp) {
    const path = String(interp.fields.fieldToInterp || '');
    const dot = path.lastIndexOf('.');
    if (dot <= 0) return undefined;
    const node = thread.find(interp.parent, path.slice(0, dot));
    return node ? { node, field: path.slice(dot + 1) } : undefined;
  }

  /** Writes every interpolator of `anim` at the run's fraction at `now`. */
  function sample(anim, now) {
    const delay = Math.max(0, Number(anim.fields.delay) || 0) * 1000;
    const duration = Math.max(0, Number(anim.fields.duration) || 0) * 1000;
    let elapsed = elapsedOf(anim, now) - delay;
    if (elapsed < 0) return;
    if (anim.fields.repeat && duration > 0) elapsed %= duration;
    const fraction = duration > 0 ? Math.min(1, elapsed / duration) : 1;
    write(anim, fraction);
  }

  function write(anim, fraction) {
    const ease = EASINGS[anim.fields.easeFunction] ?? EASINGS.linear;
    const eased = ease(fraction);
    for (const interp of anim.children) {
      if (!INTERPOLATORS.has(interp.type)) continue;
      const where = target(interp);
      if (!where) continue;
      const value = interpolate(interp.type, interp.fields.key, interp.fields.keyValue, eased);
      if (value !== undefined) thread.assign(where.node, where.field, value);
    }
  }

  function arm(anim) {
    const at = anim.run.startAt + lengthMs(anim);
    if (anim.fields.repeat) return;
    if (thread.manual()) {
      ends.set(anim, at);
      return;
    }
    // A timer holds at most 2^31 - 1 ms and runs a longer one at once: an end
    // further away is armed for that long, and armed again then.
    const wait = Math.max(0, at - thread.now());
    anim.run.timer =
      wait > MAX_TIMER_MS ? thread.arm(() => arm(anim), MAX_TIMER_MS) : thread.arm(() => thread.pass(() => finish(anim)), wait);
  }

  function disarm(anim) {
    ends.delete(anim);
    if (anim.run?.timer !== undefined) thread.disarm(anim.run.timer);
    if (anim.run) anim.run.timer = undefined;
  }

  /** The run reached its end: the fields land on the last key, then `state` turns `stopped`. */
  function finish(anim) {
    if (!anim.run || anim.run.pausedAt !== undefined) return;
    anim.run.timer = undefined;
    ends.delete(anim);
    write(anim, 1);
    const quiet = anim.run.quiet;
    anim.run = null;
    live.delete(anim);
    if (!quiet) thread.assign(anim, 'state', 'stopped');
    else anim.fields.state = 'stopped';
  }

  /** `control` was written on an Animation. */
  function control(anim, value) {
    const now = thread.now();
    if (value === 'start') {
      if (anim.run) disarm(anim);
      // Started again in the pass that stopped it: the state never moves.
      const quiet = quirk && anim.stoppedInPass === thread.passId();
      anim.run = { startAt: now, pausedAt: undefined, timer: undefined, quiet };
      live.add(anim);
      arm(anim);
      if (!quiet) thread.assign(anim, 'state', 'running');
    } else if (value === 'pause') {
      if (!anim.run || anim.run.pausedAt !== undefined) return;
      sample(anim, now);
      anim.run.pausedAt = now;
      disarm(anim);
      thread.assign(anim, 'state', 'paused');
    } else if (value === 'resume') {
      if (!anim.run || anim.run.pausedAt === undefined) return;
      anim.run.startAt += now - anim.run.pausedAt;
      anim.run.pausedAt = undefined;
      arm(anim);
      thread.assign(anim, 'state', 'running');
    } else if (value === 'stop') {
      anim.stoppedInPass = thread.passId();
      if (!anim.run) return;
      disarm(anim);
      const { startAt } = anim.run;
      anim.run = null;
      live.delete(anim);
      // Stopping puts the field back to the first key value.
      write(anim, 0);
      if (now > startAt) thread.assign(anim, 'state', 'stopped');
      else anim.fields.state = 'stopped';
    }
  }

  return {
    control,
    set quirk(value) {
      quirk = value !== false;
    },
    get quirk() {
      return quirk;
    },
    /** The frame: every running Animation writes its fields as of `now`. */
    catchUp(now) {
      for (const anim of live) if (anim.run && anim.run.pausedAt === undefined && now > anim.run.startAt) sample(anim, now);
    },
    /** How many Animations are running or paused. */
    get live() {
      return live.size;
    },
    /** The earliest end on the manual clock, or Infinity. */
    nextEnd() {
      let at = Infinity;
      for (const end of ends.values()) if (end < at) at = end;
      return at;
    },
    /** Ends every run due by `now` on the manual clock, in time order. */
    endDue(now) {
      const due = [...ends].filter(([, at]) => at <= now).sort((a, b) => a[1] - b[1]);
      for (const [anim] of due) if (ends.has(anim)) finish(anim);
    },
    /** The clock changed mode: re-arm every running end on the new clock. */
    rearm() {
      for (const anim of live) {
        if (!anim.run || anim.run.pausedAt !== undefined || anim.fields.repeat) continue;
        disarm(anim);
        arm(anim);
      }
    },
    /** Drops every run and timer. */
    reset() {
      for (const anim of live) disarm(anim);
      live.clear();
      ends.clear();
    },
  };
}
